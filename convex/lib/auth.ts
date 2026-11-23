import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";

/**
 * Resolve the authenticated user, throwing if there is no session
 * or no matching `users` row (e.g. Clerk webhook has not synced yet).
 */
export async function requireUser(
  ctx: QueryCtx | MutationCtx
): Promise<Doc<"users">> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new Error("Unauthenticated");
  const user = await ctx.db
    .query("users")
    .withIndex("byExternalId", (q) => q.eq("externalId", identity.subject))
    .unique();
  if (!user) throw new Error("User not found");
  return user;
}

/**
 * Verify the user is a member of the class and return their role.
 */
export async function requireMembership(
  ctx: QueryCtx | MutationCtx,
  classId: Id<"classes">,
  userId: Id<"users">
): Promise<"teacher" | "student"> {
  const membership = await ctx.db
    .query("class_members")
    .withIndex("byClassAndUser", (q) =>
      q.eq("classId", classId).eq("userId", userId)
    )
    .unique();
  if (!membership) throw new Error("Not a member of this class");
  return membership.role;
}
