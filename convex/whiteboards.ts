import { internalMutation, mutation, query } from "./_generated/server";
import type { QueryCtx, MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";

const DELETE_CHUNK = 400;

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

// Reported by the realtime server on join/leave, not by a cursor heartbeat.
export const listLiveCounts = query({
  args: { classId: v.id("classes") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    await requireMembership(ctx, args.classId, user._id);
    const boards = await ctx.db
      .query("whiteboards")
      .withIndex("byClassId", (q) => q.eq("classId", args.classId))
      .collect();
    return boards.map((b) => ({ boardId: b._id, liveCount: b.liveCount ?? 0 }));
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
    const { board, role } = await requireBoardAccess(ctx, args.boardId);
    if (role !== "teacher") throw new Error("Only teachers can delete boards");
    if (board.yjsStorageId) await ctx.storage.delete(board.yjsStorageId);
    await ctx.scheduler.runAfter(0, internal.boardSync.notifyLock, {
      boardId: args.boardId,
      isLocked: true,
      deleted: true,
    });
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
    await ctx.scheduler.runAfter(0, internal.boardSync.notifyLock, {
      boardId: args.boardId,
      isLocked: args.isLocked,
    });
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
      await ctx.db.delete(args.boardId);
    }
  },
});

