import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { requireMembership, requireUser } from "./lib/auth";

// ─── GENERATE UPLOAD URL ────────────────────────────────────────
// Client POSTs the file directly to Convex storage, then passes the
// returned storageId to createPost/updatePost.

export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    await requireUser(ctx);
    return await ctx.storage.generateUploadUrl();
  },
});

// ─── GET FILE URL ────────────────────────────────────────────────
// Gated by class membership so URLs are only handed to enrolled users.

export const getFileUrl = query({
  args: { classId: v.id("classes"), storageId: v.id("_storage") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    await requireMembership(ctx, args.classId, user._id);
    return await ctx.storage.getUrl(args.storageId);
  },
});
