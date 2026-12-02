import type {
  Background, BoardElement, Camera, ElementInput, Point, PresenceUser, Tool,
} from "./types";
import { STICKY_SIZE } from "./types";
import type { Bounds, SpatialIndex } from "./geometry";
import { boundsOverlap, elementBounds, unionBounds } from "./geometry";
import type { TrailPoint } from "./render";
import {
  PAPER_LIGHT, drawBackground, drawElement, drawLaserTrail, drawLiveStroke,
  drawRemoteCursor, isDarkTheme,
} from "./render";

export interface MoveOverride { dx: number; dy: number }

export interface Scene {
  size: { w: number; h: number; dpr: number };
  cam: Camera;
  background: Background;
  spatial: SpatialIndex;
  elements: BoardElement[];
  hidden: Set<string>;
  overrides: Map<string, MoveOverride>;
  presences: PresenceUser[];
  pending: ElementInput | null;
  selectedId: string | null;
  tool: Tool;
  canDraw: boolean;
  lastScreen: Point | null;
  localTrail: TrailPoint[];
  remoteTrails: Map<string, TrailPoint[]>;
}

function viewportOf(cam: Camera, w: number, h: number): Bounds {
  return {
    minX: -cam.x / cam.zoom,
    minY: -cam.y / cam.zoom,
    maxX: (w - cam.x) / cam.zoom,
    maxY: (h - cam.y) / cam.zoom,
  };
}

/** Committed ink. Repainted only when the board or camera actually changes. */
export function paintContent(ctx: CanvasRenderingContext2D, scene: Scene): void {
  const { w, h, dpr } = scene.size;
  if (w === 0 || h === 0) return;
  const { cam } = scene;
  const dark = isDarkTheme();

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawBackground(ctx, cam, w, h, scene.background, dark, dpr);

  ctx.save();
  ctx.translate(cam.x, cam.y);
  ctx.scale(cam.zoom, cam.zoom);

  const view = viewportOf(cam, w, h);
  // A dragged element is painted at an offset the index does not know about,
  // so widen the query by the largest live drag delta.
  let pad = 0;
  for (const ov of scene.overrides.values()) {
    pad = Math.max(pad, Math.abs(ov.dx), Math.abs(ov.dy));
  }
  const candidates = scene.spatial.queryRect({
    minX: view.minX - pad, minY: view.minY - pad,
    maxX: view.maxX + pad, maxY: view.maxY + pad,
  });

  for (const el of candidates) {
    if (scene.hidden.has(el._id)) continue;
    const ov = scene.overrides.get(el._id);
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
  ctx.restore();
}

/** Transient layer: in-flight ink, selection, remote cursors, laser trails. */
export function paintOverlay(ctx: CanvasRenderingContext2D, scene: Scene, now: number): void {
  const { w, h, dpr } = scene.size;
  if (w === 0 || h === 0) return;
  const { cam } = scene;
  const dark = isDarkTheme();
  const toScreen = (x: number, y: number): Point => ({
    x: x * cam.zoom + cam.x,
    y: y * cam.zoom + cam.y,
  });

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  ctx.save();
  ctx.translate(cam.x, cam.y);
  ctx.scale(cam.zoom, cam.zoom);

  if (scene.pending) drawElement(ctx, scene.pending, dark, false);

  for (const pres of scene.presences) {
    if (pres.liveStroke) drawLiveStroke(ctx, pres.liveStroke, dark);
  }

  if (scene.selectedId) {
    const el = scene.elements.find((e) => e._id === scene.selectedId);
    if (el && !scene.hidden.has(el._id)) {
      const ov = scene.overrides.get(el._id);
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

  for (const pres of scene.presences) {
    if (!pres.cursor) continue;
    const s = toScreen(pres.cursor.x, pres.cursor.y);
    if (s.x > -60 && s.x < w + 60 && s.y > -60 && s.y < h + 60) {
      drawRemoteCursor(ctx, s.x, s.y, pres.color, pres.name, w, h);
    }
  }
  drawLaserTrail(ctx, scene.localTrail, now, toScreen);
  for (const trail of scene.remoteTrails.values()) {
    drawLaserTrail(ctx, trail, now, toScreen);
  }

  if (scene.tool === "eraser" && scene.lastScreen && scene.canDraw) {
    const { x, y } = scene.lastScreen;
    ctx.strokeStyle = dark ? "rgba(255,255,255,0.6)" : "rgba(30,30,30,0.55)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, 8, 0, Math.PI * 2);
    ctx.stroke();
  }
  if (scene.tool === "laser" && scene.lastScreen) {
    const { x, y } = scene.lastScreen;
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.strokeStyle = dark ? "rgba(0,0,0,0.45)" : "rgba(255,255,255,0.75)";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = "rgba(224,49,49,0.95)";
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** Flattens the visible board to a PNG download. Returns false if there is nothing to export. */
export async function exportBoardPng(els: BoardElement[], title: string): Promise<boolean> {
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
}

/** Screen-space placement of the floating text/sticky editor. */
export function editorPlacement(
  ed: { mode: string; x: number; y: number },
  cam: Camera,
  size: { w: number; h: number },
  box: { w: number; h: number }
): Point {
  const anchorX = ed.mode === "new-sticky" ? ed.x - STICKY_SIZE / 2 : ed.x;
  const anchorY = ed.mode === "new-sticky" ? ed.y - STICKY_SIZE / 2 : ed.y;
  const s = { x: anchorX * cam.zoom + cam.x, y: anchorY * cam.zoom + cam.y };
  if (ed.mode === "edit") return s;
  return {
    x: Math.min(Math.max(s.x, 8), Math.max(8, size.w - box.w - 8)),
    y: Math.min(Math.max(s.y, 8), Math.max(8, size.h - box.h - 8)),
  };
}