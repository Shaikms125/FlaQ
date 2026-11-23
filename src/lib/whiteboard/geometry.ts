import type { BoardElement, ElementInput, LiveStroke } from "./types";
import { STICKY_SIZE } from "./types";

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function distToSegment(
  px: number, py: number,
  x1: number, y1: number, x2: number, y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  return Math.hypot(px - cx, py - cy);
}

export function textLines(el: { text?: string }): string[] {
  return (el.text ?? "").split("\n");
}

export function measureTextElement(el: ElementInput): { w: number; h: number } {
  const fontSize = el.fontSize ?? 24;
  const lines = textLines(el);
  let maxChars = 1;
  for (const line of lines) maxChars = Math.max(maxChars, line.length);
  return {
    w: Math.max(20, maxChars * fontSize * 0.58),
    h: Math.max(fontSize * 1.3, lines.length * fontSize * 1.3),
  };
}

const boundsCache = new WeakMap<object, Bounds>();

export function elementBounds(el: ElementInput): Bounds {
  const cached = boundsCache.get(el);
  if (cached) return cached;
  let b: Bounds;
  if (el.type === "stroke" && el.points && el.points.length >= 2) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const p = el.points;
    for (let i = 0; i < p.length; i += 2) {
      if (p[i] < minX) minX = p[i];
      if (p[i] > maxX) maxX = p[i];
      if (p[i + 1] < minY) minY = p[i + 1];
      if (p[i + 1] > maxY) maxY = p[i + 1];
    }
    const pad = el.strokeWidth / 2;
    b = { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
  } else if (el.type === "line" || el.type === "arrow") {
    const pad = el.strokeWidth / 2 + 4;
    b = {
      minX: Math.min(el.x!, el.x2!) - pad,
      minY: Math.min(el.y!, el.y2!) - pad,
      maxX: Math.max(el.x!, el.x2!) + pad,
      maxY: Math.max(el.y!, el.y2!) + pad,
    };
  } else if (el.type === "text") {
    const { w, h } = measureTextElement(el);
    b = { minX: el.x!, minY: el.y!, maxX: el.x! + w, maxY: el.y! + h };
  } else {
    const w = el.w ?? STICKY_SIZE;
    const h = el.h ?? STICKY_SIZE;
    b = { minX: el.x!, minY: el.y!, maxX: el.x! + w, maxY: el.y! + h };
  }
  boundsCache.set(el, b);
  return b;
}

export function boundsOverlap(a: Bounds, b: Bounds): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

export function unionBounds(list: Bounds[]): Bounds | null {
  if (list.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const b of list) {
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return { minX, minY, maxX, maxY };
}

export function hitTest(el: ElementInput, x: number, y: number, tol: number): boolean {
  const b = elementBounds(el);
  if (x < b.minX - tol || x > b.maxX + tol || y < b.minY - tol || y > b.maxY + tol) {
    return false;
  }
  const reach = tol + el.strokeWidth / 2;
  if (el.type === "stroke" && el.points) {
    const p = el.points;
    if (p.length === 2) return Math.hypot(x - p[0], y - p[1]) <= reach;
    for (let i = 0; i + 3 < p.length; i += 2) {
      if (distToSegment(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]) <= reach) return true;
    }
    return false;
  }
  if (el.type === "line" || el.type === "arrow") {
    return distToSegment(x, y, el.x!, el.y!, el.x2!, el.y2!) <= reach;
  }
  if (el.type === "ellipse") {
    const cx = el.x! + el.w! / 2;
    const cy = el.y! + el.h! / 2;
    const rx = el.w! / 2;
    const ry = el.h! / 2;
    const n = Math.hypot((x - cx) / rx, (y - cy) / ry);
    return n <= 1 + reach / Math.min(rx, ry);
  }
  // rect / text / sticky: full interior is grabbable
  return true;
}

