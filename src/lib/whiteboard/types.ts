export type ElementType =
  | "stroke" | "line" | "arrow" | "rect" | "ellipse" | "text" | "sticky";

export type Tool =
  | "select" | "pen" | "highlighter" | "eraser"
  | "line" | "arrow" | "rect" | "ellipse"
  | "text" | "sticky" | "laser" | "hand";

export type Background = "plain" | "dots" | "grid" | "lines";

export interface ElementInput {
  clientId: string;
  type: ElementType;
  color: string;
  strokeWidth: number;
  opacity: number;
  points?: number[];
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  x2?: number;
  y2?: number;
  text?: string;
  fontSize?: number;
}

export interface BoardElement extends ElementInput {
  _id: string;
  createdBy: string;
  createdAt: number;
}

export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface LiveStroke {
  points: number[];
  color: string;
  strokeWidth: number;
  opacity: number;
}

export interface PresenceUser {
  userId: string;
  name: string;
  imageUrl?: string;
  color: string;
  role: "teacher" | "student";
  tool: string;
  cursor: Point | null;
  camera: Camera | null;
  liveStroke: LiveStroke | null;
  laser: Point | null;
  lastSeen: number;
}

export interface BoardUser {
  _id: string;
  name: string;
  imageUrl?: string;
  color: string;
  role: "teacher" | "student";
}

export interface PresencePayload {
  tool?: string;
  cursor?: Point | null;
  camera?: Camera | null;
  liveStroke?: LiveStroke | null;
  laser?: Point | null;
}

export type HistoryOp =
  | { kind: "add"; clientIds: string[]; snapshot: ElementInput[] }
  | { kind: "delete"; clientIds: string[]; snapshot: ElementInput[] }
  | { kind: "move"; clientIds: string[]; dx: number; dy: number }
  | { kind: "text"; clientId: string; before: string; after: string; snapshot: ElementInput };

export interface CanvasApi {
  zoomBy: (factor: number) => void;
  resetZoom: () => void;
  fitContent: () => void;
  exportPNG: (title: string) => Promise<boolean>;
}

// "ink" resolves to near-black on light paper, near-white on dark paper.
export const PEN_COLORS = [
  "ink", "#e03131", "#f08c00", "#f59f00",
  "#2f9e44", "#1971c2", "#6741d9", "#c2255c",
] as const;

export const STICKY_COLORS = [
  "#fff9b1", "#d3f9d8", "#d0ebff", "#ffe3e3", "#e5dbff",
] as const;

export const FONT_SIZES = [
  { label: "S", value: 16 },
  { label: "M", value: 24 },
  { label: "L", value: 36 },
] as const;

export const STICKY_SIZE = 180;
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;

export function newClientId(): string {
  return `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function toElementInput(el: BoardElement): ElementInput {
  return {
    clientId: el.clientId,
    type: el.type,
    color: el.color,
    strokeWidth: el.strokeWidth,
    opacity: el.opacity,
    ...(el.points !== undefined ? { points: el.points } : {}),
    ...(el.x !== undefined ? { x: el.x } : {}),
    ...(el.y !== undefined ? { y: el.y } : {}),
    ...(el.w !== undefined ? { w: el.w } : {}),
    ...(el.h !== undefined ? { h: el.h } : {}),
    ...(el.x2 !== undefined ? { x2: el.x2 } : {}),
    ...(el.y2 !== undefined ? { y2: el.y2 } : {}),
    ...(el.text !== undefined ? { text: el.text } : {}),
    ...(el.fontSize !== undefined ? { fontSize: el.fontSize } : {}),
  };
}