import type { Background, Camera, ElementInput, LiveStroke } from "./types";
import { elementPath, fontOf, liveStrokePath, wrapText } from "./geometry";

export const PAPER_LIGHT = "#faf9f6";
export const PAPER_DARK = "#191a1f";
export const INK_LIGHT = "#1e1e1e";
export const INK_DARK = "#ecebe8";

export function resolveColor(color: string, dark: boolean): string {
  if (color === "ink") return dark ? INK_DARK : INK_LIGHT;
  return color;
}

export function isDarkTheme(): boolean {
  return document.documentElement.classList.contains("dark");
}

const pathCache = new WeakMap<object, Path2D>();
const wrapCache = new WeakMap<object, { key: string; lines: string[] }>();

function wrapTextCached(
  el: object,
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const key = `${ctx.font}|${maxWidth}|${text}`;
  const hit = wrapCache.get(el);
  if (hit && hit.key === key) return hit.lines;
  const lines = wrapText(ctx, text, maxWidth);
  wrapCache.set(el, { key, lines });
  return lines;
}

function cachedPath(el: ElementInput): Path2D {
  let p = pathCache.get(el);
  if (!p) {
    p = elementPath(el);
    pathCache.set(el, p);
  }
  return p;
}

export function drawElement(
  ctx: CanvasRenderingContext2D,
  el: ElementInput,
  dark: boolean,
  cache = true
): void {
  const color = resolveColor(el.color, dark);
  ctx.globalAlpha = el.opacity;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (el.type === "text") {
    const fontSize = el.fontSize ?? 24;
    ctx.fillStyle = color;
    ctx.font = fontOf(fontSize);
    ctx.textBaseline = "top";
    const lines = (el.text ?? "").split("\n");
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], el.x!, el.y! + i * fontSize * 1.3);
    }
    ctx.globalAlpha = 1;
    return;
  }

  if (el.type === "sticky") {
    const w = el.w!;
    const h = el.h!;
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.18)";
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = el.color;
    ctx.beginPath();
    ctx.roundRect(el.x!, el.y!, w, h, 4);
    ctx.fill();
    ctx.restore();
    ctx.globalAlpha = el.opacity;
    ctx.fillStyle = "rgba(0,0,0,0.06)";
    ctx.fillRect(el.x!, el.y! + h - 5, w, 5);
    const fontSize = el.fontSize ?? 16;
    ctx.fillStyle = "#33322e";
    ctx.font = fontOf(fontSize);
    ctx.textBaseline = "top";
    const pad = 14;
    const lines = wrapTextCached(el, ctx, el.text ?? "", w - pad * 2);
    const maxLines = Math.floor((h - pad * 2) / (fontSize * 1.35));
    for (let i = 0; i < Math.min(lines.length, maxLines); i++) {
      let line = lines[i];
      if (i === maxLines - 1 && lines.length > maxLines) line += "…";
      ctx.fillText(line, el.x! + pad, el.y! + pad + i * fontSize * 1.35, w - pad * 2);
    }
    ctx.globalAlpha = 1;
    return;
  }

  ctx.strokeStyle = color;
  ctx.lineWidth = el.strokeWidth;
  ctx.stroke(cache ? cachedPath(el) : elementPath(el));
  ctx.globalAlpha = 1;
}

export function drawLiveStroke(
  ctx: CanvasRenderingContext2D,
  stroke: LiveStroke,
  dark: boolean
): void {
  if (stroke.points.length < 2) return;
  ctx.globalAlpha = stroke.opacity;
  ctx.strokeStyle = resolveColor(stroke.color, dark);
  ctx.lineWidth = stroke.strokeWidth;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke(liveStrokePath(stroke));
  ctx.globalAlpha = 1;
}

let dotTile: { key: string; pattern: CanvasPattern } | null = null;

// One cached tile + a single pattern fill replaces ~2000 arc/fill calls per frame.
function dotPattern(
  ctx: CanvasRenderingContext2D,
  screenSpacing: number,
  r: number,
  dark: boolean,
  dpr: number
): CanvasPattern | null {
  const key = `${dark}|${dpr}|${screenSpacing.toFixed(2)}`;
  if (dotTile && dotTile.key === key) return dotTile.pattern;
  const size = Math.max(2, Math.round(screenSpacing * dpr));
  const tile = document.createElement("canvas");
  tile.width = size;
  tile.height = size;
  const tctx = tile.getContext("2d");
  if (!tctx) return null;
  tctx.fillStyle = dark ? "rgba(255,255,255,0.13)" : "rgba(30,30,30,0.16)";
  tctx.beginPath();
  tctx.arc(size / 2, size / 2, Math.max(0.8, r * dpr), 0, Math.PI * 2);
  tctx.fill();
  const pattern = ctx.createPattern(tile, "repeat");
  if (!pattern) return null;
  pattern.setTransform(new DOMMatrix([1 / dpr, 0, 0, 1 / dpr, 0, 0]));
  dotTile = { key, pattern };
  return pattern;
}

