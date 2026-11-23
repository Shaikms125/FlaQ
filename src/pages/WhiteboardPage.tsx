import { Component, useCallback, useEffect, useMemo } from "react";
import type { ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { ArrowLeft, Loader2, WifiOff } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import WhiteboardWorkspace from "@/components/whiteboard/WhiteboardWorkspace";
import { useWhiteboardStore } from "@/hooks/useWhiteboardStore";
import type { Background, ElementInput, PresencePayload } from "@/lib/whiteboard/types";

class BoardErrorBoundary extends Component<
  { children: ReactNode; classId: string },
  { hasError: boolean }
> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-dvh flex-col items-center justify-center gap-4 bg-background px-6 text-center">
          <div className="flex size-14 items-center justify-center rounded-2xl bg-muted">
            <WifiOff className="text-muted-foreground" />
          </div>
          <div>
            <h1 className="text-lg font-semibold">This board is unavailable</h1>
            <p className="mt-1 max-w-sm text-sm text-muted-foreground">
              It may have been deleted, or you are no longer a member of this class.
            </p>
          </div>
          <Button variant="outline" nativeButton={false} render={<Link to={`/classes/${this.props.classId}`} />}>
            <ArrowLeft size={15} /> Back to class
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function WhiteboardPage() {
  const { classId, boardId } = useParams<{ classId: string; boardId: Id<"whiteboards"> }>();
  const navigate = useNavigate();

  return (
    <BoardErrorBoundary classId={classId ?? ""}>
      <BoardLoader classId={classId!} boardId={boardId!} navigate={navigate} />
    </BoardErrorBoundary>
  );
}

function BoardLoader({
  classId,
  boardId,
  navigate,
}: {
  classId: string;
  boardId: Id<"whiteboards">;
  navigate: ReturnType<typeof useNavigate>;
}) {
  const data = useQuery(api.whiteboards.getBoard, { boardId });
  const presences = useQuery(api.whiteboards.getPresence, { boardId });

  const addElements = useMutation(api.whiteboards.addElements).withOptimisticUpdate(
    (store, args) => {
      const cur = store.getQuery(api.whiteboards.getBoard, { boardId: args.boardId });
      if (!cur) return;
      const existing = new Set(cur.elements.map((e) => e.clientId));
      const now = Date.now();
      const additions = args.elements
        .filter((e) => !existing.has(e.clientId))
        .map((e, i) => ({
          ...e,
          _id: `optimistic_${e.clientId}` as Id<"board_elements">,
          _creationTime: now,
          boardId: args.boardId,
          createdBy: cur.me._id,
          createdAt: now + i,
        }));
      store.setQuery(api.whiteboards.getBoard, { boardId: args.boardId }, {
        ...cur,
        elements: [...cur.elements, ...additions],
      });
    }
  );

  const moveElements = useMutation(api.whiteboards.moveElements).withOptimisticUpdate(
    (store, args) => {
      const cur = store.getQuery(api.whiteboards.getBoard, { boardId: args.boardId });
      if (!cur) return;
      const ids = new Set(args.elementIds);
      store.setQuery(api.whiteboards.getBoard, { boardId: args.boardId }, {
        ...cur,
        elements: cur.elements.map((e) => {
          if (!ids.has(e._id)) return e;
          return {
            ...e,
            ...(e.points ? { points: e.points.map((n, i) => n + (i % 2 === 0 ? args.dx : args.dy)) } : {}),
            ...(e.x !== undefined ? { x: e.x + args.dx } : {}),
            ...(e.y !== undefined ? { y: e.y + args.dy } : {}),
            ...(e.x2 !== undefined ? { x2: e.x2 + args.dx } : {}),
            ...(e.y2 !== undefined ? { y2: e.y2 + args.dy } : {}),
          };
        }),
      });
    }
  );

  const deleteElements = useMutation(api.whiteboards.deleteElements).withOptimisticUpdate(
    (store, args) => {
      const cur = store.getQuery(api.whiteboards.getBoard, { boardId: args.boardId });
      if (!cur) return;
      const ids = new Set(args.elementIds);
      store.setQuery(api.whiteboards.getBoard, { boardId: args.boardId }, {
        ...cur,
        elements: cur.elements.filter((e) => !ids.has(e._id)),
      });
    }
  );

  const updateElementText = useMutation(api.whiteboards.updateElementText).withOptimisticUpdate(
    (store, args) => {
      const cur = store.getQuery(api.whiteboards.getBoard, { boardId: args.boardId });
      if (!cur) return;
      store.setQuery(api.whiteboards.getBoard, { boardId: cur.board._id }, {
        ...cur,
        elements: cur.elements
          .map((e) => (e._id === args.elementId ? { ...e, text: args.text } : e))
          .filter((e) => !(e._id === args.elementId && e.type === "text" && !args.text.trim())),
      });
    }
  );

  const renameBoard = useMutation(api.whiteboards.renameBoard);
  const setLocked = useMutation(api.whiteboards.setLocked);
  const setBackground = useMutation(api.whiteboards.setBackground);
  const clearBoard = useMutation(api.whiteboards.clearBoard);
  const deleteBoard = useMutation(api.whiteboards.deleteBoard);
  const updatePresence = useMutation(api.whiteboards.updatePresence);
  const leaveBoard = useMutation(api.whiteboards.leaveBoard);

  useEffect(() => {
    return () => {
      leaveBoard({ boardId }).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardId]);

  const onCommit = useCallback(
    (els: ElementInput[]) => {
      addElements({ boardId, elements: els }).catch((err) => {
        toast.error(err instanceof Error ? err.message : "Could not save your drawing");
      });
    },
    [addElements, boardId]
  );

  const onMove = useCallback(
    (ids: string[], dx: number, dy: number) => {
      moveElements({
        boardId,
        elementIds: ids as Id<"board_elements">[],
        dx,
        dy,
      }).catch(() => toast.error("Could not move the element"));
    },
    [moveElements, boardId]
  );

  const onDelete = useCallback(
    (ids: string[]) => {
      deleteElements({ boardId, elementIds: ids as Id<"board_elements">[] }).catch(() =>
        toast.error("Could not delete")
      );
    },
    [deleteElements, boardId]
  );

  const onEditText = useCallback(
    (id: string, text: string) => {
      updateElementText({ boardId, elementId: id as Id<"board_elements">, text }).catch(() =>
        toast.error("Could not save text")
      );
    },
    [updateElementText, boardId]
  );

  const onPresence = useCallback(
    (p: PresencePayload) => {
      updatePresence({
        boardId,
        tool: useWhiteboardStore.getState().tool,
        ...p,
      }).catch(() => {});
    },
    [updatePresence, boardId]
  );

  const workspace = useMemo(() => {
    if (!data) return null;
    return (
      <WhiteboardWorkspace
        board={{
          _id: data.board._id,
          classId: data.board.classId,
          title: data.board.title,
          isLocked: data.board.isLocked,
          background: data.board.background,
        }}
        elements={data.elements}
        presences={presences ?? []}
        me={{ ...data.me, role: data.role }}
        onCommit={onCommit}
        onMove={onMove}
        onDelete={onDelete}
        onEditText={onEditText}
        onPresence={onPresence}
        onRename={(title) => {
          renameBoard({ boardId, title }).catch(() => toast.error("Could not rename board"));
        }}
        onToggleLock={() => {
          setLocked({ boardId, isLocked: !data.board.isLocked }).catch(() =>
            toast.error("Could not update lock")
          );
        }}
        onBackground={(background: Background) => {
          setBackground({ boardId, background }).catch(() =>
            toast.error("Could not change background")
          );
        }}
        onClear={() => {
          clearBoard({ boardId }).catch(() => toast.error("Could not clear board"));
        }}
        onDeleteBoard={() => {
          deleteBoard({ boardId })
            .then(() => {
              toast.success("Board deleted");
              navigate(`/classes/${classId}`);
            })
            .catch(() => toast.error("Could not delete board"));
        }}
      />
    );
  }, [
    data, presences, classId, boardId, navigate,
    onCommit, onMove, onDelete, onEditText, onPresence,
    renameBoard, setLocked, setBackground, clearBoard, deleteBoard,
  ]);

  if (data === undefined) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-3 bg-background">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
        <p className="text-sm font-medium text-muted-foreground">Opening board…</p>
      </div>
    );
  }

  return workspace;
}