import { internalMutation, mutation, query } from "./_generated/server";
import type { QueryCtx, MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";

// Heartbeat is 25s client-side; TTL must exceed it so idle viewers stay listed.
const PRESENCE_TTL_MS = 45_000;
const PRESENCE_MIN_INTERVAL_MS = 50;
const PRESENCE_GC_MS = 5 * 60_000;
const MAX_BATCH = 100;
const MAX_STROKE_POINTS = 6000;
const MAX_ELEMENT_POINTS = 2048;
const MAX_TEXT_LENGTH = 2000;
const DELETE_CHUNK = 400;
const COLOR_RE = /^(ink|#[0-9a-fA-F]{6})$/;

const round2 = (n: number) => Math.round(n * 100) / 100;
const round2Points = (p: number[]) => p.map(round2);

const CURSOR_COLORS = [
  "#e03131", "#f08c00", "#f59f00", "#2f9e44",
  "#1971c2", "#6741d9", "#c2255c", "#0c8599",
  "#e8590c", "#5f3dc4", "#087f5b", "#a61e4d",
];

function colorForUser(userId: string): string {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) {
    hash = (hash * 31 + userId.charCodeAt(i)) >>> 0;
  }
  return CURSOR_COLORS[hash % CURSOR_COLORS.length];
}

async function requireUser(ctx: QueryCtx | MutationCtx): Promise<Doc<"users">> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new Error("Unauthenticated");
  const user = await ctx.db
    .query("users")
    .withIndex("byExternalId", (q) => q.eq("externalId", identity.subject))
    .unique();
  if (!user) throw new Error("User not found");
  return user;
}

async function requireMembership(
  ctx: QueryCtx | MutationCtx,
  classId: Id<"classes">,
  userId: Id<"users">
): Promise<"teacher" | "student"> {
  const membership = await ctx.db
    .query("class_members")
    .withIndex("byClassAndUser", (q) => q.eq("classId", classId).eq("userId", userId))
    .unique();
  if (!membership) throw new Error("Not a member of this class");
  return membership.role;
}

async function requireBoardAccess(ctx: QueryCtx | MutationCtx, boardId: Id<"whiteboards">) {
  const user = await requireUser(ctx);
  const board = await ctx.db.get(boardId);
  if (!board) throw new Error("Board not found");
  const role = await requireMembership(ctx, board.classId, user._id);
  return { user, board, role };
}

function assertCanDraw(board: Doc<"whiteboards">, role: "teacher" | "student") {
  if (board.isLocked && role !== "teacher") {
    throw new Error("Board is locked by the teacher");
  }
}

const elementInput = v.object({
  clientId: v.string(),
  type: v.union(
    v.literal("stroke"), v.literal("line"), v.literal("arrow"),
    v.literal("rect"), v.literal("ellipse"), v.literal("text"), v.literal("sticky")
  ),
  color: v.string(),
  strokeWidth: v.number(),
  opacity: v.number(),
  points: v.optional(v.array(v.number())),
  x: v.optional(v.number()),
  y: v.optional(v.number()),
  w: v.optional(v.number()),
  h: v.optional(v.number()),
  x2: v.optional(v.number()),
  y2: v.optional(v.number()),
  text: v.optional(v.string()),
  fontSize: v.optional(v.number()),
});

type ElementInput = {
  clientId: string;
  type: "stroke" | "line" | "arrow" | "rect" | "ellipse" | "text" | "sticky";
  color: string; strokeWidth: number; opacity: number;
  points?: number[]; x?: number; y?: number; w?: number; h?: number;
  x2?: number; y2?: number; text?: string; fontSize?: number;
};

