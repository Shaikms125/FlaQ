import { v } from "convex/values";
import {
  mutation,
  query,
  internalAction,
  internalMutation,
  internalQuery,
  httpAction,
  type QueryCtx,
} from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";

/**
 * Yjs/Hocuspocus bridge.
 *
 * Elements live in a Y.Doc served by the self-hosted Hocuspocus process; Convex is
 * only the durable snapshot store plus the source of truth for identity and roles.
 * Cursors / live strokes / laser never touch the database — they ride Yjs Awareness.
 */

const INLINE_LIMIT = 512 * 1024;
const MAX_SNAPSHOT = 8 * 1024 * 1024;
const TICKET_TTL_MS = 60_000;

function syncSecret(): string {
  const key = process.env.BOARD_SYNC_SECRET;
  if (!key) throw new Error("BOARD_SYNC_SECRET is not configured");
  return key;
}

function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function b64url(bytes: Uint8Array): string {
  return b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmac(payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(syncSecret()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return b64url(new Uint8Array(sig));
}

const CURSOR_COLORS = [
  "#e03131", "#f08c00", "#f59f00", "#2f9e44", "#1971c2", "#6741d9",
  "#c2255c", "#0c8599", "#5f3dc4", "#2b8a3e", "#a61e4d", "#1864ab",
];

function colorForUser(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return CURSOR_COLORS[h % CURSOR_COLORS.length];
}

async function requireUser(ctx: QueryCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new Error("Unauthenticated");
  const user = await ctx.db
    .query("users")
    .withIndex("byExternalId", (q) => q.eq("externalId", identity.subject))
    .unique();
  if (!user) throw new Error("User not found");
  return user;
}

async function requireBoardAccess(ctx: QueryCtx, boardId: Id<"whiteboards">) {
  const user = await requireUser(ctx);
  const board = await ctx.db.get(boardId);
  if (!board) throw new Error("Board not found");
  const membership = await ctx.db
    .query("class_members")
    .withIndex("byClassAndUser", (q) => q.eq("classId", board.classId).eq("userId", user._id))
    .unique();
  if (!membership) throw new Error("Not a member of this class");
  return { user, board, role: membership.role };
}

/** Board metadata only — no elements. Elements arrive over the Yjs websocket. */
export const getBoardMeta = query({
  args: { boardId: v.id("whiteboards") },
  handler: async (ctx, args) => {
    const { user, board, role } = await requireBoardAccess(ctx, args.boardId);
    return {
      board,
      role,
      me: {
        _id: user._id,
        name: user.name,
        imageUrl: user.imageUrl,
        color: colorForUser(user._id),
      },
    };
  },
});

/**
 * Short-lived HMAC ticket the websocket server verifies offline. Convex stays the
 * only place that decides who a user is and what role they hold.
 */
export const createTicket = mutation({
  args: { boardId: v.id("whiteboards") },
  handler: async (ctx, args) => {
    const { user, board, role } = await requireBoardAccess(ctx, args.boardId);
    const payload = JSON.stringify({
      b: args.boardId,
      u: user._id,
      r: role,
      n: user.name,
      i: user.imageUrl ?? null,
      c: colorForUser(user._id),
      exp: Date.now() + TICKET_TTL_MS,
    });
    const body = b64url(new TextEncoder().encode(payload));
    const token = `${body}.${await hmac(body)}`;
    return {
      token,
      boardId: args.boardId,
      isLocked: board.isLocked,
      url: process.env.BOARD_SERVER_PUBLIC_URL ?? "ws://localhost:1234",
    };
  },
});

/** Push a lock change to the websocket server so it can reject student writes. */
export const notifyLock = internalAction({
  args: {
    boardId: v.id("whiteboards"),
    isLocked: v.boolean(),
    deleted: v.optional(v.boolean()),
  },
  handler: async (_ctx, args) => {
    const base = process.env.BOARD_SERVER_INTERNAL_URL;
    if (!base) return;
    const body = JSON.stringify({
      boardId: args.boardId,
      isLocked: args.isLocked,
      deleted: args.deleted ?? false,
    });
    // A dropped lock notification would leave students drawing on a locked board,
    // so confirm the server acknowledged it and retry before giving up.
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await fetch(`${base}/internal/lock`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-board-sync-key": syncSecret(),
          },
          body,
        });
        if (res.ok) {
          const ack = (await res.json()) as { ok?: boolean };
          if (ack.ok) return;
        }
      } catch (err) {
        console.error("notifyLock attempt failed", attempt, err);
      }
      await new Promise((r) => setTimeout(r, 250 * 2 ** attempt));
    }
    console.error("notifyLock gave up", args.boardId);
  },
});

/** Drop a member's live sockets the moment their access is revoked. */
export const kickUser = internalAction({
  args: { boardId: v.id("whiteboards"), userId: v.string() },
  handler: async (_ctx, args) => {
    const base = process.env.BOARD_SERVER_INTERNAL_URL;
    if (!base) return;
    try {
      await fetch(`${base}/internal/kick`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-board-sync-key": syncSecret(),
        },
        body: JSON.stringify({ boardId: args.boardId, userId: args.userId }),
      });
    } catch (err) {
      console.error("kickUser failed", err);
    }
  },
});

