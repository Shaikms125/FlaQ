import { mutation } from "./_generated/server";
import { v } from "convex/values";
import { requireMembership, requireUser } from "./lib/auth";
import type { Doc } from "./_generated/dataModel";

const MAX_QUESTION = 500;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 10;
const MAX_OPTION_TEXT = 160;

function makeOptionId(): string {
  return `opt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function isPollClosed(poll: Doc<"polls">, now: number): boolean {
  if (!poll.isOpen) return true;
  if (poll.closesAt !== undefined && now > poll.closesAt) return true;
  return false;
}

// ─── CREATE POLL ────────────────────────────────────────────────

export const createPoll = mutation({
  args: {
    classId: v.id("classes"),
    question: v.string(),
    options: v.array(v.string()),
    allowMultiple: v.optional(v.boolean()),
    closesAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const role = await requireMembership(ctx, args.classId, user._id);
    if (role !== "teacher") throw new Error("Only teachers can create polls");

    const question = args.question.trim().slice(0, MAX_QUESTION);
    if (!question) throw new Error("Question is required");

    if (args.options.length < MIN_OPTIONS || args.options.length > MAX_OPTIONS) {
      throw new Error(`Poll needs ${MIN_OPTIONS}-${MAX_OPTIONS} options`);
    }
    const seen = new Set<string>();
    const options = args.options.map((raw) => {
      const text = raw.trim().slice(0, MAX_OPTION_TEXT);
      if (!text) throw new Error("Options cannot be empty");
      const key = text.toLowerCase();
      if (seen.has(key)) throw new Error("Options must be unique");
      seen.add(key);
      return { id: makeOptionId(), text, votes: 0 };
    });

    if (args.closesAt !== undefined && args.closesAt <= Date.now()) {
      throw new Error("Closing time must be in the future");
    }

    return await ctx.db.insert("polls", {
      classId: args.classId,
      authorId: user._id,
      question,
      options,
      allowMultiple: args.allowMultiple ?? false,
      isOpen: true,
      closesAt: args.closesAt,
      createdAt: Date.now(),
    });
  },
});

// ─── VOTE (or change / remove vote) ─────────────────────────────
// Single-choice polls: tapping an option votes, tapping it again
// removes the vote. Multiple-choice: any subset, may be empty.

export const vote = mutation({
  args: {
    pollId: v.id("polls"),
    optionIds: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const poll = await ctx.db.get(args.pollId);
    if (!poll) throw new Error("Poll not found");
    await requireMembership(ctx, poll.classId, user._id);

    if (isPollClosed(poll, Date.now())) {
      throw new Error("Poll is closed");
    }

    const validIds = new Set(poll.options.map((o) => o.id));
    const selection = [...new Set(args.optionIds)];
    if (selection.some((id) => !validIds.has(id))) {
      throw new Error("Invalid option");
    }
    if (!poll.allowMultiple && selection.length > 1) {
      throw new Error("Only one option can be selected");
    }

    const existing = await ctx.db
      .query("poll_votes")
      .withIndex("byPollAndUser", (q) =>
        q.eq("pollId", args.pollId).eq("userId", user._id)
      )
      .unique();
    const previous = new Set(existing?.optionIds ?? []);

    // Diff old vs new selections so we patch counts once, not per vote.
    const newOptions = poll.options.map((o) => {
      const inPrev = previous.has(o.id);
      const inNext = selection.includes(o.id);
      return { ...o, votes: o.votes + (inNext ? 1 : 0) - (inPrev ? 1 : 0) };
    });

    await ctx.db.patch(args.pollId, { options: newOptions });

    if (selection.length === 0) {
      if (existing) await ctx.db.delete(existing._id);
    } else if (existing) {
      await ctx.db.patch(existing._id, {
        optionIds: selection,
        votedAt: Date.now(),
      });
    } else {
      await ctx.db.insert("poll_votes", {
        pollId: args.pollId,
        userId: user._id,
        optionIds: selection,
        votedAt: Date.now(),
      });
    }
  },
});

// ─── CLOSE / REOPEN ─────────────────────────────────────────────

export const setPollOpen = mutation({
  args: { pollId: v.id("polls"), isOpen: v.boolean() },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const poll = await ctx.db.get(args.pollId);
    if (!poll) throw new Error("Poll not found");
    const role = await requireMembership(ctx, poll.classId, user._id);
    if (role !== "teacher") throw new Error("Only teachers can manage polls");

    // Reopening a poll whose close time already passed would leave it
    // stuck closed, so reopening clears any scheduled close time.
    await ctx.db.patch(args.pollId, {
      isOpen: args.isOpen,
      ...(args.isOpen ? { closesAt: undefined } : {}),
    });
  },
});

// ─── DELETE POLL ────────────────────────────────────────────────

export const deletePoll = mutation({
  args: { pollId: v.id("polls") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const poll = await ctx.db.get(args.pollId);
    if (!poll) throw new Error("Poll not found");
    const role = await requireMembership(ctx, poll.classId, user._id);
    if (role !== "teacher") throw new Error("Only teachers can delete polls");

    await ctx.db.delete(args.pollId);
    // Polls receive at most a few hundred votes per class session, so
    // a straightforward sweep is safely under the function IO budget.
    const votes = await ctx.db
      .query("poll_votes")
      .withIndex("byPollId", (q) => q.eq("pollId", args.pollId))
      .collect();
    for (const voteRow of votes) {
      await ctx.db.delete(voteRow._id);
    }
  },
});