function validateElement(el: ElementInput) {
  if (el.clientId.length > 64) throw new Error("Invalid clientId");
  if (!COLOR_RE.test(el.color)) throw new Error("Invalid color");
  if (el.fontSize !== undefined && (!Number.isFinite(el.fontSize) || el.fontSize < 8 || el.fontSize > 200)) {
    throw new Error("Invalid fontSize");
  }
  if (el.strokeWidth < 0.5 || el.strokeWidth > 64) throw new Error("Invalid strokeWidth");
  if (el.opacity <= 0 || el.opacity > 1) throw new Error("Invalid opacity");
  if (el.text !== undefined && el.text.length > MAX_TEXT_LENGTH) throw new Error("Text too long");
  if (el.type === "stroke") {
    if (!el.points || el.points.length < 4 || el.points.length > MAX_ELEMENT_POINTS) {
      throw new Error("Invalid stroke points");
    }
    if (el.points.length % 2 !== 0 || el.points.some((n) => !Number.isFinite(n))) {
      throw new Error("Invalid stroke points");
    }
  } else if (el.type === "line" || el.type === "arrow") {
    if (![el.x, el.y, el.x2, el.y2].every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw new Error("Invalid line coordinates");
    }
  } else {
    if (![el.x, el.y].every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw new Error("Invalid coordinates");
    }
    if (el.type === "rect" || el.type === "ellipse" || el.type === "sticky") {
      if (![el.w, el.h].every((n) => typeof n === "number" && Number.isFinite(n) && n > 0 && n <= 20000)) {
        throw new Error("Invalid dimensions");
      }
    }
    if (el.type === "text" && (!el.text || el.text.trim().length === 0)) {
      throw new Error("Empty text");
    }
  }
}

function quantizeElement(el: ElementInput): ElementInput {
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

// Legacy boards predate the stored counter; heal once on first write.
async function elementCountOf(ctx: MutationCtx, board: Doc<"whiteboards">): Promise<number> {
  if (board.elementCount !== undefined) return board.elementCount;
  const els = await ctx.db
    .query("board_elements")
    .withIndex("byBoardId", (q) => q.eq("boardId", board._id))
    .collect();
  return els.length;
}

// ─── BOARDS ─────────────────────────────────────────────────────

export const listBoards = query({
  args: { classId: v.id("classes") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    await requireMembership(ctx, args.classId, user._id);

    const boards = await ctx.db
      .query("whiteboards")
      .withIndex("byClassId", (q) => q.eq("classId", args.classId))
      .collect();

    const withMeta = await Promise.all(
      boards.map(async (b) => {
        const creator = await ctx.db.get(b.createdBy);
        return {
          ...b,
          elementCount: b.elementCount ?? 0,
          creatorName: creator?.name ?? "Unknown",
        };
      })
    );

    return withMeta.sort((a, b) => b.updatedAt - a.updatedAt);
  },
});

// Separate subscription so presence ticks never invalidate the boards grid.
export const listLiveCounts = query({
  args: { classId: v.id("classes") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    await requireMembership(ctx, args.classId, user._id);
    const boards = await ctx.db
      .query("whiteboards")
      .withIndex("byClassId", (q) => q.eq("classId", args.classId))
      .collect();
    const now = Date.now();
    const counts = await Promise.all(
      boards.map(async (b) => {
        const rows = await ctx.db
          .query("board_presence")
          .withIndex("byBoardId", (q) => q.eq("boardId", b._id))
          .collect();
        return {
          boardId: b._id,
          liveCount: rows.filter((p) => now - p.lastSeen < PRESENCE_TTL_MS && p.userId !== user._id).length,
        };
      })
    );
    return counts;
  },
});

export const createBoard = mutation({
  args: { classId: v.id("classes"), title: v.string() },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const role = await requireMembership(ctx, args.classId, user._id);
    if (role !== "teacher") throw new Error("Only teachers can create boards");
    const title = args.title.trim().slice(0, 120);
    if (!title) throw new Error("Title is required");
    const now = Date.now();
    return await ctx.db.insert("whiteboards", {
      classId: args.classId,
      title,
      createdBy: user._id,
      isLocked: false,
      background: "dots",
      elementCount: 0,
      createdAt: now,
      updatedAt: now,
    });
  },
});

export const getBoard = query({
  args: { boardId: v.id("whiteboards") },
  handler: async (ctx, args) => {
    const { user, board, role } = await requireBoardAccess(ctx, args.boardId);
    const elements = await ctx.db
      .query("board_elements")
      .withIndex("byBoardId", (q) => q.eq("boardId", args.boardId))
      .collect();
    elements.sort((a, b) => a.createdAt - b.createdAt);
    return {
      board,
      elements,
      role,
      me: { _id: user._id, name: user.name, imageUrl: user.imageUrl, color: colorForUser(user._id) },
    };
  },
});

export const renameBoard = mutation({
  args: { boardId: v.id("whiteboards"), title: v.string() },
  handler: async (ctx, args) => {
    const { role } = await requireBoardAccess(ctx, args.boardId);
    if (role !== "teacher") throw new Error("Only teachers can rename boards");
    const title = args.title.trim().slice(0, 120);
    if (!title) throw new Error("Title is required");
    await ctx.db.patch(args.boardId, { title, updatedAt: Date.now() });
  },
});

