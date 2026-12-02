import { LIMITS } from "./rules";

/**
 * Awareness is the untrusted half of the protocol: cursors, live ink and laser
 * points never touch the database, so nothing else validates them. Identity is
 * overwritten from the verified ticket, and each socket may only speak for the
 * awareness clients it opened.
 */

export interface VerifiedUser {
  userId: string;
  role: "teacher" | "student";
  name: string;
  imageUrl: string | null;
  color: string;
}

const TOOLS = new Set([
  "select", "pen", "highlighter", "eraser", "line", "arrow",
  "rect", "ellipse", "text", "sticky", "laser", "hand",
]);

const RATE = 30;
const BURST = 60;

const owners = new Map<string, Map<number, string>>();
const budgets = new Map<string, { tokens: number; at: number }>();

function allows(socketId: string): boolean {
  const now = Date.now();
  const bucket = budgets.get(socketId) ?? { tokens: BURST, at: now };
  bucket.tokens = Math.min(BURST, bucket.tokens + ((now - bucket.at) / 1000) * RATE);
  bucket.at = now;
  budgets.set(socketId, bucket);
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}

const num = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;

function point(value: unknown): { x: number; y: number } | null {
  if (!value || typeof value !== "object") return null;
  const p = value as Record<string, unknown>;
  if (!num(p.x, -LIMITS.coord, LIMITS.coord) || !num(p.y, -LIMITS.coord, LIMITS.coord)) return null;
  return { x: p.x, y: p.y };
}

function camera(value: unknown): { x: number; y: number; zoom: number } | null {
  if (!value || typeof value !== "object") return null;
  const c = value as Record<string, unknown>;
  const p = point(c);
  if (!p || !num(c.zoom, 0.05, 16)) return null;
  return { x: p.x, y: p.y, zoom: c.zoom };
}

function liveStroke(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  const s = value as Record<string, unknown>;
  const points = s.points;
  if (!Array.isArray(points) || points.length > LIMITS.points || points.length % 2 !== 0) return null;
  if (!points.every((n) => num(n, -LIMITS.coord, LIMITS.coord))) return null;
  if (typeof s.color !== "string" || s.color.length > 32) return null;
  if (!num(s.strokeWidth, 0.25, LIMITS.strokeWidth) || !num(s.opacity, 0, 1)) return null;
  return { points, color: s.color, strokeWidth: s.strokeWidth, opacity: s.opacity };
}

export function sanitizeAwareness(
  documentName: string,
  socketId: string,
  user: VerifiedUser | undefined,
  states: Map<number, Record<string, unknown>>,
  removedClients: Set<number>
): void {
  let owned = owners.get(documentName);
  if (!owned) {
    owned = new Map();
    owners.set(documentName, owned);
  }

  const claim = (clientId: number): boolean => {
    const holder = owned.get(clientId);
    if (holder !== undefined && holder !== socketId) return false;
    owned.set(clientId, socketId);
    return true;
  };

  for (const clientId of [...states.keys()]) {
    if (!claim(clientId)) states.delete(clientId);
  }
  for (const clientId of [...removedClients]) {
    if (!claim(clientId)) removedClients.delete(clientId);
  }

  if (!allows(socketId)) {
    states.clear();
    removedClients.clear();
    return;
  }

  const identity = user
    ? { id: user.userId, name: user.name, imageUrl: user.imageUrl, color: user.color, role: user.role }
    : null;

  for (const [clientId, state] of states) {
    const clean: Record<string, unknown> = {
      tool: typeof state.tool === "string" && TOOLS.has(state.tool) ? state.tool : "select",
      cursor: point(state.cursor),
      camera: camera(state.camera),
      liveStroke: liveStroke(state.liveStroke),
      laser: point(state.laser),
    };
    if (identity) clean.user = identity;
    states.set(clientId, clean);
  }
}

export function releaseSocket(documentName: string, socketId: string): void {
  budgets.delete(socketId);
  const owned = owners.get(documentName);
  if (!owned) return;
  for (const [clientId, holder] of owned) {
    if (holder === socketId) owned.delete(clientId);
  }
  if (owned.size === 0) owners.delete(documentName);
}

export function releaseDocument(documentName: string): void {
  const owned = owners.get(documentName);
  if (owned) for (const holder of new Set(owned.values())) budgets.delete(holder);
  owners.delete(documentName);
}