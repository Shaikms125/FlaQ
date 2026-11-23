import { internalMutation, mutation, query } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import { requireMembership, requireUser } from "./lib/auth";
import type { Id } from "./_generated/dataModel";

const MAX_TITLE = 200;
const MAX_BODY = 5000;
const MAX_COMMENT = 2000;
const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024; // 25 MB
const MAX_ATTACHMENT_NAME = 200;
const DELETE_CHUNK = 400;

const attachmentValidator = v.object({
  storageId: v.id("_storage"),
  name: v.string(),
  contentType: v.string(),
  size: v.number(),
});

function cleanText(value: string, max: number): string {
  return value.trim().slice(0, max);
}

async function canModifyPost(
  post: { authorId: Id<"users">; classId: Id<"classes"> },
  userId: Id<"users">,
  role: "teacher" | "student"
): Promise<boolean> {
  return role === "teacher" || post.authorId === userId;
}

// Verify every attachment exists in storage and is within the size
// limit. Trusts stored metadata, not the client-supplied name/size.
async function validateAttachments(
  ctx: MutationCtx,
  attachments: { storageId: Id<"_storage">; name: string }[]
): Promise<void> {
  if (attachments.length > MAX_ATTACHMENTS) {
    throw new Error(`Too many attachments (max ${MAX_ATTACHMENTS})`);
  }
  for (const a of attachments) {
    const metadata = await ctx.db.system.get("_storage", a.storageId);
    if (!metadata) throw new Error("Attachment not found");
    if (metadata.size > MAX_ATTACHMENT_BYTES) {
      throw new Error("Attachment too large (max 25 MB)");
    }
  }
}

// ─── CREATE POST ────────────────────────────────────────────────

export const createPost = mutation({
  args: {
    classId: v.id("classes"),
    title: v.optional(v.string()),
    body: v.optional(v.string()),
    attachments: v.optional(v.array(attachmentValidator)),
    isPinned: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const role = await requireMembership(ctx, args.classId, user._id);
    if (role !== "teacher") {
      const cls = await ctx.db.get(args.classId);
      if (!cls?.studentsCanPost) {
        throw new Error("Only teachers can post in this class");
      }
    }

    const title = cleanText(args.title ?? "", MAX_TITLE);
    const body = cleanText(args.body ?? "", MAX_BODY);
    const attachments = (args.attachments ?? []).map((a) => ({
      ...a,
      name: cleanText(a.name, MAX_ATTACHMENT_NAME) || "Attachment",
    }));
    if (!title && !body && attachments.length === 0) {
      throw new Error("Post is empty");
    }
    await validateAttachments(ctx, attachments);

    const postId = await ctx.db.insert("posts", {
      classId: args.classId,
      authorId: user._id,
      title,
      body,
      attachments,
      isPinned: role === "teacher" ? (args.isPinned ?? false) : false,
      commentCount: 0,
      createdAt: Date.now(),
    });

    return postId;
  },
});

// ─── UPDATE POST ────────────────────────────────────────────────

export const updatePost = mutation({
  args: {
    postId: v.id("posts"),
    title: v.optional(v.string()),
    body: v.optional(v.string()),
    attachments: v.optional(v.array(attachmentValidator)),
    isPinned: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const post = await ctx.db.get(args.postId);
    if (!post) throw new Error("Post not found");
    const role = await requireMembership(ctx, post.classId, user._id);
    if (!(await canModifyPost(post, user._id, role))) {
      throw new Error("Unauthorized");
    }

    const patch: {
      title?: string;
      body?: string;
      attachments?: typeof post.attachments;
      isPinned?: boolean;
      editedAt: number;
    } = { editedAt: Date.now() };

    if (args.title !== undefined) patch.title = cleanText(args.title, MAX_TITLE);
    if (args.body !== undefined) patch.body = cleanText(args.body, MAX_BODY);
    if (args.attachments !== undefined) {
      const attachments = args.attachments.map((a) => ({
        ...a,
        name: cleanText(a.name, MAX_ATTACHMENT_NAME) || "Attachment",
      }));
      await validateAttachments(ctx, attachments);
      patch.attachments = attachments;
      // Free storage for attachments that were removed in this edit.
      const kept = new Set(attachments.map((a) => a.storageId));
      for (const old of post.attachments) {
        if (!kept.has(old.storageId)) await ctx.storage.delete(old.storageId);
      }
    }
    if (args.isPinned !== undefined) {
      if (role !== "teacher") throw new Error("Only teachers can pin posts");
      patch.isPinned = args.isPinned;
    }

    const nextTitle = patch.title ?? post.title;
    const nextBody = patch.body ?? post.body;
    const nextAttachments = patch.attachments ?? post.attachments;
    if (!nextTitle && !nextBody && nextAttachments.length === 0) {
      throw new Error("Post cannot be empty");
    }

    await ctx.db.patch(args.postId, patch);
  },
});