export const deleteBoard = mutation({
  args: { boardId: v.id("whiteboards") },
  handler: async (ctx, args) => {
    const { role } = await requireBoardAccess(ctx, args.boardId);
    if (role !== "teacher") throw new Error("Only teachers can delete boards");
    const elements = await ctx.db
      .query("board_elements")
      .withIndex("byBoardId", (q) => q.eq("boardId", args.boardId))
      .collect();
    await ctx.scheduler.runAfter(0, internal.whiteboards.purgeElements, {
      boardId: args.boardId,
      ids: elements.map((el) => el._id),
      thenDeleteBoard: true,
    });
  },
});

export const setLocked = mutation({
  args: { boardId: v.id("whiteboards"), isLocked: v.boolean() },
  handler: async (ctx, args) => {
    const { role } = await requireBoardAccess(ctx, args.boardId);
    if (role !== "teacher") throw new Error("Only teachers can lock the board");
    await ctx.db.patch(args.boardId, { isLocked: args.isLocked });
  },
});

export const setBackground = mutation({
  args: {
    boardId: v.id("whiteboards"),
    background: v.union(v.literal("plain"), v.literal("dots"), v.literal("grid"), v.literal("lines")),
  },
  handler: async (ctx, args) => {
    const { role } = await requireBoardAccess(ctx, args.boardId);
    if (role !== "teacher") throw new Error("Only teachers can change the board background");
    await ctx.db.patch(args.boardId, { background: args.background });
  },
});

// ─── ELEMENTS ───────────────────────────────────────────────────

export const addElements = mutation({
  args: { boardId: v.id("whiteboards"), elements: v.array(elementInput) },
  handler: async (ctx, args) => {
    const { user, board, role } = await requireBoardAccess(ctx, args.boardId);
    assertCanDraw(board, role);
    if (args.elements.length === 0 || args.elements.length > MAX_BATCH) {
      throw new Error("Invalid batch size");
    }
    const now = Date.now();
    let inserted = 0;
    for (let i = 0; i < args.elements.length; i++) {
      const el = args.elements[i];
      validateElement(el);
      const existing = await ctx.db
        .query("board_elements")
        .withIndex("byBoardAndClient", (q) => q.eq("boardId", args.boardId).eq("clientId", el.clientId))
        .unique();
      if (existing) continue;
      await ctx.db.insert("board_elements", {
        boardId: args.boardId,
        createdBy: user._id,
        createdAt: now + i,
        ...quantizeElement(el),
      });
      inserted++;
    }
    if (inserted > 0) {
      const base = await elementCountOf(ctx, board);
      await ctx.db.patch(args.boardId, { updatedAt: now, elementCount: base + inserted });
    }
  },
});

export const moveElements = mutation({
  args: {
    boardId: v.id("whiteboards"),
    elementIds: v.array(v.id("board_elements")),
    dx: v.number(),
    dy: v.number(),
  },
  handler: async (ctx, args) => {
    const { user, board, role } = await requireBoardAccess(ctx, args.boardId);
    assertCanDraw(board, role);
    if (!Number.isFinite(args.dx) || !Number.isFinite(args.dy)) throw new Error("Invalid delta");
    if (args.elementIds.length > MAX_BATCH) throw new Error("Invalid batch size");
    let changed = false;
    for (const id of args.elementIds) {
      const el = await ctx.db.get(id);
      if (!el || el.boardId !== args.boardId) continue;
      if (el.createdBy !== user._id && role !== "teacher") continue;
      const patch: Record<string, unknown> = {};
      if (el.points) patch.points = el.points.map((n, i) => round2(n + (i % 2 === 0 ? args.dx : args.dy)));
      if (el.x !== undefined) patch.x = round2(el.x + args.dx);
      if (el.y !== undefined) patch.y = round2(el.y + args.dy);
      if (el.x2 !== undefined) patch.x2 = round2(el.x2 + args.dx);
      if (el.y2 !== undefined) patch.y2 = round2(el.y2 + args.dy);
      await ctx.db.patch(id, patch);
      changed = true;
    }
    if (changed) await ctx.db.patch(args.boardId, { updatedAt: Date.now() });
  },
});

