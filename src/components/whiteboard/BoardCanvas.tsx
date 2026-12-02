import { useEffect, useRef, useState } from "react";
import type {
  Background, BoardElement, BoardUser, CanvasApi, ElementInput,
  LiveStroke, Point, PresencePayload, PresenceUser, Tool,
} from "@/lib/whiteboard/types";
import {
  MAX_ZOOM, MIN_ZOOM, STICKY_SIZE, newClientId,
} from "@/lib/whiteboard/types";
import {
  SpatialIndex, anchorOf, capPoints, hitTest,
  quantizeElement, round2, round2Points, simplifyPoints,
} from "@/lib/whiteboard/geometry";
import { pruneTrail } from "@/lib/whiteboard/render";
import type { TrailPoint } from "@/lib/whiteboard/render";
import {
  editorPlacement, exportBoardPng, paintContent, paintOverlay, type Scene,
} from "@/lib/whiteboard/scene";
import TextEditorOverlay from "./TextEditorOverlay";
import { useBoardCamera } from "@/hooks/useBoardCamera";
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
  const contentCanvasRef = useRef<HTMLCanvasElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const editorDivRef = useRef<HTMLDivElement>(null);
  const editorTaRef = useRef<HTMLTextAreaElement>(null);

  const propsRef = useRef(props);
  propsRef.current = props;

  const camRef = useRef<Camera>({ x: 0, y: 0, zoom: 1 });
  const sizeRef = useRef({ w: 0, h: 0, dpr: 1, left: 0, top: 0 });
  // Content layer holds committed ink; overlay holds everything transient. Drawing a
  // stroke then only repaints the overlay instead of every visible element.
  const contentDirtyRef = useRef(true);
  const overlayDirtyRef = useRef(true);
  const scheduleFrameRef = useRef<() => void>(() => {});
  const elementsRef = useRef<BoardElement[]>(props.elements);
  const presencesRef = useRef<PresenceUser[]>(props.presences);
  const spatialRef = useRef(new SpatialIndex(256));
  const hiddenRef = useRef(new Set<string>());
  const overridesRef = useRef(
    new Map<string, { dx: number; dy: number; expectX: number; expectY: number; at: number }>()
  );
  const pendingRef = useRef<ElementInput | null>(null);
  const drawSourceRef = useRef<{ points: number[]; base: ElementInput } | null>(null);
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

  const markDirty = () => {
    contentDirtyRef.current = true;
    overlayDirtyRef.current = true;
    scheduleFrameRef.current();
  };

  const markOverlay = () => {
    overlayDirtyRef.current = true;
    scheduleFrameRef.current();
  };

  const toWorld = (clientX: number, clientY: number): Point => {
    const { left, top } = sizeRef.current;
    const cam = camRef.current;
    return {
      x: (clientX - left - cam.x) / cam.zoom,
      y: (clientY - top - cam.y) / cam.zoom,
    };
  };

  // The cached rect goes stale whenever the page moves under the board (scroll,
  // sidebar collapse, mobile URL bar). Re-read it at the start of every gesture.
  const refreshOrigin = () => {
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    sizeRef.current.left = rect.left;
    sizeRef.current.top = rect.top;
  };

  const pushLaserPoint = (world: Point) => {
    const trail = localTrailRef.current;
    trail.push({ x: world.x, y: world.y, t: performance.now() });
    if (trail.length > 60) trail.shift();
  };

  // ── presence throttling ──────────────────────────────────────
  // The wire stroke is built here, at send time (~8-11 Hz), not per pointer event:
  // re-running RDP over the whole stroke on every move made drawing O(n^2).
  const buildLiveStroke = (): LiveStroke | null => {
    const src = drawSourceRef.current;
    if (!src) return null;
    let wire = simplifyPoints(src.points, 2 / camRef.current.zoom);
    if (wire.length > 2000) wire = simplifyPoints(src.points, 6 / camRef.current.zoom);
    return {
      points: round2Points(capPoints(wire, 2000)),
      color: src.base.color,
      strokeWidth: src.base.strokeWidth,
      opacity: src.base.opacity,
    };
  };

  const sendPresence = (extra?: PresencePayload) => {
    const payload: PresencePayload = { ...presencePendingRef.current, ...extra };
    presencePendingRef.current = {};
    if (!("liveStroke" in payload)) {
      const live = buildLiveStroke();
      if (live) payload.liveStroke = live;
    }
    if (Object.keys(payload).length > 0) propsRef.current.onPresence(payload);
  };

  const flushPresence = (extra?: PresencePayload) => {
    if (presenceTimerRef.current) {
      clearTimeout(presenceTimerRef.current);
      presenceTimerRef.current = null;
    }
    sendPresence(extra);
  };

  const schedulePresence = (partial: PresencePayload) => {
    presencePendingRef.current = { ...presencePendingRef.current, ...partial };
    const pending = presencePendingRef.current;
    // Only the teacher's cursor/camera need to feel live for everyone.
    // Students: fast while drawing/lasing, 1 Hz for idle cursor moves.
    const active = drawSourceRef.current != null || pending.laser != null;
    const delay = propsRef.current.me.role === "teacher" ? 90 : active ? 120 : 1000;
    if (presenceTimerRef.current && delay >= presenceDelayRef.current) return;
    if (presenceTimerRef.current) clearTimeout(presenceTimerRef.current);
    presenceDelayRef.current = delay;
    presenceTimerRef.current = setTimeout(() => {
      presenceTimerRef.current = null;
      sendPresence();
    }, delay);
  };

  // Student cameras are never consumed (follow tracks the teacher), so don't pay for them.
  const scheduleCamera = () => {
    if (propsRef.current.me.role === "teacher") {
      schedulePresence({ camera: { ...camRef.current } });
    }
  };

  // ── camera helpers ───────────────────────────────────────────
  const { applyZoom, zoomBy, resetZoom, fitContent } = useBoardCamera({
    camRef, sizeRef, elementsRef, hiddenRef, markDirty, scheduleCamera,
  });

  const exportPNG = (title: string): Promise<boolean> =>
    exportBoardPng(
      elementsRef.current.filter((e) => !hiddenRef.current.has(e._id)),
      title
    );

  // ── element helpers ──────────────────────────────────────────
  const commitElements = (els: ElementInput[]) => {
    propsRef.current.onCommit(els.map(quantizeElement));
  };

  const finishDraw = (points: number[], base: ElementInput) => {
    pendingRef.current = null;
    drawSourceRef.current = null;
    let pts = round2Points(capPoints(simplifyPoints(points, 0.75 / camRef.current.zoom), 1024));
    if (pts.length === 2) pts = [pts[0], pts[1], round2(pts[0] + 0.01), round2(pts[1] + 0.01)];
    commitElements([{ ...base, points: pts }]);
    // Commit before clearing the live preview: clearing first made the stroke vanish
    // for remote viewers until the durable element arrived.
    flushPresence({ liveStroke: null });
    markDirty();
  };

  const canModify = (el: BoardElement) =>
    propsRef.current.canDraw &&
    (el.createdBy === propsRef.current.me._id || propsRef.current.me.role === "teacher");

  const topElementAt = (p: Point, types?: string[]): BoardElement | null => {
    const tol = 6 / camRef.current.zoom;
    for (const el of spatialRef.current.query(p.x, p.y, tol)) {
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
        commitElements([input]);
        store.setTool("select");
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
        commitElements([input]);
        // Returning to select stops "click away to finish" from spawning another sticky.
        store.setTool("select");
      }
    } else if (ed.mode === "edit" && ed.id) {
      const el = elementsRef.current.find((e) => e._id === ed.id);
      if (el && value !== ed.before) {
        if (el.type === "text" && !value.trim()) {
          hiddenRef.current.add(el._id);
          p.onDelete([el._id]);
        } else {
          p.onEditText(el._id, value);
        }
      }
    }
    closeEditor();
  };

  // ── pointer handlers ─────────────────────────────────────────
  const eraseAt = (p: Point, erased: Set<string>) => {
    const tol = 8 / camRef.current.zoom;
    for (const el of spatialRef.current.query(p.x, p.y, tol)) {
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
    refreshOrigin();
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
        drawSourceRef.current = null;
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
        drawSourceRef.current = { points: gestureRef.current.points, base };
        markOverlay();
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
        pushLaserPoint(world);
        schedulePresence({ laser: world });
        markDirty();
        break;
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = sizeRef.current;
    lastScreenRef.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    const world = toWorld(e.clientX, e.clientY);
    const g = gestureRef.current;
    schedulePresence({ cursor: world });
    const hoverTool = useWhiteboardStore.getState().tool;
    if (hoverTool === "eraser") markOverlay();
    // The laser is a pointer, not a stroke: it tracks hover, not just drag.
    if (hoverTool === "laser" && !g) {
      pushLaserPoint(world);
      schedulePresence({ laser: world });
      markOverlay();
    }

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
          drawSourceRef.current = { points: pts, base: g.base };
          schedulePresence({});
          markOverlay();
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
        markOverlay();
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
        pushLaserPoint(world);
        schedulePresence({ laser: world });
        markOverlay();
        break;
    }
  };

  /**
   * OS palm rejection / system gestures fire pointercancel constantly on tablets.
   * Cancel must DISCARD the gesture: routing it to pointer-up committed half-drawn
   * strokes and fired eraser batch deletes the user never finished.
   */
  const onPointerCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    pointersRef.current.delete(e.pointerId);
    const g = gestureRef.current;
    gestureRef.current = null;
    setPanning(false);
    pendingRef.current = null;
    drawSourceRef.current = null;
    if (g?.mode === "erase") {
      // Nothing was deleted yet, so reveal everything the drag had hidden.
      for (const id of g.erased) hiddenRef.current.delete(id);
    }
    if (g?.mode === "move") overridesRef.current.delete(g.id);
    flushPresence({ liveStroke: null, laser: null });
    markDirty();
  };

  const onPointerLeave = () => {
    if (gestureRef.current) return;
    lastScreenRef.current = null;
    localTrailRef.current.length = 0;
    flushPresence({ cursor: null, laser: null });
    markOverlay();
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
          commitElements([el]);
        }
        markDirty();
        break;
      }
      case "move": {
        const ov = overridesRef.current.get(g.id);
        if (g.moved && ov) {
          ov.at = performance.now();
          p.onMove([g.id], ov.dx, ov.dy);
        } else {
          overridesRef.current.delete(g.id);
        }
        markDirty();
        break;
      }
      case "erase": {
        const ids = [...g.erased];
        if (ids.length > 0) p.onDelete(ids);
        break;
      }
      case "laser":
        // Still hovering with the laser tool, so keep the dot broadcast.
        flushPresence({ laser: world });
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
    const byId = new Map(props.elements.map((e) => [e._id, e]));
    for (const id of hiddenRef.current) if (!byId.has(id)) hiddenRef.current.delete(id);
    const now = performance.now();
    for (const [id, ov] of overridesRef.current) {
      const el = byId.get(id);
      if (!el) { overridesRef.current.delete(id); continue; }
      const a = anchorOf(el);
      if (
        (Math.abs(a.x - ov.expectX) < 0.5 && Math.abs(a.y - ov.expectY) < 0.5) ||
        now - ov.at > 1200
      ) {
        overridesRef.current.delete(id);
      }
    }
    spatialRef.current.rebuild(props.elements, hiddenRef.current);
    const sel = useWhiteboardStore.getState().selectedId;
    if (sel && !byId.has(sel)) useWhiteboardStore.getState().setSelectedId(null);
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
    markOverlay();
  }, [props.presences]);

  useEffect(() => {
    if (!props.canDraw && DRAW_TOOLS.includes(useWhiteboardStore.getState().tool)) {
      useWhiteboardStore.getState().setTool("hand");
    }
  }, [props.canDraw]);

  useEffect(() => {
    if (tool !== "laser") {
      localTrailRef.current.length = 0;
      flushPresence({ laser: null });
    }
    markOverlay();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool]);

  // resize
  useEffect(() => {
    const container = containerRef.current!;
    const resize = () => {
      const rect = container.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      sizeRef.current = { w: rect.width, h: rect.height, dpr, left: rect.left, top: rect.top };
      for (const c of [contentCanvasRef.current, canvasRef.current]) {
        if (!c) continue;
        c.width = Math.max(1, Math.round(rect.width * dpr));
        c.height = Math.max(1, Math.round(rect.height * dpr));
        c.style.width = `${rect.width}px`;
        c.style.height = `${rect.height}px`;
      }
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
    // Cached rect must stay correct if the page scrolls under the board.
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);
    window.addEventListener("scroll", refreshOrigin, true);
    return () => {
      ro.disconnect();
      window.removeEventListener("scroll", refreshOrigin, true);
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
      const rect = sizeRef.current;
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
      raf = 0;
      const dt = lastFrameRef.current ? Math.min(100, now - lastFrameRef.current) : 16.7;
      lastFrameRef.current = now;
      const store = useWhiteboardStore.getState();
      let animating = false;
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
          contentDirtyRef.current = true;
          overlayDirtyRef.current = true;
          animating =
            Math.abs(t.x - cam.x) > 0.1 ||
            Math.abs(t.y - cam.y) > 0.1 ||
            Math.abs(t.zoom - cam.zoom) > 0.001;
        }
      }

      pruneTrail(localTrailRef.current, now);
      let trailsActive = localTrailRef.current.length > 0;
      for (const trail of remoteTrailsRef.current.values()) {
        pruneTrail(trail, now);
        if (trail.length > 0) trailsActive = true;
      }
      // Laser trails only touch the overlay, so they no longer force a full ink repaint.
      if (trailsActive) {
        overlayDirtyRef.current = true;
        animating = true;
      }

      if (contentDirtyRef.current) {
        contentDirtyRef.current = false;
        drawContent();
      }
      if (overlayDirtyRef.current) {
        overlayDirtyRef.current = false;
        drawOverlay(now);
      }

      if (animating || contentDirtyRef.current || overlayDirtyRef.current) {
        raf = requestAnimationFrame(frame);
      } else {
        // Idle: stop the loop entirely. markDirty/markOverlay restart it on demand.
        lastFrameRef.current = 0;
      }
    };

    const requestFrame = () => {
      if (!raf) raf = requestAnimationFrame(frame);
    };
    scheduleFrameRef.current = requestFrame;

    const isStickyEdit = (ed: EditorState) =>
      elementsRef.current.find((e) => e._id === ed.id)?.type === "sticky";

    const scene = (): Scene => {
      const store = useWhiteboardStore.getState();
      return {
        size: sizeRef.current,
        cam: camRef.current,
        background: propsRef.current.background,
        spatial: spatialRef.current,
        elements: elementsRef.current,
        hidden: hiddenRef.current,
        overrides: overridesRef.current,
        presences: presencesRef.current,
        pending: pendingRef.current,
        selectedId: store.selectedId,
        tool: store.tool,
        canDraw: propsRef.current.canDraw,
        lastScreen: lastScreenRef.current,
        localTrail: localTrailRef.current,
        remoteTrails: remoteTrailsRef.current,
      };
    };

    const drawContent = () => {
      const ctx = contentCanvasRef.current?.getContext("2d");
      if (ctx) paintContent(ctx, scene());
    };

    const drawOverlay = (now: number) => {
      const ctx = canvasRef.current?.getContext("2d");
      if (!ctx) return;
      const s = scene();
      paintOverlay(ctx, s, now);

      // position text editor overlay
      const ed = editorRef.current;
      if (ed && editorDivRef.current && editorTaRef.current) {
        const cam = camRef.current;
        const div = editorDivRef.current;
        const pos = editorPlacement(
          ed, cam, sizeRef.current,
          { w: div.offsetWidth, h: div.offsetHeight }
        );
        div.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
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

    requestFrame();
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(heartbeat);
      if (presenceTimerRef.current) clearTimeout(presenceTimerRef.current);
      scheduleFrameRef.current = () => {};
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
      <canvas ref={contentCanvasRef} className="pointer-events-none absolute left-0 top-0 block" />
      <canvas
        ref={canvasRef}
        className="absolute left-0 top-0 block touch-none"
        style={{ cursor }}
        onPointerDown={onPointerDown}
        onPointerEnter={refreshOrigin}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onPointerLeave={onPointerLeave}
        onDoubleClick={onDoubleClick}
        onContextMenu={(e) => e.preventDefault()}
      />
      {editor && (
        <TextEditorOverlay
          value={editor.value}
          color={editor.color}
          sticky={!!stickyEditing}
          boxRef={editorDivRef}
          textRef={editorTaRef}
          onCommit={commitEditor}
          onCancel={() => {
            editorCommittedRef.current = true;
            closeEditor();
          }}
        />
      )}
    </div>
  );
}