/** Ramer-Douglas-Peucker on a flat [x0,y0,x1,y1,…] array; keeps first & last. */
export function simplifyPoints(points: number[], tolerance: number): number[] {
  const n = points.length / 2;
  if (n <= 2 || tolerance <= 0) return points;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const tolSq = tolerance * tolerance;
  const stack: Array<[number, number]> = [[0, n - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop()!;
    if (last <= first + 1) continue;
    const x1 = points[first * 2];
    const y1 = points[first * 2 + 1];
    const dx = points[last * 2] - x1;
    const dy = points[last * 2 + 1] - y1;
    const lenSq = dx * dx + dy * dy;
    let maxSq = -1;
    let index = -1;
    for (let i = first + 1; i < last; i++) {
      const px = points[i * 2];
      const py = points[i * 2 + 1];
      let dSq: number;
      if (lenSq === 0) {
        dSq = (px - x1) * (px - x1) + (py - y1) * (py - y1);
      } else {
        let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
        t = Math.max(0, Math.min(1, t));
        const cx = x1 + t * dx;
        const cy = y1 + t * dy;
        dSq = (px - cx) * (px - cx) + (py - cy) * (py - cy);
      }
      if (dSq > maxSq) {
        maxSq = dSq;
        index = i;
      }
    }
    if (maxSq > tolSq) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    if (keep[i]) out.push(points[i * 2], points[i * 2 + 1]);
  }
  return out;
}

/** Uniform resample down to maxNumbers, preserving endpoints. */
export function capPoints(points: number[], maxNumbers: number): number[] {
  if (points.length <= maxNumbers) return points;
  const n = points.length / 2;
  const target = Math.floor(maxNumbers / 2);
  const out: number[] = [];
  for (let i = 0; i < target - 1; i++) {
    const idx = Math.round((i * (n - 1)) / (target - 1));
    out.push(points[idx * 2], points[idx * 2 + 1]);
  }
  out.push(points[(n - 1) * 2], points[(n - 1) * 2 + 1]);
  return out;
}

/** 0.01 world-unit grid: cuts JSON size ~60-70% vs raw doubles, invisible at any zoom. */
export const round2 = (n: number): number => Math.round(n * 100) / 100;

export const round2Points = (points: number[]): number[] => points.map(round2);

export function quantizeElement(el: ElementInput): ElementInput {
  return {
    ...el,
    ...(el.points ? { points: round2Points(el.points) } : {}),
    ...(el.x !== undefined ? { x: round2(el.x) } : {}),
    ...(el.y !== undefined ? { y: round2(el.y) } : {}),
    ...(el.w !== undefined ? { w: round2(el.w) } : {}),
    ...(el.h !== undefined ? { h: round2(el.h) } : {}),
    ...(el.x2 !== undefined ? { x2: round2(el.x2) } : {}),
    ...(el.y2 !== undefined ? { y2: round2(el.y2) } : {}),
  };
}

export function strokePath(points: number[]): Path2D {
  const path = new Path2D();
  if (points.length < 4) {
    path.arc(points[0], points[1], 0.1, 0, Math.PI * 2);
    return path;
  }
  path.moveTo(points[0], points[1]);
  if (points.length === 4) {
    path.lineTo(points[2], points[3]);
    return path;
  }
  for (let i = 2; i + 3 < points.length; i += 2) {
    const midX = (points[i] + points[i + 2]) / 2;
    const midY = (points[i + 1] + points[i + 3]) / 2;
    path.quadraticCurveTo(points[i], points[i + 1], midX, midY);
  }
  path.lineTo(points[points.length - 2], points[points.length - 1]);
  return path;
}

export function liveStrokePath(stroke: LiveStroke): Path2D {
  return strokePath(stroke.points);
}

export function elementPath(el: ElementInput): Path2D {
  switch (el.type) {
    case "stroke":
      return strokePath(el.points ?? []);
    case "line":
    case "arrow": {
      const path = new Path2D();
      path.moveTo(el.x!, el.y!);
      path.lineTo(el.x2!, el.y2!);
      if (el.type === "arrow") {
        const angle = Math.atan2(el.y2! - el.y!, el.x2! - el.x!);
        const headLen = Math.max(10, el.strokeWidth * 3.2);
        const spread = Math.PI / 7;
        path.moveTo(el.x2!, el.y2!);
        path.lineTo(
          el.x2! - headLen * Math.cos(angle - spread),
          el.y2! - headLen * Math.sin(angle - spread)
        );
        path.moveTo(el.x2!, el.y2!);
        path.lineTo(
          el.x2! - headLen * Math.cos(angle + spread),
          el.y2! - headLen * Math.sin(angle + spread)
        );
      }
      return path;
    }
    case "rect": {
      const path = new Path2D();
      const r = Math.min(8, el.w! / 4, el.h! / 4);
      path.roundRect(el.x!, el.y!, el.w!, el.h!, r);
      return path;
    }
    case "ellipse": {
      const path = new Path2D();
      path.ellipse(
        el.x! + el.w! / 2, el.y! + el.h! / 2,
        Math.max(0.1, el.w! / 2), Math.max(0.1, el.h! / 2),
        0, 0, Math.PI * 2
      );
      return path;
    }
    default:
      return new Path2D();
  }
}

export function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const out: string[] = [];
  for (const rawLine of text.split("\n")) {
    if (rawLine === "") {
      out.push("");
      continue;
    }
    const words = rawLine.split(" ");
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (ctx.measureText(candidate).width > maxWidth && line) {
        out.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    out.push(line);
  }
  return out;
}

export function anchorOf(el: ElementInput): { x: number; y: number } {
  if (el.type === "stroke" && el.points && el.points.length >= 2) {
    return { x: el.points[0], y: el.points[1] };
  }
  return { x: el.x ?? 0, y: el.y ?? 0 };
}

export function shiftElement(el: BoardElement, dx: number, dy: number): BoardElement {
  const copy: BoardElement = { ...el };
  if (el.points) copy.points = el.points.map((n, i) => n + (i % 2 === 0 ? dx : dy));
  if (el.x !== undefined) copy.x = el.x + dx;
  if (el.y !== undefined) copy.y = el.y + dy;
  if (el.x2 !== undefined) copy.x2 = el.x2 + dx;
  if (el.y2 !== undefined) copy.y2 = el.y2 + dy;
  return copy;
}