export const updateElementText = mutation({
  args: { boardId: v.id("whiteboards"), elementId: v.id("board_elements"), text: v.string() },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const el = await ctx.db.get(args.elementId);
    if (!el || el.boardId !== args.boardId) throw new Error("Element not found");
    const { board, role } = await requireBoardAccess(ctx, el.boardId);
    assertCanDraw(board, role);
    if (el.createdBy !== user._id && role !== "teacher") throw new Error("Not allowed");
    if (el.type !== "text" && el.type !== "sticky") throw new Error("Element is not editable text");
    const text = args.text.slice(0, MAX_TEXT_LENGTH);
    if (el.type === "text" && text.trim().length === 0) {
      await ctx.db.delete(args.elementId);
      const base = await elementCountOf(ctx, board);
      await ctx.db.patch(el.boardId, { updatedAt: Date.now(), elementCount: Math.max(0, base - 1) });
    } else if (text !== el.text) {
      await ctx.db.patch(args.elementId, { text });
      await ctx.db.patch(el.boardId, { updatedAt: Date.now() });
    }
  },
});

export const deleteElements = mutation({
  args: {
    boardId: v.id("whiteboards"),
    elementIds: v.array(v.id("board_elements")),
  },
  handler: async (ctx, args) => {
    const { user, board, role } = await requireBoardAccess(ctx, args.boardId);
    assertCanDraw(board, role);
    if (args.elementIds.length > 500) throw new Error("Invalid batch size");
    let deleted = 0;
    for (const id of args.elementIds) {
      const el = await ctx.db.get(id);
      if (!el || el.boardId !== args.boardId) continue;
      if (el.createdBy !== user._id && role !== "teacher") continue;
      await ctx.db.delete(id);
      deleted++;
    }
    if (deleted > 0) {
      const base = await elementCountOf(ctx, board);
      await ctx.db.patch(args.boardId, {
        updatedAt: Date.now(),
        elementCount: Math.max(0, base - deleted),
      });
    }
  },
});

export const clearBoard = mutation({
  args: { boardId: v.id("whiteboards") },
  handler: async (ctx, args) => {
    const { role } = await requireBoardAccess(ctx, args.boardId);
    if (role !== "teacher") throw new Error("Only teachers can clear the board");
    const elements = await ctx.db
      .query("board_elements")
      .withIndex("byBoardId", (q) => q.eq("boardId", args.boardId))
      .collect();
    await ctx.db.patch(args.boardId, { updatedAt: Date.now(), elementCount: 0 });
    await ctx.scheduler.runAfter(0, internal.whiteboards.purgeElements, {
      boardId: args.boardId,
      ids: elements.map((el) => el._id),
      thenDeleteBoard: false,
    });
  },
});

// Chunked so a single run stays under Convex's per-function IO cap.
export const purgeElements = internalMutation({
  args: {
    boardId: v.id("whiteboards"),
    ids: v.array(v.id("board_elements")),
    thenDeleteBoard: v.boolean(),
  },
  handler: async (ctx, args) => {
    const chunk = args.ids.slice(0, DELETE_CHUNK);
    for (const id of chunk) {
      const el = await ctx.db.get(id);
      if (el && el.boardId === args.boardId) await ctx.db.delete(id);
    }
    const rest = args.ids.slice(DELETE_CHUNK);
    if (rest.length > 0) {
      await ctx.scheduler.runAfter(0, internal.whiteboards.purgeElements, {
        boardId: args.boardId,
        ids: rest,
        thenDeleteBoard: args.thenDeleteBoard,
      });
    } else if (args.thenDeleteBoard) {
      await ctx.scheduler.runAfter(0, internal.whiteboards.purgePresenceAndBoard, {
        boardId: args.boardId,
      });
    }
  },
});

export const purgePresenceAndBoard = internalMutation({
  args: { boardId: v.id("whiteboards") },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("board_presence")
      .withIndex("byBoardId", (q) => q.eq("boardId", args.boardId))
      .take(DELETE_CHUNK);
    for (const row of rows) await ctx.db.delete(row._id);
    if (rows.length === DELETE_CHUNK) {
      await ctx.scheduler.runAfter(0, internal.whiteboards.purgePresenceAndBoard, {
        boardId: args.boardId,
      });
      return;
    }
    const board = await ctx.db.get(args.boardId);
    if (board) await ctx.db.delete(args.boardId);
  },
});

// ─── PRESENCE ───────────────────────────────────────────────────

const nullablePoint = v.union(v.null(), v.object({ x: v.number(), y: v.number() }));