export function drawBackground(
  ctx: CanvasRenderingContext2D,
  cam: Camera,
  width: number,
  height: number,
  background: Background,
  dark: boolean,
  dpr = 1
): void {
  ctx.fillStyle = dark ? PAPER_DARK : PAPER_LIGHT;
  ctx.fillRect(0, 0, width, height);
  if (background === "plain") return;

  const spacing = background === "lines" ? 32 : 24;
  const screenSpacing = spacing * cam.zoom;
  if (screenSpacing < 9) return;

  const offsetX = ((cam.x % screenSpacing) + screenSpacing) % screenSpacing;
  const offsetY = ((cam.y % screenSpacing) + screenSpacing) % screenSpacing;

  if (background === "dots") {
    const r = Math.max(0.8, Math.min(1.6, cam.zoom * 1.1));
    const pattern = dotPattern(ctx, screenSpacing, r, dark, dpr);
    if (!pattern) return;
    const tx = offsetX - screenSpacing / 2;
    const ty = offsetY - screenSpacing / 2;
    ctx.save();
    ctx.translate(tx, ty);
    ctx.fillStyle = pattern;
    ctx.fillRect(-tx, -ty, width, height);
    ctx.restore();
    return;
  }

  ctx.strokeStyle = dark ? "rgba(255,255,255,0.07)" : "rgba(30,30,30,0.08)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (background === "grid") {
    for (let x = offsetX; x < width; x += screenSpacing) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
  }
  for (let y = offsetY; y < height; y += screenSpacing) {
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
  }
  ctx.stroke();
}

export function drawRemoteCursor(
  ctx: CanvasRenderingContext2D,
  sx: number,
  sy: number,
  color: string,
  name: string,
  viewW = Infinity,
  viewH = Infinity
): void {
  ctx.save();
  ctx.translate(sx, sy);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, 15);
  ctx.lineTo(4.2, 11.2);
  ctx.lineTo(7.2, 17.5);
  ctx.lineTo(9.6, 16.3);
  ctx.lineTo(6.6, 10.2);
  ctx.lineTo(11.5, 10.2);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1.4;
  ctx.fill();
  ctx.stroke();

  const label = name.length > 18 ? `${name.slice(0, 17)}…` : name;
  ctx.font = "600 11px 'Roboto Variable', ui-sans-serif, sans-serif";
  const tw = ctx.measureText(label).width;
  const pillW = tw + 14;
  const px = sx + 12 + pillW > viewW - 4 ? -pillW - 10 : 12;
  const py = sy + 18 + 20 > viewH - 4 ? -30 : 18;
  ctx.beginPath();
  ctx.roundRect(px, py, pillW, 20, 10);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.textBaseline = "middle";
  ctx.fillText(label, px + 7, py + 10.5);
  ctx.restore();
}

export interface TrailPoint {
  x: number;
  y: number;
  t: number;
}

const LASER_LIFE_MS = 650;

export function pruneTrail(trail: TrailPoint[], now: number): TrailPoint[] {
  while (trail.length > 0 && now - trail[0].t > LASER_LIFE_MS) trail.shift();
  return trail;
}

// One baked glow bitmap, scaled per point. Allocating a radial gradient per point
// per frame produced thousands of short-lived objects/sec and GC stutter on WebKit.
let laserSprite: HTMLCanvasElement | null = null;
const SPRITE_HALF = 32;

function getLaserSprite(): HTMLCanvasElement | null {
  if (laserSprite) return laserSprite;
  const c = document.createElement("canvas");
  c.width = SPRITE_HALF * 2;
  c.height = SPRITE_HALF * 2;
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  const glow = ctx.createRadialGradient(SPRITE_HALF, SPRITE_HALF, 0, SPRITE_HALF, SPRITE_HALF, SPRITE_HALF);
  glow.addColorStop(0, "rgba(224,49,49,0.5)");
  glow.addColorStop(1, "rgba(224,49,49,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, SPRITE_HALF * 2, SPRITE_HALF * 2);
  ctx.fillStyle = "rgba(255,80,80,1)";
  ctx.beginPath();
  ctx.arc(SPRITE_HALF, SPRITE_HALF, SPRITE_HALF * (0.55 / 3), 0, Math.PI * 2);
  ctx.fill();
  laserSprite = c;
  return c;
}

export function drawLaserTrail(
  ctx: CanvasRenderingContext2D,
  trail: TrailPoint[],
  now: number,
  toScreen: (x: number, y: number) => { x: number; y: number }
): void {
  const sprite = getLaserSprite();
  for (const p of trail) {
    const age = (now - p.t) / LASER_LIFE_MS;
    if (age >= 1) continue;
    const alpha = 1 - age;
    const { x, y } = toScreen(p.x, p.y);
    const r = (5 + (1 - age) * 3) * 3;
    if (sprite) {
      ctx.globalAlpha = alpha;
      ctx.drawImage(sprite, x - r, y - r, r * 2, r * 2);
      ctx.globalAlpha = 1;
    } else {
      ctx.fillStyle = `rgba(255,80,80,${alpha})`;
      ctx.beginPath();
      ctx.arc(x, y, r * 0.18, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}