import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({

  // ─── USERS ────────────────────────────────────────────────────
  users: defineTable({
    externalId: v.string(),
    name: v.string(),
    email: v.string(),
    imageUrl: v.optional(v.string()),
    // Account type — NOT class role. A user can be teacher in one class
    // and student in another. Class-level role lives in class_members.
    accountType: v.union(
      v.literal("personal"),       // normal signup — can create/join classes freely
      v.literal("institutional"),  // university/org account — admin controls features
      v.literal("admin")          // platform superadmin
    ),
    isActive: v.optional(v.boolean()),
    createdAt: v.number(),
  })
    .index("byExternalId", ["externalId"])
    .index("byAccountType", ["accountType"]),

  // ─── CLASSES ──────────────────────────────────────────────────
  classes: defineTable({
    ownerId: v.id("users"),
    name: v.string(),
    description: v.optional(v.string()),
    inviteCode: v.string(),
    isInstitutional: v.boolean(),
    allowedDomain: v.optional(v.string()),  // e.g. "@university.edu"
    isArchived: v.boolean(),
    // Stream participation settings (teacher-controlled):
    // studentsCanPost — students may create posts (default: false)
    // studentsCanComment — students may comment on posts (default: true)
    studentsCanPost: v.optional(v.boolean()),
    studentsCanComment: v.optional(v.boolean()),
    createdAt: v.number(),
  })
    .index("byOwnerId", ["ownerId"])
    .index("byInviteCode", ["inviteCode"]),

  // ─── CLASS MEMBERS ────────────────────────────────────────────
  // Role lives HERE — same person can be teacher in one class
  // and student in another, just like Google Classroom.
  class_members: defineTable({
    classId: v.id("classes"),
    userId: v.id("users"),
    role: v.union(
      v.literal("teacher"),   // created the class or added as co-teacher
      v.literal("student")    // joined via invite code
    ),
    joinedAt: v.number(),
  })
    .index("byClassId", ["classId"])
    .index("byUserId", ["userId"])
    .index("byClassAndUser", ["classId", "userId"]),

  // ─── QUIZZES ──────────────────────────────────────────────────
  quizzes: defineTable({
    userId: v.id("users"),
    classId: v.optional(v.id("classes")),
    prompt: v.optional(v.string()),          // optional — manual quizzes have no prompt
    title: v.string(),
    description: v.optional(v.string()),
    timeLimitSeconds: v.optional(v.number()),
    availableFrom: v.optional(v.number()),
    availableTo: v.optional(v.number()),
    allowUnlimitedAttempts: v.boolean(),
    maxAttempts: v.optional(v.number()),
    isPublished: v.boolean(),
    isPublic: v.boolean(),
    accessCode: v.string(),
    // accessLink removed — we only use accessCode now
    createdAt: v.number(),
  })
    .index("byUserId", ["userId"])
    .index("byClassId", ["classId"])
    .index("byAccessCode", ["accessCode"])
    .index("byClassAndCreated", ["classId", "createdAt"])
    .index("byClassAndPublished", ["classId", "isPublished", "createdAt"]),

  // ─── QUESTIONS ────────────────────────────────────────────────
  // Options embedded as array — no separate options table needed
  questions: defineTable({
    quizId: v.id("quizzes"),
    question: v.string(),
    explanation: v.string(),
    answer: v.number(),            // 0-based index into the options array
    orderIndex: v.number(),
    options: v.array(
      v.object({
        text: v.string(),
        isCorrect: v.boolean(),
      })
    ),
  })
    .index("byQuizId", ["quizId"]),

  // ─── WHITEBOARDS ──────────────────────────────────────────────
  whiteboards: defineTable({
    classId: v.id("classes"),
    title: v.string(),
    createdBy: v.id("users"),
    isLocked: v.boolean(),          // teacher lock — students become view-only
    // Stored counter so the boards grid never scans board_elements.
    // Optional: boards created before the counter heal on first write.
    elementCount: v.optional(v.number()),
    background: v.union(
      v.literal("plain"),
      v.literal("dots"),
      v.literal("grid"),
      v.literal("lines")
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("byClassId", ["classId"]),

  // ─── BOARD ELEMENTS ───────────────────────────────────────────
  // One table for all shape types; per-type fields are optional and
  // validated in mutations. clientId dedupes optimistic client inserts.
  board_elements: defineTable({
    boardId: v.id("whiteboards"),
    clientId: v.string(),
    type: v.union(
      v.literal("stroke"),
      v.literal("line"),
      v.literal("arrow"),
      v.literal("rect"),
      v.literal("ellipse"),
      v.literal("text"),
      v.literal("sticky")
    ),
    createdBy: v.id("users"),
    createdAt: v.number(),
    color: v.string(),
    strokeWidth: v.number(),
    opacity: v.number(),
    points: v.optional(v.array(v.number())),  // stroke: flat [x0,y0,x1,y1,...]
    x: v.optional(v.number()),
    y: v.optional(v.number()),
    w: v.optional(v.number()),
    h: v.optional(v.number()),
    x2: v.optional(v.number()),               // line/arrow end
    y2: v.optional(v.number()),
    text: v.optional(v.string()),
    fontSize: v.optional(v.number()),
  })
    .index("byBoardId", ["boardId"])
    .index("byBoardAndClient", ["boardId", "clientId"]),

  // ─── BOARD PRESENCE ───────────────────────────────────────────
  // Ephemeral rows: cursors, cameras, in-flight strokes, laser pointer.
  // Clients throttle writes (~100ms); stale rows filtered by lastSeen.
  board_presence: defineTable({
    boardId: v.id("whiteboards"),
    userId: v.id("users"),
    name: v.string(),
    imageUrl: v.optional(v.string()),
    color: v.string(),
    role: v.union(v.literal("teacher"), v.literal("student")),
    tool: v.string(),
    cursor: v.optional(v.union(v.null(), v.object({ x: v.number(), y: v.number() }))),
    camera: v.optional(v.union(v.null(), v.object({ x: v.number(), y: v.number(), zoom: v.number() }))),
    liveStroke: v.optional(v.union(v.null(), v.object({
      points: v.array(v.number()),
      color: v.string(),
      strokeWidth: v.number(),
      opacity: v.number(),
    }))),
    laser: v.optional(v.union(v.null(), v.object({ x: v.number(), y: v.number() }))),
    lastSeen: v.number(),
  })
    .index("byBoardId", ["boardId"])
    .index("byBoardAndUser", ["boardId", "userId"]),

  // ─── QUIZ ATTEMPTS ────────────────────────────────────────────
  // Answers embedded — no separate attempt_answers table
  quiz_attempts: defineTable({
    quizId: v.id("quizzes"),
    studentId: v.id("users"),
    isPractice: v.boolean(),
    score: v.number(),
    percentage: v.number(),
    startedAt: v.number(),
    submittedAt: v.optional(v.number()),
    answers: v.array(
      v.object({
        questionId: v.id("questions"),
        selectedOptionIndex: v.number(),   // 0-based index of the selected option
        isCorrect: v.boolean(),
        correctOptionIndex: v.optional(v.number()),
      })
    ),
  })
    .index("byStudentId", ["studentId"])
    .index("byQuizId", ["quizId"])
    .index("byStudentAndQuiz", ["studentId", "quizId"]),

  // ─── CLASS STREAM POSTS ────────────────────────────────────────
  posts: defineTable({
    classId: v.id("classes"),
    authorId: v.id("users"),
    title: v.string(),           // "" when the post has no title
    body: v.string(),            // may be "" when only attachments
    attachments: v.array(
      v.object({
        storageId: v.id("_storage"),
        name: v.string(),
        contentType: v.string(),
        size: v.number(),
      })
    ),
    isPinned: v.boolean(),
    commentCount: v.number(),    // denormalized — stream lists never scan comments
    editedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("byClassAndCreated", ["classId", "createdAt"])
    .index("byClassAndPinned", ["classId", "isPinned"])
    .index("byAuthor", ["authorId"]),

  // ─── POST COMMENTS ─────────────────────────────────────────────
  post_comments: defineTable({
    postId: v.id("posts"),
    authorId: v.id("users"),
    body: v.string(),
    createdAt: v.number(),
  })
    .index("byPostAndCreated", ["postId", "createdAt"]),

  // ─── CLASS POLLS (messaging-app style) ─────────────────────────
  // Option vote counts are denormalized into the poll doc so the
  // stream never scans poll_votes to render results.
  polls: defineTable({
    classId: v.id("classes"),
    authorId: v.id("users"),
    question: v.string(),
    options: v.array(
      v.object({
        id: v.string(),        // stable option id clients vote on
        text: v.string(),
        votes: v.number(),
      })
    ),
    allowMultiple: v.boolean(),
    isOpen: v.boolean(),
    closesAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("byClassAndCreated", ["classId", "createdAt"]),

  poll_votes: defineTable({
    pollId: v.id("polls"),
    userId: v.id("users"),
    optionIds: v.array(v.string()),
    votedAt: v.number(),
  })
    .index("byPollAndUser", ["pollId", "userId"])
    .index("byPollId", ["pollId"]),

});