export const applySnapshot = internalMutation({
  args: {
    boardId: v.id("whiteboards"),
    bytes: v.optional(v.bytes()),
    storageId: v.optional(v.id("_storage")),
    version: v.number(),
    elementCount: v.number(),
  },
  handler: async (ctx, args) => {
    const board = await ctx.db.get(args.boardId);
    // Version check and blob cleanup share one transaction: doing them in
    // separate calls let a stale writer delete the blob the board still points at.
    if (!board || (board.yjsVersion ?? 0) > args.version) {
      if (args.storageId) await ctx.storage.delete(args.storageId);
      return { applied: false };
    }
    const previousStorageId = board.yjsStorageId;
    await ctx.db.patch(args.boardId, {
      yjsSnapshot: args.bytes,
      yjsStorageId: args.storageId,
      yjsVersion: args.version,
      yjsUpdatedAt: Date.now(),
      updatedAt: Date.now(),
      elementCount: args.elementCount,
    });
    if (previousStorageId && previousStorageId !== args.storageId) {
      await ctx.storage.delete(previousStorageId);
    }
    return { applied: true };
  },
});

/** One-time backfill so pre-Yjs boards stop reporting "0 elements". */
export const backfillElementCounts = internalMutation({
  args: {},
  handler: async (ctx) => {
    const boards = await ctx.db.query("whiteboards").collect();
    let fixed = 0;
    for (const board of boards) {
      if (board.elementCount !== undefined) continue;
      const elements = await ctx.db
        .query("board_elements")
        .withIndex("byBoardId", (q) => q.eq("boardId", board._id))
        .collect();
      await ctx.db.patch(board._id, { elementCount: elements.length });
      fixed++;
    }
    return { fixed };
  },
});

function authorized(request: Request): boolean {
  const provided = request.headers.get("x-board-sync-key");
  const expected = process.env.BOARD_SYNC_SECRET;
  if (!provided || !expected || provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < provided.length; i++) diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

export const loadState = internalQuery({
  args: { boardId: v.id("whiteboards") },
  handler: async (ctx, args) => {
    const board = await ctx.db.get(args.boardId);
    if (!board) return null;

    let bytes: string | null = null;
    let storageUrl: string | null = null;
    if (board.yjsSnapshot) {
      bytes = b64(new Uint8Array(board.yjsSnapshot));
    } else if (board.yjsStorageId) {
      storageUrl = await ctx.storage.getUrl(board.yjsStorageId);
    }

    // Pre-Yjs boards: hand the rows over once so the server can seed a Y.Doc.
    let legacy: Doc<"board_elements">[] | null = null;
    if (!bytes && !storageUrl) {
      const rows = await ctx.db
        .query("board_elements")
        .withIndex("byBoardId", (q) => q.eq("boardId", board._id))
        .collect();
      if (rows.length > 0) legacy = rows.sort((a, b) => a.createdAt - b.createdAt);
    }

    return {
      bytes,
      storageUrl,
      legacy,
      isLocked: board.isLocked,
      version: board.yjsVersion ?? 0,
    };
  },
});

export const setLiveCount = internalMutation({
  args: { boardId: v.id("whiteboards"), count: v.number() },
  handler: async (ctx, args) => {
    const board = await ctx.db.get(args.boardId);
    if (!board) return;
    await ctx.db.patch(args.boardId, { liveCount: Math.max(0, args.count) });
  },
});

/** Join/leave only — cursors never reach the database. */
export const presenceHttp = httpAction(async (ctx, request) => {
  if (!authorized(request)) return new Response("Forbidden", { status: 403 });
  const body = (await request.json()) as { boardId: string; count: number };
  await ctx.runMutation(internal.boardSync.setLiveCount, {
    boardId: body.boardId as Id<"whiteboards">,
    count: body.count,
  });
  return Response.json({ ok: true });
});

/** Hocuspocus fetches the stored Y.Doc state on first connect. */
export const loadHttp = httpAction(async (ctx, request) => {
  if (!authorized(request)) return new Response("Forbidden", { status: 403 });
  const { boardId } = (await request.json()) as { boardId: string };
  const state = await ctx.runQuery(internal.boardSync.loadState, {
    boardId: boardId as Id<"whiteboards">,
  });
  if (!state) return new Response("Not found", { status: 404 });
  return Response.json(state);
});

export const saveState = internalQuery({
  args: { boardId: v.id("whiteboards") },
  handler: async (ctx, args) => {
    const board = await ctx.db.get(args.boardId);
    if (!board) return null;
    return { version: board.yjsVersion ?? 0 };
  },
});

/** Hocuspocus persists a compacted Y.Doc update here (debounced 5 s, and on last leave). */
export const saveHttp = httpAction(async (ctx, request) => {
  if (!authorized(request)) return new Response("Forbidden", { status: 403 });
  const body = (await request.json()) as {
    boardId: string;
    bytes: string;
    version: number;
    elementCount: number;
  };
  const boardId = body.boardId as Id<"whiteboards">;
  const current = await ctx.runQuery(internal.boardSync.saveState, { boardId });
  if (!current) return new Response("Not found", { status: 404 });
  if (current.version > body.version) {
    return Response.json({ ok: true, skipped: "stale" });
  }

  const raw = unb64(body.bytes);
  if (raw.byteLength > MAX_SNAPSHOT) {
    return new Response("Snapshot too large", { status: 413 });
  }

  if (raw.byteLength <= INLINE_LIMIT) {
    const copy = new Uint8Array(raw);
    await ctx.runMutation(internal.boardSync.applySnapshot, {
      boardId,
      bytes: copy.buffer as ArrayBuffer,
      version: body.version,
      elementCount: body.elementCount,
    });
  } else {
    const storageId = await ctx.storage.store(new Blob([new Uint8Array(raw)]));
    await ctx.runMutation(internal.boardSync.applySnapshot, {
      boardId,
      storageId,
      version: body.version,
      elementCount: body.elementCount,
    });
  }
  return Response.json({ ok: true });
});