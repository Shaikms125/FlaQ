import { useCallback, useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { Awareness } from "y-protocols/awareness";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { quantizeElement, stabilizeElements } from "@/lib/whiteboard/geometry";
import type {
  BoardElement, BoardUser, ElementInput, PresencePayload, PresenceUser,
} from "@/lib/whiteboard/types";

/** Undo only tracks transactions with this origin, so remote edits are never undone. */
const LOCAL_ORIGIN = "local-edit";

interface AwarenessState {
  user?: { id: string; name: string; imageUrl: string | null; color: string; role: "teacher" | "student" };
  tool?: string;
  cursor?: { x: number; y: number } | null;
  camera?: { x: number; y: number; zoom: number } | null;
  liveStroke?: { points: number[]; color: string; strokeWidth: number; opacity: number } | null;
  laser?: { x: number; y: number } | null;
}

export interface YjsBoard {
  elements: BoardElement[];
  presences: PresenceUser[];
  connected: boolean;
  synced: boolean;
  canUndo: boolean;
  canRedo: boolean;
  warning: string | null;
  commit: (els: ElementInput[]) => void;
  move: (ids: string[], dx: number, dy: number) => void;
  remove: (ids: string[]) => void;
  editText: (id: string, text: string) => void;
  setPresence: (p: PresencePayload) => void;
  undo: () => void;
  redo: () => void;
  clear: () => void;
}

export function useYjsBoard(boardId: Id<"whiteboards">, me: BoardUser | null): YjsBoard {
  const createTicket = useMutation(api.boardSync.createTicket);

  const [url, setUrl] = useState<string | null>(null);
  const [elements, setElements] = useState<BoardElement[]>([]);
  const [presences, setPresences] = useState<PresenceUser[]>([]);
  const [connected, setConnected] = useState(false);
  const [synced, setSynced] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [warning, setWarning] = useState<string | null>(null);
  // Bumped when the server rejects a local edit: the rejected change is still in
  // the local doc and would be replayed on every reconnect, so start over.
  const [resetKey, setResetKey] = useState(0);

  const docRef = useRef<Y.Doc | null>(null);
  const arrayRef = useRef<Y.Array<Y.Map<unknown>> | null>(null);
  const moderatedRef = useRef<Y.Array<string> | null>(null);
  const providerRef = useRef<HocuspocusProvider | null>(null);
  const undoRef = useRef<Y.UndoManager | null>(null);
  const indexRef = useRef(new Map<string, Y.Map<unknown>>());
  const prevElementsRef = useRef<BoardElement[]>([]);
  const meRef = useRef(me);
  meRef.current = me;

  // Bootstrap once to learn the websocket URL; the provider re-fetches a fresh
  // ticket on every (re)connect so short-lived tickets never strand a session.
  useEffect(() => {
    let alive = true;
    createTicket({ boardId })
      .then((t) => { if (alive) setUrl(t.url); })
      .catch(() => { if (alive) toast.error("Could not open the board connection"); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardId]);

  useEffect(() => {
    if (!url || !me) return;

    const doc = new Y.Doc();
    const yarray = doc.getArray<Y.Map<unknown>>("elements");
    const moderated = doc.getArray<string>("moderated");
    docRef.current = doc;
    arrayRef.current = yarray;
    moderatedRef.current = moderated;

    const awareness = new Awareness(doc);
    let ticketFailures = 0;
    const provider = new HocuspocusProvider({
      url,
      name: boardId,
      document: doc,
      awareness,
      token: async () => {
        try {
          const ticket = await createTicket({ boardId });
          ticketFailures = 0;
          return ticket.token;
        } catch (err) {
          // Access was revoked mid-session; retrying forever would spam toasts.
          if (++ticketFailures >= 3) {
            toast.error("You no longer have access to this board");
            setTimeout(() => providerRef.current?.disconnect(), 0);
          }
          throw err;
        }
      },
      onAuthenticationFailed: ({ reason }) => {
        toast.error(`Board connection refused: ${reason}`);
      },
      onStatus: ({ status }) => setConnected(status === "connected"),
      onSynced: () => {
        setSynced(true);
        setWarning(null);
      },
      onClose: ({ event }) => {
        if (event.code === 4205 || event.code === 4403) setResetKey((k) => k + 1);
      },
      onStateless: ({ payload }) => {
        try {
          const msg = JSON.parse(payload) as { type?: string; message?: string };
          if (typeof msg.message !== "string") return;
          if (msg.type === "save-error") setWarning(msg.message);
          else if (msg.type === "board-warning") toast.warning(msg.message);
        } catch {
          // Ignore anything that is not one of our own notices.
        }
      },
    });
    providerRef.current = provider;

    const undoManager = new Y.UndoManager(yarray, {
      trackedOrigins: new Set([LOCAL_ORIGIN]),
      captureTimeout: 250,
    });
    undoRef.current = undoManager;
    const bumpStacks = () => {
      setCanUndo(undoManager.undoStack.length > 0);
      setCanRedo(undoManager.redoStack.length > 0);
    };
    undoManager.on("stack-item-added", bumpStacks);
    undoManager.on("stack-item-popped", bumpStacks);
    undoManager.on("stack-cleared", bumpStacks);

    const readElements = () => {
      const index = new Map<string, Y.Map<unknown>>();
      const tombstones = new Set(moderated.toArray());
      const next: BoardElement[] = [];
      for (const item of yarray.toArray()) {
        const obj = item.toJSON() as BoardElement;
        if (!obj || !obj.clientId || tombstones.has(obj.clientId)) continue;
        index.set(obj.clientId, item);
        next.push(obj);
      }
      indexRef.current = index;
      // Preserve object identity for unchanged elements so the render caches hit.
      const stable = stabilizeElements(prevElementsRef.current, next);
      prevElementsRef.current = stable;
      setElements(stable);
    };

    const readPresences = () => {
      const states = awareness.getStates() as Map<number, AwarenessState>;
      const local = awareness.clientID;
      const out: PresenceUser[] = [];
      const now = Date.now();
      states.forEach((state, clientId) => {
        if (clientId === local || !state?.user) return;
        out.push({
          userId: state.user.id,
          name: state.user.name,
          imageUrl: state.user.imageUrl ?? undefined,
          color: state.user.color,
          role: state.user.role,
          tool: state.tool ?? "select",
          cursor: state.cursor ?? null,
          camera: state.camera ?? null,
          liveStroke: state.liveStroke ?? null,
          laser: state.laser ?? null,
          lastSeen: now,
        });
      });
      setPresences(out);
    };

    yarray.observeDeep(readElements);
    moderated.observe(readElements);
    awareness.on("change", readPresences);

    awareness.setLocalStateField("user", {
      id: me._id,
      name: me.name,
      imageUrl: me.imageUrl ?? null,
      color: me.color,
      role: me.role,
    });

    readElements();
    readPresences();

    return () => {
      yarray.unobserveDeep(readElements);
      moderated.unobserve(readElements);
      awareness.off("change", readPresences);
      undoManager.destroy();
      provider.destroy();
      doc.destroy();
      docRef.current = null;
      arrayRef.current = null;
      moderatedRef.current = null;
      providerRef.current = null;
      undoRef.current = null;
      indexRef.current = new Map();
      prevElementsRef.current = [];
      setElements([]);
      setPresences([]);
      setSynced(false);
      setConnected(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardId, url, me?._id, resetKey]);

  const commit = useCallback((els: ElementInput[]) => {
    const doc = docRef.current;
    const yarray = arrayRef.current;
    const user = meRef.current;
    if (!doc || !yarray || !user) return;
    const now = Date.now();
    doc.transact(() => {
      for (const raw of els) {
        const el = quantizeElement(raw);
        const map = new Y.Map<unknown>();
        const record: BoardElement = {
          ...el,
          _id: el.clientId,
          createdBy: user._id,
          createdAt: now,
        };
        for (const [k, value] of Object.entries(record)) {
          if (value !== undefined) map.set(k, value);
        }
        yarray.push([map]);
      }
    }, LOCAL_ORIGIN);
  }, []);

  const move = useCallback((ids: string[], dx: number, dy: number) => {
    const doc = docRef.current;
    if (!doc) return;
    doc.transact(() => {
      for (const id of ids) {
        const map = indexRef.current.get(id);
        if (!map) continue;
        const points = map.get("points") as number[] | undefined;
        if (points) {
          map.set("points", points.map((n, i) => n + (i % 2 === 0 ? dx : dy)));
        }
        for (const key of ["x", "y", "x2", "y2"] as const) {
          const value = map.get(key) as number | undefined;
          if (value !== undefined) {
            map.set(key, value + (key === "x" || key === "x2" ? dx : dy));
          }
        }
      }
    }, LOCAL_ORIGIN);
  }, []);

  const remove = useCallback((ids: string[]) => {
    const doc = docRef.current;
    const yarray = arrayRef.current;
    if (!doc || !yarray) return;
    const targets = new Set(ids);
    const user = meRef.current;
    doc.transact(() => {
      const moderated = moderatedRef.current;
      const buried: string[] = [];
      // Delete right-to-left so earlier indices stay valid.
      for (let i = yarray.length - 1; i >= 0; i--) {
        const item = yarray.get(i);
        const id = item.get("_id") as string;
        if (!targets.has(id)) continue;
        // A teacher's removal is final: without a tombstone the author's redo
        // stack would resurrect it on the next keystroke.
        if (user?.role === "teacher" && item.get("createdBy") !== user._id) buried.push(id);
        yarray.delete(i, 1);
      }
      if (moderated && buried.length > 0) moderated.push(buried);
    }, LOCAL_ORIGIN);
  }, []);

  const editText = useCallback((id: string, text: string) => {
    const doc = docRef.current;
    const map = indexRef.current.get(id);
    if (!doc || !map) return;
    if (!text.trim() && map.get("type") === "text") {
      remove([id]);
      return;
    }
    doc.transact(() => { map.set("text", text); }, LOCAL_ORIGIN);
  }, [remove]);

  const setPresence = useCallback((p: PresencePayload) => {
    const awareness = providerRef.current?.awareness;
    if (!awareness) return;
    const next = { ...(awareness.getLocalState() ?? {}) } as Record<string, unknown>;
    for (const [key, value] of Object.entries(p)) next[key] = value ?? null;
    // One setLocalState instead of one per field: each call is its own websocket
    // frame, so a cursor + laser + tool change used to cost three.
    awareness.setLocalState(next);
  }, []);

  const undo = useCallback(() => { undoRef.current?.undo(); }, []);
  const redo = useCallback(() => { undoRef.current?.redo(); }, []);

  const clear = useCallback(() => {
    const doc = docRef.current;
    const yarray = arrayRef.current;
    if (!doc || !yarray) return;
    const user = meRef.current;
    doc.transact(() => {
      const moderated = moderatedRef.current;
      if (user?.role === "teacher" && moderated) {
        const buried = yarray
          .toArray()
          .filter((item) => item.get("createdBy") !== user._id)
          .map((item) => item.get("_id") as string);
        if (buried.length > 0) moderated.push(buried);
      }
      yarray.delete(0, yarray.length);
    }, LOCAL_ORIGIN);
    undoRef.current?.clear();
  }, []);

  return {
    elements, presences, connected, synced, canUndo, canRedo, warning,
    commit, move, remove, editText, setPresence, undo, redo, clear,
  };
}