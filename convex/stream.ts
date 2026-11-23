import { query } from "./_generated/server";
import { v } from "convex/values";
import { requireMembership, requireUser } from "./lib/auth";
import type { Doc, Id } from "./_generated/dataModel";

const DEFAULT_LIMIT = 15;
const MAX_LIMIT = 50;
// Pinned posts render as a bounded section above the feed, so the read
// stays cheap no matter how large the class history grows.
const MAX_PINNED = 10;

const STREAM_FILTER = v.union(
  v.literal("all"),
  v.literal("posts"),
  v.literal("polls"),
  v.literal("quizzes")
);

// ─── TYPES (shared with the client via `import type`) ─────────────

export interface PostPayload extends Doc<"posts"> {
  authorName: string;
  authorImageUrl?: string;
}

export interface StreamPollOption {
  id: string;
  text: string;
  votes?: number; // omitted while results are hidden
}

export interface PollPayload extends Omit<Doc<"polls">, "options"> {
  authorName: string;
  authorImageUrl?: string;
  isClosed: boolean;
  resultsVisible: boolean;
  totalVotes: number | null; // null while results are hidden
  myVote: string[] | null;
  options: StreamPollOption[];
}

export interface QuizPayload extends Doc<"quizzes"> {
  authorName: string;
}

export type StreamItem =
  | { kind: "post"; id: Id<"posts">; createdAt: number; post: PostPayload }
  | { kind: "poll"; id: Id<"polls">; createdAt: number; poll: PollPayload }
  | { kind: "quiz"; id: Id<"quizzes">; createdAt: number; quiz: QuizPayload };

// ─── GET CLASS STREAM ────────────────────────────────────────────
// Unified, cursor-paginated feed of posts + polls + quizzes for one
// class. Each source reads `limit + 1` rows from its own index, so
// merging stays correct regardless of how activity is distributed
// across kinds. `before` is the createdAt of the oldest loaded item.

export const getStream = query({
  args: {
    classId: v.id("classes"),
    filter: v.optional(STREAM_FILTER),
    before: v.optional(v.number()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const role = await requireMembership(ctx, args.classId, user._id);
    const filter = args.filter ?? "all";
    const limit = Math.min(Math.max(args.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
    const before = args.before;
    const now = Date.now();
    const raw: StreamItem[] = [];
    const pinned: PostPayload[] = [];

    const toPostPayload = async (post: Doc<"posts">): Promise<PostPayload> => {
      const author = await ctx.db.get(post.authorId);
      return {
        ...post,
        authorName: author?.name ?? "Unknown",
        authorImageUrl: author?.imageUrl,
      };
    };

    // ── Posts ──
    if (filter === "all" || filter === "posts") {
      // Pinned posts float above the feed; only the first page carries
      // them so deeper pages never duplicate them.
      if (before === undefined) {
        const pinnedPosts = await ctx.db
          .query("posts")
          .withIndex("byClassAndPinned", (q) =>
            q.eq("classId", args.classId).eq("isPinned", true)
          )
          .take(MAX_PINNED);
        pinnedPosts.sort((a, b) => b.createdAt - a.createdAt);
        for (const post of pinnedPosts) {
          pinned.push(await toPostPayload(post));
        }
      }
      const posts = await ctx.db
        .query("posts")
        .withIndex("byClassAndCreated", (q) =>
          before !== undefined
            ? q.eq("classId", args.classId).lt("createdAt", before)
            : q.eq("classId", args.classId)
        )
        .filter((q) => q.neq(q.field("isPinned"), true))
        .order("desc")
        .take(limit + 1);
      for (const post of posts) {
        raw.push({
          kind: "post",
          id: post._id,
          createdAt: post.createdAt,
          post: await toPostPayload(post),
        });
      }
    }

    // ── Polls ──
    if (filter === "all" || filter === "polls") {
      const polls = await ctx.db
        .query("polls")
        .withIndex("byClassAndCreated", (q) =>
          before !== undefined
            ? q.eq("classId", args.classId).lt("createdAt", before)
            : q.eq("classId", args.classId)
        )
        .order("desc")
        .take(limit + 1);
      for (const poll of polls) {
        const author = await ctx.db.get(poll.authorId);
        const myVote = await ctx.db
          .query("poll_votes")
          .withIndex("byPollAndUser", (q) =>
            q.eq("pollId", poll._id).eq("userId", user._id)
          )
          .unique();
        const isClosed =
          !poll.isOpen || (poll.closesAt !== undefined && now > poll.closesAt);
        // Messaging-app style: results stay hidden until you vote.
        // Teachers always see them; closing reveals them to everyone.
        const resultsVisible =
          role === "teacher" || myVote !== null || isClosed;
        const totalVotes = poll.options.reduce((sum, o) => sum + o.votes, 0);
        raw.push({
          kind: "poll",
          id: poll._id,
          createdAt: poll.createdAt,
          poll: {
            ...poll,
            authorName: author?.name ?? "Unknown",
            authorImageUrl: author?.imageUrl,
            isClosed,
            resultsVisible,
            totalVotes: resultsVisible ? totalVotes : null,
            myVote: myVote?.optionIds ?? null,
            // Strip counts while results are hidden so they can't leak
            // through the payload to a curious client.
            options: resultsVisible
              ? poll.options
              : poll.options.map((o) => ({ id: o.id, text: o.text })),
          },
        });
      }
    }

    // ── Quizzes ──
    if (filter === "all" || filter === "quizzes") {
      const quizzes =
        role === "teacher"
          ? await ctx.db
              .query("quizzes")
              .withIndex("byClassAndCreated", (q) =>
                before !== undefined
                  ? q.eq("classId", args.classId).lt("createdAt", before)
                  : q.eq("classId", args.classId)
              )
              .order("desc")
              .take(limit + 1)
          : await ctx.db
              .query("quizzes")
              .withIndex("byClassAndPublished", (q) =>
                before !== undefined
                  ? q
                      .eq("classId", args.classId)
                      .eq("isPublished", true)
                      .lt("createdAt", before)
                  : q.eq("classId", args.classId).eq("isPublished", true)
              )
              .order("desc")
              .take(limit + 1);
      for (const quiz of quizzes) {
        const author = await ctx.db.get(quiz.userId);
        raw.push({
          kind: "quiz",
          id: quiz._id,
          createdAt: quiz.createdAt,
          quiz: { ...quiz, authorName: author?.name ?? "Unknown" },
        });
      }
    }

    raw.sort((a, b) => b.createdAt - a.createdAt);
    const hasMore = raw.length > limit;
    const page = raw.slice(0, limit);

    return {
      items: page,
      pinned,
      hasMore,
      nextBefore: page.length > 0 ? page[page.length - 1].createdAt : undefined,
      viewerId: user._id,
    };
  },
});