// ─── TOGGLE PIN ─────────────────────────────────────────────────

export const togglePin = mutation({
  args: { postId: v.id("posts") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const post = await ctx.db.get(args.postId);
    if (!post) throw new Error("Post not found");
    const role = await requireMembership(ctx, post.classId, user._id);
    if (role !== "teacher") throw new Error("Only teachers can pin posts");
    await ctx.db.patch(args.postId, {
      isPinned: !post.isPinned,
      editedAt: Date.now(),
    });
  },
});

// ─── DELETE POST (cascade) ──────────────────────────────────────

export const deletePost = mutation({
  args: { postId: v.id("posts") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const post = await ctx.db.get(args.postId);
    if (!post) throw new Error("Post not found");
    const role = await requireMembership(ctx, post.classId, user._id);
    if (!(await canModifyPost(post, user._id, role))) {
      throw new Error("Unauthorized");
    }

    const comments = await ctx.db
      .query("post_comments")
      .withIndex("byPostAndCreated", (q) => q.eq("postId", args.postId))
      .collect();

    // Remove the post first so it disappears from every stream
    // immediately, then clean up comments in the background.
    await ctx.db.delete(args.postId);

    for (const a of post.attachments) {
      await ctx.storage.delete(a.storageId);
    }

    if (comments.length > 0) {
      await ctx.scheduler.runAfter(0, internal.posts.purgeComments, {
        postId: args.postId,
        ids: comments.map((c) => c._id),
      });
    }
  },
});

export const purgeComments = internalMutation({
  args: { postId: v.id("posts"), ids: v.array(v.id("post_comments")) },
  handler: async (ctx, args) => {
    const chunk = args.ids.slice(0, DELETE_CHUNK);
    for (const id of chunk) {
      const comment = await ctx.db.get(id);
      if (comment && comment.postId === args.postId) await ctx.db.delete(id);
    }
    const rest = args.ids.slice(DELETE_CHUNK);
    if (rest.length > 0) {
      await ctx.scheduler.runAfter(0, internal.posts.purgeComments, {
        postId: args.postId,
        ids: rest,
      });
    }
  },
});

// ─── ADD COMMENT ────────────────────────────────────────────────

export const addComment = mutation({
  args: { postId: v.id("posts"), body: v.string() },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const post = await ctx.db.get(args.postId);
    if (!post) throw new Error("Post not found");
    const role = await requireMembership(ctx, post.classId, user._id);
    if (role !== "teacher") {
      const cls = await ctx.db.get(post.classId);
      // Undefined means the class predates stream settings — default open.
      if (cls?.studentsCanComment === false) {
        throw new Error("Commenting is disabled in this class");
      }
    }

    const body = cleanText(args.body, MAX_COMMENT);
    if (!body) throw new Error("Comment is empty");

    await ctx.db.insert("post_comments", {
      postId: args.postId,
      authorId: user._id,
      body,
      createdAt: Date.now(),
    });
    await ctx.db.patch(args.postId, { commentCount: post.commentCount + 1 });
  },
});

// ─── DELETE COMMENT ─────────────────────────────────────────────

export const deleteComment = mutation({
  args: { commentId: v.id("post_comments") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const comment = await ctx.db.get(args.commentId);
    if (!comment) throw new Error("Comment not found");
    const post = await ctx.db.get(comment.postId);
    if (!post) throw new Error("Post not found");
    const role = await requireMembership(ctx, post.classId, user._id);
    if (role !== "teacher" && comment.authorId !== user._id) {
      throw new Error("Unauthorized");
    }

    await ctx.db.delete(args.commentId);
    await ctx.db.patch(post._id, {
      commentCount: Math.max(0, post.commentCount - 1),
    });
  },
});

// ─── LIST COMMENTS (paginated, newest first) ────────────────────

export const listComments = query({
  args: { postId: v.id("posts"), paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const post = await ctx.db.get(args.postId);
    if (!post) throw new Error("Post not found");
    await requireMembership(ctx, post.classId, user._id);

    const result = await ctx.db
      .query("post_comments")
      .withIndex("byPostAndCreated", (q) => q.eq("postId", args.postId))
      .order("desc")
      .paginate(args.paginationOpts);

    const page = await Promise.all(
      result.page.map(async (comment) => {
        const author = await ctx.db.get(comment.authorId);
        return {
          ...comment,
          authorName: author?.name ?? "Unknown",
          authorImageUrl: author?.imageUrl,
        };
      })
    );

    return { ...result, page };
  },
});
