import { useEffect, useRef, useState } from "react";
import type {
  Background, BoardElement, BoardUser, CanvasApi, ElementInput,
  HistoryOp, Point, PresencePayload, PresenceUser, Tool,
} from "@/lib/whiteboard/types";
import {
  MAX_ZOOM, MIN_ZOOM, STICKY_SIZE, newClientId, toElementInput,
} from "@/lib/whiteboard/types";
import {
  anchorOf, boundsOverlap, capPoints, elementBounds, hitTest,
  quantizeElement, round2, round2Points, simplifyPoints, unionBounds,
} from "@/lib/whiteboard/geometry";
import {
  PAPER_LIGHT, drawBackground, drawElement, drawLaserTrail,
  drawLiveStroke, drawRemoteCursor, isDarkTheme, pruneTrail, resolveColor,
} from "@/lib/whiteboard/render";
import type { TrailPoint } from "@/lib/whiteboard/render";
import { useWhiteboardStore } from "@/hooks/useWhiteboardStore";

interface BoardCanvasProps {
  elements: BoardElement[];
  presences: PresenceUser[];
  me: BoardUser;
  canDraw: boolean;
  background: Background;
  onCommit: (els: ElementInput[]) => void;
  onMove: (ids: string[], dx: number, dy: number) => void;
  onDelete: (ids: string[]) => void;
  onEditText: (id: string, text: string) => void;
  onPresence: (p: PresencePayload) => void;
  onHistory: (op: HistoryOp) => void;
  onUndo: () => void;
  onRedo: () => void;
  apiRef: React.MutableRefObject<CanvasApi | null>;
}

interface Camera { x: number; y: number; zoom: number }

type Gesture =
  | { mode: "pan"; startClient: Point; startCam: Camera }
  | { mode: "draw"; base: ElementInput; points: number[] }
  | { mode: "shape"; base: ElementInput; start: Point }
  | { mode: "move"; id: string; start: Point; anchor: Point; moved: boolean }
  | { mode: "erase"; erased: Set<string> }
  | { mode: "laser" }
  | { mode: "click"; tool: "text" | "sticky" }
  | { mode: "pinch"; startDist: number; startZoom: number; startCam: Camera; startCenter: Point };

interface EditorState {
  mode: "new-text" | "new-sticky" | "edit";
  id?: string;
  x: number;
  y: number;
  value: string;
  before?: string;
  fontSize: number;
  color: string;
}

const TOOL_KEYS: Record<string, Tool> = {
  v: "select", p: "pen", h: "highlighter", e: "eraser",
  l: "line", a: "arrow", r: "rect", o: "ellipse",
  t: "text", n: "sticky", q: "laser",
};

const DRAW_TOOLS: Tool[] = [
  "pen", "highlighter", "eraser", "line", "arrow",
  "rect", "ellipse", "text", "sticky",
];