export const updatePresence = mutation({
  args: {
    boardId: v.id("whiteboards"),
    tool: v.string(),
    cursor: v.optional(nullablePoint),
    camera: v.optional(v.union(v.null(), v.object({ x: v.number(), y: v.number(), zoom: v.number() }))),
    liveStroke: v.optional(v.union(v.null(), v.object({
      points: v.array(v.number()),
      color: v.string(),
      strokeWidth: v.number(),
      opacity: v.number(),
    }))),
    laser: v.optional(nullablePoint),
  },
  handler: async (ctx, args) => {
    const { user, role } = await requireBoardAccess(ctx, args.boardId);
    if (args.liveStroke) {
      const s = args.liveStroke;
      if (s.points.length > MAX_STROKE_POINTS || s.points.length % 2 !== 0 ||
          s.points.some((n) => !Number.isFinite(n))) {
        throw new Error("Stroke too large");
      }
      if (!COLOR_RE.test(s.color)) throw new Error("Invalid color");
      if (s.strokeWidth < 0.5 || s.strokeWidth > 256) throw new Error("Invalid strokeWidth");
      if (s.opacity <= 0 || s.opacity > 1) throw new Error("Invalid opacity");
    }
    const existing = await ctx.db
      .query("board_presence")
      .withIndex("byBoardAndUser", (q) => q.eq("boardId", args.boardId).eq("userId", user._id))
      .unique();

    const now = Date.now();
    // Rate limit, but never drop a clear payload — a stuck liveStroke/laser
    // would otherwise ghost on every viewer until the next accepted patch.
    const isClear =
      args.cursor === null || args.camera === null ||
      args.liveStroke === null || args.laser === null;
    if (existing && !isClear && now - existing.lastSeen < PRESENCE_MIN_INTERVAL_MS) return;

    const patch = {
      name: user.name,
      imageUrl: user.imageUrl,
      color: colorForUser(user._id),
      role,
      tool: args.tool.slice(0, 24),
      lastSeen: now,
      ...(args.cursor !== undefined
        ? { cursor: args.cursor ? { x: round2(args.cursor.x), y: round2(args.cursor.y) } : undefined }
        : {}),
      ...(args.camera !== undefined
        ? {
            camera: args.camera
              ? { x: round2(args.camera.x), y: round2(args.camera.y), zoom: round2(args.camera.zoom) }
              : undefined,
          }
        : {}),
      ...(args.liveStroke !== undefined
        ? {
            liveStroke: args.liveStroke
              ? { ...args.liveStroke, points: round2Points(args.liveStroke.points) }
              : undefined,
          }
        : {}),
      ...(args.laser !== undefined
        ? { laser: args.laser ? { x: round2(args.laser.x), y: round2(args.laser.y) } : undefined }
        : {}),
    };

    if (existing) {
      await ctx.db.patch(existing._id, patch);
    } else {
      await ctx.db.insert("board_presence", {
        boardId: args.boardId,
        userId: user._id,
        ...patch,
      });
    }
  },
});

export const getPresence = query({
  args: { boardId: v.id("whiteboards") },
  handler: async (ctx, args) => {
    const { user } = await requireBoardAccess(ctx, args.boardId);
    const rows = await ctx.db
      .query("board_presence")
      .withIndex("byBoardId", (q) => q.eq("boardId", args.boardId))
      .collect();
    const now = Date.now();
    return rows
      .filter((p) => now - p.lastSeen < PRESENCE_TTL_MS && p.userId !== user._id)
      .map((p) => ({
        userId: p.userId,
        name: p.name,
        imageUrl: p.imageUrl,
        color: p.color,
        role: p.role,
        tool: p.tool,
        cursor: p.cursor ?? null,
        camera: p.camera ?? null,
        liveStroke: p.liveStroke ?? null,
        laser: p.laser ?? null,
        lastSeen: p.lastSeen,
      }));
  },
});

export const leaveBoard = mutation({
  args: { boardId: v.id("whiteboards") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const existing = await ctx.db
      .query("board_presence")
      .withIndex("byBoardAndUser", (q) => q.eq("boardId", args.boardId).eq("userId", user._id))
      .unique();
    if (existing) await ctx.db.delete(existing._id);
  },
});

// Crashed / closed-lid clients never call leaveBoard; sweep their rows.
export const gcPresence = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cutoff = Date.now() - PRESENCE_GC_MS;
    const rows = await ctx.db.query("board_presence").take(900);
    let deleted = 0;
    for (const row of rows) {
      if (row.lastSeen < cutoff) {
        await ctx.db.delete(row._id);
        deleted++;
      }
    }
    if (rows.length === 900) {
      await ctx.scheduler.runAfter(0, internal.whiteboards.gcPresence, {});
    }
    return deleted;
  },
});