export default function BoardCanvas(props: BoardCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const editorDivRef = useRef<HTMLDivElement>(null);
  const editorTaRef = useRef<HTMLTextAreaElement>(null);

  const propsRef = useRef(props);
  propsRef.current = props;

  const camRef = useRef<Camera>({ x: 0, y: 0, zoom: 1 });
  const sizeRef = useRef({ w: 0, h: 0, dpr: 1 });
  const dirtyRef = useRef(true);
  const elementsRef = useRef<BoardElement[]>(props.elements);
  const presencesRef = useRef<PresenceUser[]>(props.presences);
  const hiddenRef = useRef(new Set<string>());
  const overridesRef = useRef(
    new Map<string, { dx: number; dy: number; expectX: number; expectY: number; at: number }>()
  );
  const pendingRef = useRef<ElementInput | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const pointersRef = useRef(new Map<number, Point>());
  const spaceRef = useRef(false);
  const lastScreenRef = useRef<Point | null>(null);
  const localTrailRef = useRef<TrailPoint[]>([]);
  const remoteTrailsRef = useRef(new Map<string, TrailPoint[]>());
  const lastLaserRef = useRef(new Map<string, Point>());
  const initializedRef = useRef(false);

  const presencePendingRef = useRef<PresencePayload>({});
  const presenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const presenceDelayRef = useRef(90);
  const lastFrameRef = useRef(0);

  const [editor, setEditor] = useState<EditorState | null>(null);
  const editorRef = useRef<EditorState | null>(null);
  editorRef.current = editor;
  const editorCommittedRef = useRef(false);

  const tool = useWhiteboardStore((s) => s.tool);
  const [panning, setPanning] = useState(false);

  const markDirty = () => { dirtyRef.current = true; };

  const toWorld = (clientX: number, clientY: number): Point => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const cam = camRef.current;
    return {
      x: (clientX - rect.left - cam.x) / cam.zoom,
      y: (clientY - rect.top - cam.y) / cam.zoom,
    };
  };

  const toScreen = (x: number, y: number): Point => {
    const cam = camRef.current;
    return { x: x * cam.zoom + cam.x, y: y * cam.zoom + cam.y };
  };

  // ── presence throttling ──────────────────────────────────────
  const flushPresence = (extra?: PresencePayload) => {
    if (presenceTimerRef.current) {
      clearTimeout(presenceTimerRef.current);
      presenceTimerRef.current = null;
    }
    const payload = { ...presencePendingRef.current, ...extra };
    presencePendingRef.current = {};
    if (Object.keys(payload).length > 0) {
      propsRef.current.onPresence(payload);
    }
  };

  const schedulePresence = (partial: PresencePayload) => {
    presencePendingRef.current = { ...presencePendingRef.current, ...partial };
    const pending = presencePendingRef.current;
    // Only the teacher's cursor/camera need to feel live for everyone.
    // Students: fast while drawing/lasing, 1 Hz for idle cursor moves.
    const active = pending.liveStroke != null || pending.laser != null;
    const delay = propsRef.current.me.role === "teacher" ? 90 : active ? 120 : 1000;
    if (presenceTimerRef.current && delay >= presenceDelayRef.current) return;
    if (presenceTimerRef.current) clearTimeout(presenceTimerRef.current);
    presenceDelayRef.current = delay;
    presenceTimerRef.current = setTimeout(() => {
      presenceTimerRef.current = null;
      const payload = presencePendingRef.current;
      presencePendingRef.current = {};
      if (Object.keys(payload).length > 0) {
        propsRef.current.onPresence(payload);
      }
    }, delay);
  };

  // Student cameras are never consumed (follow tracks the teacher), so don't pay for them.
  const scheduleCamera = () => {
    if (propsRef.current.me.role === "teacher") {
      schedulePresence({ camera: { ...camRef.current } });
    }
  };

  // ── camera helpers ───────────────────────────────────────────
  const applyZoom = (nz: number, px: number, py: number) => {
    const cam = camRef.current;
    const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nz));
    cam.x = px - (px - cam.x) * (zoom / cam.zoom);
    cam.y = py - (py - cam.y) * (zoom / cam.zoom);
    cam.zoom = zoom;
    useWhiteboardStore.getState().setZoom(zoom);
    useWhiteboardStore.getState().setFollow(false);
    scheduleCamera();
    markDirty();
  };

  const zoomBy = (factor: number) => {
    const { w, h } = sizeRef.current;
    applyZoom(camRef.current.zoom * factor, w / 2, h / 2);
  };

  const resetZoom = () => {
    const { w, h } = sizeRef.current;
    applyZoom(1, w / 2, h / 2);
  };

  const fitContent = () => {
    const els = elementsRef.current.filter((e) => !hiddenRef.current.has(e._id));
    const bounds = unionBounds(els.map((e) => elementBounds(e)));
    const { w, h } = sizeRef.current;
    if (!bounds || w === 0) {
      camRef.current = { x: w / 2, y: h / 2, zoom: 1 };
    } else {
      const bw = Math.max(50, bounds.maxX - bounds.minX);
      const bh = Math.max(50, bounds.maxY - bounds.minY);
      const zoom = Math.max(MIN_ZOOM, Math.min(2, Math.min(w / bw, h / bh) * 0.85));
      camRef.current = {
        x: w / 2 - ((bounds.minX + bounds.maxX) / 2) * zoom,
        y: h / 2 - ((bounds.minY + bounds.maxY) / 2) * zoom,
        zoom,
      };
    }
    useWhiteboardStore.getState().setZoom(camRef.current.zoom);
    scheduleCamera();
    markDirty();
  };

  const exportPNG = async (title: string): Promise<boolean> => {
    const els = elementsRef.current.filter((e) => !hiddenRef.current.has(e._id));
    const bounds = unionBounds(els.map((e) => elementBounds(e)));
    if (!bounds) return false;
    const pad = 60;
    const bw = bounds.maxX - bounds.minX + pad * 2;
    const bh = bounds.maxY - bounds.minY + pad * 2;
    const scale = Math.min(2, 4096 / Math.max(bw, bh));
    const off = document.createElement("canvas");
    off.width = Math.ceil(bw * scale);
    off.height = Math.ceil(bh * scale);
    const ctx = off.getContext("2d");
    if (!ctx) return false;
    ctx.fillStyle = PAPER_LIGHT;
    ctx.fillRect(0, 0, off.width, off.height);
    ctx.scale(scale, scale);
    ctx.translate(-bounds.minX + pad, -bounds.minY + pad);
    for (const el of els) drawElement(ctx, el, false);
    const blob = await new Promise<Blob | null>((res) => off.toBlob(res, "image/png"));
    if (!blob) return false;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.replace(/[^\w\- ]+/g, "").trim() || "whiteboard"}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return true;
  };

  // ── element helpers ──────────────────────────────────────────
  const commitElements = (els: ElementInput[]): ElementInput[] => {
    const out = els.map(quantizeElement);
    propsRef.current.onCommit(out);
    return out;
  };

  const finishDraw = (points: number[], base: ElementInput) => {
    pendingRef.current = null;
    flushPresence({ liveStroke: null });
    let pts = round2Points(capPoints(simplifyPoints(points, 0.75 / camRef.current.zoom), 1024));
    if (pts.length === 2) pts = [pts[0], pts[1], round2(pts[0] + 0.01), round2(pts[1] + 0.01)];
    const [input] = commitElements([{ ...base, points: pts }]);
    propsRef.current.onHistory({ kind: "add", clientIds: [input.clientId], snapshot: [input] });
    markDirty();
  };

  const canModify = (el: BoardElement) =>
    propsRef.current.canDraw &&
    (el.createdBy === propsRef.current.me._id || propsRef.current.me.role === "teacher");

  const topElementAt = (p: Point, types?: string[]): BoardElement | null => {
    const tol = 6 / camRef.current.zoom;
    const els = elementsRef.current;
    for (let i = els.length - 1; i >= 0; i--) {
      const el = els[i];
      if (hiddenRef.current.has(el._id)) continue;
      if (types && !types.includes(el.type)) continue;
      const ov = overridesRef.current.get(el._id);
      const q = ov ? { x: p.x - ov.dx, y: p.y - ov.dy } : p;
      if (hitTest(el, q.x, q.y, tol)) return el;
    }
    return null;
  };

  const deleteSelected = () => {
    const { selectedId, setSelectedId } = useWhiteboardStore.getState();
    if (!selectedId) return;
    const el = elementsRef.current.find((e) => e._id === selectedId);
    if (!el || !canModify(el)) return;
    hiddenRef.current.add(el._id);
    propsRef.current.onDelete([el._id]);
    propsRef.current.onHistory({ kind: "delete", clientIds: [el.clientId], snapshot: [toElementInput(el)] });
    setSelectedId(null);
    markDirty();
  };

  // ── editor ───────────────────────────────────────────────────
  const openEditor = (state: EditorState) => {
    editorCommittedRef.current = false;
    setEditor(state);
    markDirty();
  };

  const closeEditor = () => {
    editorRef.current = null;
    setEditor(null);
    markDirty();
  };

  const commitEditor = () => {
    const ed = editorRef.current;
    if (!ed || editorCommittedRef.current) return;
    editorCommittedRef.current = true;
    const value = editorTaRef.current?.value ?? ed.value;
    const p = propsRef.current;
    const store = useWhiteboardStore.getState();
    if (ed.mode === "new-text") {
      if (value.trim()) {
        const input: ElementInput = {
          clientId: newClientId(), type: "text",
          x: ed.x, y: ed.y, text: value,
          fontSize: ed.fontSize, color: ed.color,
          strokeWidth: 1, opacity: 1,
        };
        const [saved] = commitElements([input]);
        p.onHistory({ kind: "add", clientIds: [saved.clientId], snapshot: [saved] });
      }
    } else if (ed.mode === "new-sticky") {
      if (value.trim()) {
        const input: ElementInput = {
          clientId: newClientId(), type: "sticky",
          x: ed.x - STICKY_SIZE / 2, y: ed.y - STICKY_SIZE / 2,
          w: STICKY_SIZE, h: STICKY_SIZE,
          text: value, fontSize: 16, color: store.stickyColor,
          strokeWidth: 1, opacity: 1,
        };
        const [saved] = commitElements([input]);
        p.onHistory({ kind: "add", clientIds: [saved.clientId], snapshot: [saved] });
      }
    } else if (ed.mode === "edit" && ed.id) {
      const el = elementsRef.current.find((e) => e._id === ed.id);
      if (el && value !== ed.before) {
        if (el.type === "text" && !value.trim()) {
          hiddenRef.current.add(el._id);
          p.onDelete([el._id]);
          p.onHistory({ kind: "delete", clientIds: [el.clientId], snapshot: [toElementInput(el)] });
        } else {
          p.onEditText(el._id, value);
          p.onHistory({ kind: "text", clientId: el.clientId, before: ed.before ?? "", after: value, snapshot: toElementInput(el) });
        }
      }
    }
    closeEditor();
  };

  // ── pointer handlers ─────────────────────────────────────────
  const eraseAt = (p: Point, erased: Set<string>) => {
    const tol = 8 / camRef.current.zoom;
    for (const el of elementsRef.current) {
      if (hiddenRef.current.has(el._id) || erased.has(el._id)) continue;
      if (!canModify(el)) continue;
      if (hitTest(el, p.x, p.y, tol)) {
        erased.add(el._id);
        hiddenRef.current.add(el._id);
      }
    }
    markDirty();
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button === 2) return;
    const canvas = canvasRef.current!;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // pointer may already be released (e.g. synthetic events)
    }
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const store = useWhiteboardStore.getState();
    const p = propsRef.current;

    if (pointersRef.current.size === 2) {
      const pts = [...pointersRef.current.values()];
      const center = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      // Palm/second-finger contact mid-stroke: keep the ink drawn so far.
      const prev = gestureRef.current;
      if (prev?.mode === "draw" && prev.points.length >= 4) {
        finishDraw(prev.points, prev.base);
      } else {
        pendingRef.current = null;
        flushPresence({ liveStroke: null });
      }
      gestureRef.current = {
        mode: "pinch",
        startDist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
        startZoom: camRef.current.zoom,
        startCam: { ...camRef.current },
        startCenter: center,
      };
      markDirty();
      return;
    }

    const world = toWorld(e.clientX, e.clientY);
    const wantsPan = e.button === 1 || tool === "hand" || spaceRef.current;
    const effectiveTool: Tool =
      !p.canDraw && DRAW_TOOLS.includes(tool) ? "hand" : tool;

    if (wantsPan || effectiveTool === "hand") {
      gestureRef.current = {
        mode: "pan",
        startClient: { x: e.clientX, y: e.clientY },
        startCam: { ...camRef.current },
      };
      setPanning(true);
      store.setFollow(false);
      return;
    }

    switch (effectiveTool) {
      case "pen":
      case "highlighter": {
        const base: ElementInput = {
          clientId: newClientId(), type: "stroke",
          color: store.color,
          strokeWidth: effectiveTool === "highlighter" ? store.strokeWidth * 3.5 : store.strokeWidth,
          opacity: effectiveTool === "highlighter" ? 0.35 : 1,
        };
        gestureRef.current = { mode: "draw", base, points: [world.x, world.y] };
        pendingRef.current = { ...base, points: [world.x, world.y] };
        markDirty();
        break;
      }
      case "line":
      case "arrow":
      case "rect":
      case "ellipse": {
        const base: ElementInput = {
          clientId: newClientId(),
          type: effectiveTool,
          color: store.color,
          strokeWidth: store.strokeWidth,
          opacity: 1,
        };
        gestureRef.current = { mode: "shape", base, start: world };
        pendingRef.current =
          effectiveTool === "line" || effectiveTool === "arrow"
            ? { ...base, x: world.x, y: world.y, x2: world.x, y2: world.y }
            : { ...base, x: world.x, y: world.y, w: 0.01, h: 0.01 };
        markDirty();
        break;
      }
      case "text":
      case "sticky":
        gestureRef.current = { mode: "click", tool: effectiveTool };
        break;
      case "select": {
        const hit = topElementAt(world);
        if (hit) {
          store.setSelectedId(hit._id);
          if (canModify(hit)) {
            gestureRef.current = {
              mode: "move", id: hit._id, start: world,
              anchor: anchorOf(hit), moved: false,
            };
          } else {
            gestureRef.current = {
              mode: "pan",
              startClient: { x: e.clientX, y: e.clientY },
              startCam: { ...camRef.current },
            };
          }
        } else {
          store.setSelectedId(null);
          gestureRef.current = {
            mode: "pan",
            startClient: { x: e.clientX, y: e.clientY },
            startCam: { ...camRef.current },
          };
        }
        markDirty();
        break;
      }
      case "eraser": {
        const erased = new Set<string>();
        gestureRef.current = { mode: "erase", erased };
        eraseAt(world, erased);
        break;
      }
      case "laser":
        gestureRef.current = { mode: "laser" };
        localTrailRef.current.push({ x: world.x, y: world.y, t: performance.now() });
        schedulePresence({ laser: world });
        markDirty();
        break;
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    lastScreenRef.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    const world = toWorld(e.clientX, e.clientY);
    const g = gestureRef.current;
    schedulePresence({ cursor: world });
    if (useWhiteboardStore.getState().tool === "eraser") markDirty();

    if (!g) return;

    if (g.mode === "pinch") {
      if (pointersRef.current.size < 2) return;
      const pts = [...pointersRef.current.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const center = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      const cam = camRef.current;
      const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, g.startZoom * (dist / Math.max(1, g.startDist))));
      const worldCenterX = (g.startCenter.x - rect.left - g.startCam.x) / g.startCam.zoom;
      const worldCenterY = (g.startCenter.y - rect.top - g.startCam.y) / g.startCam.zoom;
      cam.zoom = zoom;
      cam.x = center.x - rect.left - worldCenterX * zoom;
      cam.y = center.y - rect.top - worldCenterY * zoom;
      useWhiteboardStore.getState().setZoom(zoom);
      useWhiteboardStore.getState().setFollow(false);
      scheduleCamera();
      markDirty();
      return;
    }

    switch (g.mode) {
      case "pan": {
        const cam = camRef.current;
        cam.x = g.startCam.x + (e.clientX - g.startClient.x);
        cam.y = g.startCam.y + (e.clientY - g.startClient.y);
        scheduleCamera();
        markDirty();
        break;
      }
      case "draw": {
        const pts = g.points;
        const lastX = pts[pts.length - 2];
        const lastY = pts[pts.length - 1];
        const minDist = 1.2 / camRef.current.zoom;
        if (Math.hypot(world.x - lastX, world.y - lastY) >= minDist) {
          pts.push(world.x, world.y);
          pendingRef.current = { ...g.base, points: pts };
          let wire = simplifyPoints(pts, 2 / camRef.current.zoom);
          if (wire.length > 2000) wire = simplifyPoints(pts, 6 / camRef.current.zoom);
          schedulePresence({
            liveStroke: {
              points: round2Points(capPoints(wire, 2000)),
              color: g.base.color,
              strokeWidth: g.base.strokeWidth,
              opacity: g.base.opacity,
            },
          });
          markDirty();
        }
        break;
      }
      case "shape": {
        let dx = world.x - g.start.x;
        let dy = world.y - g.start.y;
        if (e.shiftKey) {
          if (g.base.type === "rect" || g.base.type === "ellipse") {
            const m = Math.max(Math.abs(dx), Math.abs(dy));
            dx = Math.sign(dx || 1) * m;
            dy = Math.sign(dy || 1) * m;
          } else {
            const angle = Math.atan2(dy, dx);
            const snapped = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
            const len = Math.hypot(dx, dy);
            dx = len * Math.cos(snapped);
            dy = len * Math.sin(snapped);
          }
        }
        if (g.base.type === "line" || g.base.type === "arrow") {
          pendingRef.current = {
            ...g.base, x: g.start.x, y: g.start.y,
            x2: g.start.x + dx, y2: g.start.y + dy,
          };
        } else {
          pendingRef.current = {
            ...g.base,
            x: Math.min(g.start.x, g.start.x + dx),
            y: Math.min(g.start.y, g.start.y + dy),
            w: Math.max(0.01, Math.abs(dx)),
            h: Math.max(0.01, Math.abs(dy)),
          };
        }
        markDirty();
        break;
      }
      case "move": {
        const dx = world.x - g.start.x;
        const dy = world.y - g.start.y;
        if (Math.hypot(dx, dy) > 2 / camRef.current.zoom) g.moved = true;
        overridesRef.current.set(g.id, {
          dx, dy,
          expectX: g.anchor.x + dx, expectY: g.anchor.y + dy,
          at: performance.now(),
        });
        markDirty();
        break;
      }
      case "erase":
        eraseAt(world, g.erased);
        break;
      case "laser":
        localTrailRef.current.push({ x: world.x, y: world.y, t: performance.now() });
        if (localTrailRef.current.length > 60) localTrailRef.current.shift();
        schedulePresence({ laser: world });
        markDirty();
        break;
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    pointersRef.current.delete(e.pointerId);
    const g = gestureRef.current;
    if (g?.mode === "pinch") {
      if (pointersRef.current.size < 2) gestureRef.current = null;
      return;
    }
    gestureRef.current = null;
    setPanning(false);
    if (!g) return;
    const p = propsRef.current;
    const world = toWorld(e.clientX, e.clientY);

    switch (g.mode) {
      case "draw": {
        finishDraw(g.points, g.base);
        break;
      }
      case "shape": {
        const el = pendingRef.current;
        pendingRef.current = null;
        if (!el) break;
        const big =
          el.type === "line" || el.type === "arrow"
            ? Math.hypot(el.x2! - el.x!, el.y2! - el.y!) > 3 / camRef.current.zoom
            : el.w! > 3 / camRef.current.zoom || el.h! > 3 / camRef.current.zoom;
        if (big) {
          const [saved] = commitElements([el]);
          p.onHistory({ kind: "add", clientIds: [saved.clientId], snapshot: [saved] });
        }
        markDirty();
        break;
      }
      case "move": {
        const ov = overridesRef.current.get(g.id);
        if (g.moved && ov) {
          ov.at = performance.now();
          p.onMove([g.id], ov.dx, ov.dy);
          const movedEl = elementsRef.current.find((el) => el._id === g.id);
          if (movedEl) {
            p.onHistory({ kind: "move", clientIds: [movedEl.clientId], dx: ov.dx, dy: ov.dy });
          }
        } else {
          overridesRef.current.delete(g.id);
        }
        markDirty();
        break;
      }
      case "erase": {
        const ids = [...g.erased];
        if (ids.length > 0) {
          const els = elementsRef.current.filter((el) => g.erased.has(el._id));
          p.onDelete(ids);
          p.onHistory({ kind: "delete", clientIds: els.map((el) => el.clientId), snapshot: els.map(toElementInput) });
        }
        break;
      }
      case "laser":
        flushPresence({ laser: null });
        break;
      case "click": {
        const store = useWhiteboardStore.getState();
        if (g.tool === "text") {
          openEditor({
            mode: "new-text", x: world.x, y: world.y, value: "",
            fontSize: store.fontSize, color: store.color,
          });
        } else {
          openEditor({
            mode: "new-sticky", x: world.x, y: world.y, value: "",
            fontSize: 16, color: store.stickyColor,
          });
        }
        break;
      }
    }
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const world = toWorld(e.clientX, e.clientY);
    const hit = topElementAt(world, ["text", "sticky"]);
    if (hit && canModify(hit)) {
      useWhiteboardStore.getState().setSelectedId(hit._id);
      openEditor({
        mode: "edit", id: hit._id,
        x: hit.x!, y: hit.y!,
        value: hit.text ?? "", before: hit.text ?? "",
        fontSize: hit.fontSize ?? (hit.type === "sticky" ? 16 : 24),
        color: hit.color,
      });
    }
  };

  // ── effects ──────────────────────────────────────────────────
  useEffect(() => {
    elementsRef.current = props.elements;
    const ids = new Set(props.elements.map((e) => e._id));
    for (const id of hiddenRef.current) if (!ids.has(id)) hiddenRef.current.delete(id);
    const now = performance.now();
    for (const [id, ov] of overridesRef.current) {
      const el = props.elements.find((e) => e._id === id);
      if (!el) { overridesRef.current.delete(id); continue; }
      const a = anchorOf(el);
      if (
        (Math.abs(a.x - ov.expectX) < 0.5 && Math.abs(a.y - ov.expectY) < 0.5) ||
        now - ov.at > 4000
      ) {
        overridesRef.current.delete(id);
      }
    }
    const sel = useWhiteboardStore.getState().selectedId;
    if (sel && !ids.has(sel)) useWhiteboardStore.getState().setSelectedId(null);
    markDirty();
  }, [props.elements]);

  useEffect(() => {
    presencesRef.current = props.presences;
    const now = performance.now();
    const present = new Set(props.presences.map((p) => p.userId));
    for (const id of remoteTrailsRef.current.keys()) {
      if (!present.has(id)) remoteTrailsRef.current.delete(id);
    }
    for (const id of lastLaserRef.current.keys()) {
      if (!present.has(id)) lastLaserRef.current.delete(id);
    }
    for (const p of props.presences) {
      if (p.laser) {
        const last = lastLaserRef.current.get(p.userId);
        if (!last || last.x !== p.laser.x || last.y !== p.laser.y) {
          lastLaserRef.current.set(p.userId, p.laser);
          let trail = remoteTrailsRef.current.get(p.userId);
          if (!trail) {
            trail = [];
            remoteTrailsRef.current.set(p.userId, trail);
          }
          trail.push({ x: p.laser.x, y: p.laser.y, t: now });
          if (trail.length > 60) trail.shift();
        }
      }
    }
    markDirty();
  }, [props.presences]);

  useEffect(() => {
    if (!props.canDraw && DRAW_TOOLS.includes(useWhiteboardStore.getState().tool)) {
      useWhiteboardStore.getState().setTool("hand");
    }
  }, [props.canDraw]);

  // resize
  useEffect(() => {
    const container = containerRef.current!;
    const canvas = canvasRef.current!;
    const resize = () => {
      const rect = container.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      sizeRef.current = { w: rect.width, h: rect.height, dpr };
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
      canvas.style.width = `${rect.width}px`;
      canvas.style.height = `${rect.height}px`;
      if (!initializedRef.current && rect.width > 0) {
        initializedRef.current = true;
        if (elementsRef.current.length > 0) {
          fitContent();
        } else {
          camRef.current = { x: rect.width / 2, y: rect.height / 2, zoom: 1 };
        }
        scheduleCamera();
        schedulePresence({ cursor: null });
      }
      markDirty();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);
    return () => {
      ro.disconnect();
      // allow re-init after StrictMode's simulated remount so the store zoom
      // stays in sync with the camera fitted on mount
      initializedRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // wheel (non-passive)
  useEffect(() => {
    const canvas = canvasRef.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        const factor = Math.exp(-e.deltaY * 0.0022);
        applyZoom(camRef.current.zoom * factor, e.clientX - rect.left, e.clientY - rect.top);
      } else {
        const cam = camRef.current;
        cam.x -= e.deltaX;
        cam.y -= e.deltaY;
        useWhiteboardStore.getState().setFollow(false);
        scheduleCamera();
        markDirty();
      }
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // keyboard
  useEffect(() => {
    const isEditable = (t: EventTarget | null) =>
      t instanceof HTMLElement &&
      (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);

    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditable(e.target)) return;
      // dialogs/menus own the keyboard while open (tool keys, delete, zoom…)
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
      const store = useWhiteboardStore.getState();
      if (e.code === "Space") {
        if (!spaceRef.current) { spaceRef.current = true; markDirty(); }
        e.preventDefault();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) propsRef.current.onRedo();
        else propsRef.current.onUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        propsRef.current.onRedo();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (TOOL_KEYS[key]) {
        const t = TOOL_KEYS[key];
        if (!propsRef.current.canDraw && DRAW_TOOLS.includes(t)) return;
        store.setTool(t);
        return;
      }
      if (key === "delete" || key === "backspace") {
        e.preventDefault();
        deleteSelected();
        return;
      }
      if (key === "escape") {
        store.setSelectedId(null);
        markDirty();
        return;
      }
      if (key === "+" || key === "=") { zoomBy(1.25); return; }
      if (key === "-") { zoomBy(0.8); return; }
      if (key === "0") { resetZoom(); return; }
      if (key === "1") { fitContent(); return; }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") { spaceRef.current = false; markDirty(); }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // heartbeat + api + render loop
  useEffect(() => {
    propsRef.current.apiRef.current = { zoomBy, resetZoom, fitContent, exportPNG };
    const heartbeat = setInterval(() => {
      schedulePresence({ tool: useWhiteboardStore.getState().tool });
    }, 25_000);

    let raf = 0;
    const frame = (now: number) => {
      const dt = lastFrameRef.current ? Math.min(100, now - lastFrameRef.current) : 16.7;
      lastFrameRef.current = now;
      const store = useWhiteboardStore.getState();
      if (store.follow) {
        const teacher = presencesRef.current.find((p) => p.role === "teacher" && p.camera);
        if (teacher?.camera) {
          const cam = camRef.current;
          const t = teacher.camera;
          const alpha = 1 - Math.pow(0.84, dt / 16.7);
          cam.x += (t.x - cam.x) * alpha;
          cam.y += (t.y - cam.y) * alpha;
          cam.zoom += (t.zoom - cam.zoom) * alpha;
          if (Math.abs(t.zoom - cam.zoom) > 0.001) store.setZoom(cam.zoom);
          dirtyRef.current = true;
        }
      }

      pruneTrail(localTrailRef.current, now);
      let trailsActive = localTrailRef.current.length > 0;
      for (const trail of remoteTrailsRef.current.values()) {
        pruneTrail(trail, now);
        if (trail.length > 0) trailsActive = true;
      }
      if (trailsActive) dirtyRef.current = true;

      if (dirtyRef.current) {
        dirtyRef.current = false;
        draw(now);
      }
      raf = requestAnimationFrame(frame);
    };

    const draw = (now: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const { w, h, dpr } = sizeRef.current;
      if (w === 0 || h === 0) return;
      const cam = camRef.current;
      const dark = isDarkTheme();
      const p = propsRef.current;
      const store = useWhiteboardStore.getState();

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawBackground(ctx, cam, w, h, p.background, dark, dpr);

      ctx.save();
      ctx.translate(cam.x, cam.y);
      ctx.scale(cam.zoom, cam.zoom);
      const view = {
        minX: -cam.x / cam.zoom,
        minY: -cam.y / cam.zoom,
        maxX: (w - cam.x) / cam.zoom,
        maxY: (h - cam.y) / cam.zoom,
      };

      for (const el of elementsRef.current) {
        if (hiddenRef.current.has(el._id)) continue;
        const ov = overridesRef.current.get(el._id);
        const b = elementBounds(el);
        const shifted = ov
          ? { minX: b.minX + ov.dx, minY: b.minY + ov.dy, maxX: b.maxX + ov.dx, maxY: b.maxY + ov.dy }
          : b;
        if (!boundsOverlap(shifted, view)) continue;
        if (ov) {
          ctx.save();
          ctx.translate(ov.dx, ov.dy);
          drawElement(ctx, el, dark);
          ctx.restore();
        } else {
          drawElement(ctx, el, dark);
        }
      }

      if (pendingRef.current) drawElement(ctx, pendingRef.current, dark, false);

      for (const pres of presencesRef.current) {
        if (pres.liveStroke) drawLiveStroke(ctx, pres.liveStroke, dark);
      }

      if (store.selectedId) {
        const el = elementsRef.current.find((e) => e._id === store.selectedId);
        if (el && !hiddenRef.current.has(el._id)) {
          const ov = overridesRef.current.get(el._id);
          const b = elementBounds(el);
          const pad = 6 / cam.zoom;
          ctx.strokeStyle = "#1971c2";
          ctx.lineWidth = 1.5 / cam.zoom;
          ctx.setLineDash([6 / cam.zoom, 4 / cam.zoom]);
          ctx.strokeRect(
            b.minX - pad + (ov?.dx ?? 0), b.minY - pad + (ov?.dy ?? 0),
            b.maxX - b.minX + pad * 2, b.maxY - b.minY + pad * 2
          );
          ctx.setLineDash([]);
        }
      }
      ctx.restore();

      // screen-space overlays
      for (const pres of presencesRef.current) {
        if (pres.cursor) {
          const s = toScreen(pres.cursor.x, pres.cursor.y);
          if (s.x > -60 && s.x < w + 60 && s.y > -60 && s.y < h + 60) {
            drawRemoteCursor(ctx, s.x, s.y, pres.color, pres.name, w, h);
          }
        }
      }
      const screen = (x: number, y: number) => toScreen(x, y);
      drawLaserTrail(ctx, localTrailRef.current, now, screen);
      for (const trail of remoteTrailsRef.current.values()) {
        drawLaserTrail(ctx, trail, now, screen);
      }

      if (store.tool === "eraser" && lastScreenRef.current && p.canDraw) {
        const { x, y } = lastScreenRef.current;
        ctx.strokeStyle = dark ? "rgba(255,255,255,0.6)" : "rgba(30,30,30,0.55)";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(x, y, 8, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (store.tool === "laser" && lastScreenRef.current) {
        const { x, y } = lastScreenRef.current;
        ctx.fillStyle = "rgba(224,49,49,0.9)";
        ctx.beginPath();
        ctx.arc(x, y, 4, 0, Math.PI * 2);
        ctx.fill();
      }

      // position text editor overlay
      const ed = editorRef.current;
      if (ed && editorDivRef.current && editorTaRef.current) {
        const anchorX = ed.mode === "new-sticky" ? ed.x - STICKY_SIZE / 2 : ed.x;
        const anchorY = ed.mode === "new-sticky" ? ed.y - STICKY_SIZE / 2 : ed.y;
        const s = toScreen(anchorX, anchorY);
        let ex = s.x;
        let ey = s.y;
        if (ed.mode === "new-text" || ed.mode === "new-sticky") {
          const { w, h } = sizeRef.current;
          const dw = editorDivRef.current.offsetWidth;
          const dh = editorDivRef.current.offsetHeight;
          ex = Math.min(Math.max(ex, 8), Math.max(8, w - dw - 8));
          ey = Math.min(Math.max(ey, 8), Math.max(8, h - dh - 8));
        }
        editorDivRef.current.style.transform = `translate(${ex}px, ${ey}px)`;
        const ta = editorTaRef.current;
        ta.style.fontSize = `${ed.fontSize * cam.zoom}px`;
        ta.style.lineHeight = "1.3";
        if (ed.mode === "new-sticky" || (ed.mode === "edit" && ed.color.startsWith("#") && isStickyEdit(ed))) {
          ta.style.width = `${STICKY_SIZE * cam.zoom}px`;
          ta.style.height = `${STICKY_SIZE * cam.zoom}px`;
          ta.style.padding = `${14 * cam.zoom}px`;
        } else {
          ta.style.width = `${Math.max(160, 240 * cam.zoom)}px`;
          ta.style.height = "auto";
          ta.style.padding = "2px 4px";
        }
      }
    };

    const isStickyEdit = (ed: EditorState) => {
      const el = elementsRef.current.find((e) => e._id === ed.id);
      return el?.type === "sticky";
    };

    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(heartbeat);
      if (presenceTimerRef.current) clearTimeout(presenceTimerRef.current);
      propsRef.current.apiRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // cursor style
  const effectiveTool = !props.canDraw && DRAW_TOOLS.includes(tool) ? "hand" : tool;
  let cursor = "crosshair";
  if (effectiveTool === "select") cursor = "default";
  else if (effectiveTool === "hand" || spaceRef.current) cursor = panning ? "grabbing" : "grab";
  else if (effectiveTool === "text") cursor = "text";
  else if (effectiveTool === "eraser" || effectiveTool === "laser") cursor = "none";

  const stickyEditing =
    editor &&
    (editor.mode === "new-sticky" ||
      (editor.mode === "edit" &&
        elementsRef.current.find((e) => e._id === editor.id)?.type === "sticky"));

  return (
    <div ref={containerRef} className="absolute inset-0 overflow-hidden">
      <canvas
        ref={canvasRef}
        className="block touch-none"
        style={{ cursor }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
        onContextMenu={(e) => e.preventDefault()}
      />
      {editor && (
        <div ref={editorDivRef} className="absolute left-0 top-0 z-20 will-change-transform">
          <textarea
            ref={editorTaRef}
            autoFocus
            defaultValue={editor.value}
            spellCheck={false}
            placeholder={editor.mode === "new-sticky" ? "Write a note…" : "Type…"}
            className={
              stickyEditing
                ? "block resize-none overflow-hidden rounded-[4px] border-0 shadow-lg outline-none placeholder:text-black/35"
                : "block min-h-[1.4em] resize-none overflow-hidden rounded-sm bg-transparent outline-dashed outline-1 outline-offset-2 outline-sky-500/70 placeholder:opacity-40"
            }
            style={
              stickyEditing
                ? { background: editor.color, color: "#33322e", fontFamily: "'Roboto Variable', sans-serif" }
                : {
                    color: resolveColor(editor.color, isDarkTheme()),
                    fontFamily: "'Roboto Variable', sans-serif",
                  }
            }
            onFocus={(e) => {
              const len = e.target.value.length;
              e.target.setSelectionRange(len, len);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                editorCommittedRef.current = true;
                closeEditor();
              } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                commitEditor();
              }
              e.stopPropagation();
            }}
            onBlur={() => commitEditor()}
          />
          <div className="mt-1.5 w-fit whitespace-nowrap rounded-md border border-border bg-popover/95 px-2 py-0.5 text-[10px] font-medium text-muted-foreground shadow-sm">
            Ctrl+Enter to save · Esc to cancel
          </div>
        </div>
      )}
    </div>
  );
}