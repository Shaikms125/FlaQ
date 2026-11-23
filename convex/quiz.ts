import { action, mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { paginationOptsValidator } from "convex/server";

// ─── AI GENERATION (ZERO-MAINTENANCE MULTI-PROVIDER) ──────────────
// None of these require manual model updates when providers release new versions:
// 1. Google Gemini: Uses official rolling aliases (gemini-flash-lite-latest, gemini-flash-latest)
//    Google auto-points these to their newest stable free Flash model.
// 2. Groq: Dynamically queries Groq's /openai/v1/models endpoint to pick active chat models.
// 3. OpenRouter: Uses openrouter/free meta-router which maintains the free pool on their side.

const GEMINI_MODELS = [
  "gemini-flash-lite-latest",
  "gemini-flash-latest",
];

const OPENROUTER_MODELS = [
  "openrouter/free",
];

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRateLimitError(message: string) {
  const m = message.toLowerCase();
  return (
    m.includes("429") ||
    m.includes("rate-limited") ||
    m.includes("rate limited") ||
    m.includes("too many requests") ||
    m.includes("temporarily rate-limited") ||
    m.includes("resource_exhausted")
  );
}

function parseQuizJson(rawText: string) {
  let cleaned = rawText.trim();
  if (cleaned.startsWith("```json")) {
    cleaned = cleaned.replace(/^```json\s*/, "").replace(/\s*```$/, "");
  } else if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```\s*/, "").replace(/\s*```$/, "");
  }

  // Models sometimes wrap JSON in prose — extract the JSON object/array
  const jsonStart = Math.min(
    ...["{", "["].map((c) => {
      const i = cleaned.indexOf(c);
      return i === -1 ? Infinity : i;
    })
  );
  const jsonEndObj = cleaned.lastIndexOf("}");
  const jsonEndArr = cleaned.lastIndexOf("]");
  const jsonEnd = Math.max(jsonEndObj, jsonEndArr);
  if (jsonStart !== Infinity && jsonEnd > jsonStart) {
    cleaned = cleaned.slice(jsonStart, jsonEnd + 1);
  }

  let parsed: any;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error("Model returned invalid JSON.");
  }

  let result: {
    title: string;
    questions: {
      question: string;
      options: string[];
      answerIndex: number;
      explanation: string;
    }[];
  };

  if (parsed.title && Array.isArray(parsed.questions)) {
    result = parsed;
  } else if (Array.isArray(parsed)) {
    result = { title: "Generated Quiz", questions: parsed };
  } else {
    throw new Error("Invalid format. Expected { title, questions } or an array.");
  }

  for (const q of result.questions) {
    if (typeof q.answerIndex !== "number" || q.answerIndex < 0 || q.answerIndex >= q.options.length) {
      if ("answer" in q && typeof (q as any).answer === "string") {
        const idx = q.options.indexOf((q as any).answer);
        q.answerIndex = idx >= 0 ? idx : 0;
      } else {
        q.answerIndex = 0;
      }
    }
  }

  return result;
}

// ─── 1. GOOGLE GEMINI PROVIDER ──────────────────────────────────
async function callGemini(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userPrompt: string,
) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemPrompt }],
      },
      contents: [
        {
          role: "user",
          parts: [{ text: userPrompt }],
        },
      ],
      generationConfig: {
        temperature: 0.7,
        responseMimeType: "application/json",
      },
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Gemini (${model}) ${response.status}: ${body.slice(0, 300)}`);
  }

  const data = await response.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) {
    throw new Error(`Gemini (${model}) returned an empty candidate`);
  }
  return parseQuizJson(text);
}

// ─── 2. GROQ PROVIDER (DYNAMIC MODEL DISCOVERY) ────────────────
async function getActiveGroqModels(apiKey: string): Promise<string[]> {
  try {
    const res = await fetch("https://api.groq.com/openai/v1/models", {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (res.ok) {
      const data = await res.json();
      const active = (data?.data ?? [])
        .filter((m: any) => {
          const id = (m.id ?? "").toLowerCase();
          return (
            m.active !== false &&
            !id.includes("whisper") &&
            !id.includes("guard") &&
            !id.includes("embed") &&
            !id.includes("vision")
          );
        })
        // Sort newest models first based on Groq's creation timestamp
        .sort((a: any, b: any) => (b.created ?? 0) - (a.created ?? 0))
        .map((m: any) => m.id as string);

      if (active.length > 0) {
        return active;
      }
    }
  } catch (err) {
    console.warn("[AI] Groq dynamic model list fetch failed:", err);
  }
  return [];
}

async function callGroq(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userPrompt: string,
) {
  const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      temperature: 0.7,
      response_format: { type: "json_object" },
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Groq (${model}) ${response.status}: ${body.slice(0, 300)}`);
  }

  const data = await response.json();
  const text = data?.choices?.[0]?.message?.content;
  if (!text) {
    throw new Error(`Groq (${model}) returned an empty response`);
  }
  return parseQuizJson(text);
}

// ─── 3. OPENROUTER PROVIDER ─────────────────────────────────────
async function callOpenRouter(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userPrompt: string,
) {
  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer": "https://quiz-ai.app",
      "X-Title": "Quiz AI",
    },
    body: JSON.stringify({
      model,
      models: [model, "openrouter/free"],
      provider: {
        require_parameters: true, // Only route to models supporting json_object
      },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      temperature: 0.7,
      max_tokens: 4000,
      response_format: { type: "json_object" },
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`OpenRouter (${model}) ${response.status}: ${body.slice(0, 300)}`);
  }

  const data = await response.json();
  const text = data?.choices?.[0]?.message?.content;
  if (!text) {
    throw new Error(`OpenRouter (${model}) returned an empty response`);
  }
  return parseQuizJson(text);
}

export const generateQuiz = action({
  args: {
    prompt: v.string(),
    numOptions: v.optional(v.number()),
    numQuestions: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw new Error("Unauthenticated call to generateQuiz");
    }

    const geminiKey = process.env.GEMINI_API_KEY;
    const groqKey = process.env.GROQ_API_KEY;
    const openRouterKey = process.env.OPENROUTER_API_KEY;

    if (!geminiKey && !groqKey && !openRouterKey) {
      throw new Error(
        "No AI API keys configured. Please configure at least one of: GEMINI_API_KEY, GROQ_API_KEY, or OPENROUTER_API_KEY in Convex environment variables."
      );
    }

    const optionCount = args.numOptions ?? 4;
    const questionCount = args.numQuestions ?? 5;

    const systemPrompt = `You are an expert quiz generator. Generate a multiple-choice quiz based on the user's prompt.
Respond ONLY with a valid JSON object (no markdown fencing). The object must have:
- "title": string (a short, descriptive title for the quiz)
- "questions": array of exactly ${questionCount} question objects

Each question object must have exactly these keys:
- "question": string (the question text)
- "options": array of exactly ${optionCount} strings (the possible answers)
- "answerIndex": number (the 0-based index of the correct option in the options array)
- "explanation": string (a brief explanation of why the answer is correct)`;

    let lastError: Error | null = null;
    let rateLimitedCount = 0;

    // ── 1. Try Google Gemini (highest stability, dedicated free tier)
    if (geminiKey) {
      for (const model of GEMINI_MODELS) {
        try {
          const quiz = await callGemini(geminiKey, model, systemPrompt, args.prompt);
          console.log(`[AI] Quiz generated via Gemini (${model})`);
          return quiz;
        } catch (e) {
          lastError = e as Error;
          if (isRateLimitError(lastError.message)) rateLimitedCount++;
          console.warn(`[AI] Gemini ${model} failed, falling back:`, lastError.message);
          await sleep(500);
        }
      }
    }

    // ── 2. Try Groq (blazing fast, dynamic active chat model list)
    if (groqKey) {
      const groqModels = await getActiveGroqModels(groqKey);
      for (const model of groqModels) {
        try {
          const quiz = await callGroq(groqKey, model, systemPrompt, args.prompt);
          console.log(`[AI] Quiz generated via Groq (${model})`);
          return quiz;
        } catch (e) {
          lastError = e as Error;
          if (isRateLimitError(lastError.message)) rateLimitedCount++;
          console.warn(`[AI] Groq ${model} failed, falling back:`, lastError.message);
          await sleep(500);
        }
      }
    }

    // ── 3. Try OpenRouter (openrouter/free auto-router)
    if (openRouterKey) {
      for (const model of OPENROUTER_MODELS) {
        try {
          const quiz = await callOpenRouter(openRouterKey, model, systemPrompt, args.prompt);
          console.log(`[AI] Quiz generated via OpenRouter (${model})`);
          return quiz;
        } catch (e) {
          lastError = e as Error;
          if (isRateLimitError(lastError.message)) rateLimitedCount++;
          console.warn(`[AI] OpenRouter ${model} failed, falling back:`, lastError.message);
          await sleep(500);
        }
      }
    }

    if (rateLimitedCount > 0) {
      throw new Error(
        "All configured AI providers are currently rate-limited or busy. Please wait ~30 seconds and try again."
      );
    }

    throw new Error(
      "All AI providers failed to generate quiz. Last error: " + (lastError?.message ?? "unknown")
    );
  },
});

// ─── SAVE QUIZ ──────────────────────────────────────────────────
// Inserts quiz metadata, then questions with embedded options

export const saveQuiz = mutation({
  args: {
    prompt: v.optional(v.string()),
    title: v.string(),
    description: v.optional(v.string()),
    isPublic: v.optional(v.boolean()),
    isPublished: v.optional(v.boolean()),
    timeLimitSeconds: v.optional(v.number()),
    allowUnlimitedAttempts: v.optional(v.boolean()),
    availableFrom: v.optional(v.number()),
    availableTo: v.optional(v.number()),
    classId: v.optional(v.id("classes")),
    questions: v.array(
      v.object({
        question: v.string(),
        options: v.array(v.string()),
        answerIndex: v.number(),
        explanation: v.optional(v.string()),
      })
    ),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw new Error("Unauthenticated call to saveQuiz");
    }

    const user = await ctx.db
      .query("users")
      .withIndex("byExternalId", (q) => q.eq("externalId", identity.subject))
      .unique();

    if (!user) {
      throw new Error("User not found");
    }

    // Generate a unique 6-character access code
    const accessCode = Math.random().toString(36).substring(2, 8).toUpperCase();

    const quizId = await ctx.db.insert("quizzes", {
      userId: user._id,
      prompt: args.prompt,
      title: args.title,
      description: args.description,
      isPublished: args.isPublished ?? false,
      isPublic: args.isPublic ?? false,
      allowUnlimitedAttempts: args.allowUnlimitedAttempts ?? false,
      timeLimitSeconds: args.timeLimitSeconds,
      availableFrom: args.availableFrom,
      availableTo: args.availableTo,
      classId: args.classId,
      accessCode,
      createdAt: Date.now(),
    });

    // Insert each question with options embedded
    for (let i = 0; i < args.questions.length; i++) {
      const q = args.questions[i];

      await ctx.db.insert("questions", {
        quizId,
        question: q.question,
        explanation: q.explanation ?? "",
        answer: q.answerIndex,
        orderIndex: i,
        options: q.options.map((text, optIdx) => ({
          text,
          isCorrect: optIdx === q.answerIndex,
        })),
      });
    }

    return { quizId, accessCode };
  }
});

// ─── GET QUIZZES (paginated) ────────────────────────────────────

export const getQuizzes = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      return { page: [], isDone: true, continueCursor: "" };
    }

    const user = await ctx.db
      .query("users")
      .withIndex("byExternalId", (q) => q.eq("externalId", identity.subject))
      .unique();

    if (!user) {
      return { page: [], isDone: true, continueCursor: "" };
    }

    const quizzes = await ctx.db
      .query("quizzes")
      .withIndex("byUserId", (q) => q.eq("userId", user._id))
      .order("desc")
      .paginate(args.paginationOpts);

    // Enrich with counts
    const page = await Promise.all(
      quizzes.page.map(async (quiz) => {
        const questions = await ctx.db
          .query("questions")
          .withIndex("byQuizId", (q) => q.eq("quizId", quiz._id))
          .collect();

        const attempts = await ctx.db
          .query("quiz_attempts")
          .withIndex("byQuizId", (q) => q.eq("quizId", quiz._id))
          .collect();

        return {
          ...quiz,
          questionCount: questions.length,
          attemptCount: attempts.length,
        };
      })
    );

    return { ...quizzes, page };
  }
});

// ─── GET SINGLE QUIZ WITH QUESTIONS ─────────────────────────────

export const getQuizWithQuestions = query({
  args: { quizId: v.id("quizzes") },
  handler: async (ctx, args) => {
    const quiz = await ctx.db.get(args.quizId);
    if (!quiz) return null;

    const questions = await ctx.db
      .query("questions")
      .withIndex("byQuizId", (q) => q.eq("quizId", args.quizId))
      .collect();

    // Sort by orderIndex
    questions.sort((a, b) => a.orderIndex - b.orderIndex);

    return {
      ...quiz,
      questions,
    };
  }
});

// ─── UPDATE QUIZ METADATA ───────────────────────────────────────

export const updateQuiz = mutation({
  args: {
    quizId: v.id("quizzes"),
    title: v.optional(v.string()),
    description: v.optional(v.string()),
    isPublished: v.optional(v.boolean()),
    isPublic: v.optional(v.boolean()),
    timeLimitSeconds: v.optional(v.number()),
    availableFrom: v.optional(v.number()),
    availableTo: v.optional(v.number()),
    allowUnlimitedAttempts: v.optional(v.boolean()),
    maxAttempts: v.optional(v.number()),
    classId: v.optional(v.id("classes")),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw new Error("Unauthenticated");
    }

    const user = await ctx.db
      .query("users")
      .withIndex("byExternalId", (q) => q.eq("externalId", identity.subject))
      .unique();
      
    if (!user) {
      throw new Error("User not found");
    }

    const quiz = await ctx.db.get(args.quizId);
    if (!quiz || quiz.userId !== user._id) {
      throw new Error("Unauthorized");
    }

    const { quizId, ...updates } = args;

    // Remove undefined values so we only patch what's provided
    const cleanUpdates = Object.fromEntries(
      Object.entries(updates).filter(([, v]) => v !== undefined)
    );

    if (Object.keys(cleanUpdates).length > 0) {
      await ctx.db.patch(quizId, cleanUpdates);
    }
  }
});

// ─── DELETE QUIZ (cascade) ──────────────────────────────────────

export const deleteQuiz = mutation({
  args: { quizId: v.id("quizzes") },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw new Error("Unauthenticated");
    }

    const user = await ctx.db
      .query("users")
      .withIndex("byExternalId", (q) => q.eq("externalId", identity.subject))
      .unique();

    if (!user) {
      throw new Error("User not found");
    }

    const quiz = await ctx.db.get(args.quizId);
    if (!quiz || quiz.userId !== user._id) {
      throw new Error("Unauthorized");
    }

    // Delete all questions (options are embedded, no separate deletion needed)
    const questions = await ctx.db
      .query("questions")
      .withIndex("byQuizId", (q) => q.eq("quizId", args.quizId))
      .collect();

    for (const question of questions) {
      await ctx.db.delete(question._id);
    }

    // Delete all attempts for this quiz
    const attempts = await ctx.db
      .query("quiz_attempts")
      .withIndex("byQuizId", (q) => q.eq("quizId", args.quizId))
      .collect();

    for (const attempt of attempts) {
      await ctx.db.delete(attempt._id);
    }

    // Finally delete the quiz itself
    await ctx.db.delete(args.quizId);
  }
});

// ─── GET PUBLIC QUIZ BY ACCESS CODE ─────────────────────────────
// No auth required — strips isCorrect from options to prevent cheating

export const getPublicQuizByAccessCode = query({
  args: { accessCode: v.string() },
  handler: async (ctx, args) => {
    const quiz = await ctx.db
      .query("quizzes")
      .withIndex("byAccessCode", (q) => q.eq("accessCode", args.accessCode))
      .unique();

    if (!quiz) return null;

    let isCreator = false;
    const identity = await ctx.auth.getUserIdentity();
    if (identity) {
      const user = await ctx.db
        .query("users")
        .withIndex("byExternalId", (q) => q.eq("externalId", identity.subject))
        .unique();
      if (user && user._id === quiz.userId) {
        isCreator = true;
      }
    }

    if (!quiz.isPublic && !isCreator) {
      // If quiz is not public, check if user is a member of the linked class
      if (quiz.classId && identity) {
        const user = await ctx.db
          .query("users")
          .withIndex("byExternalId", (q) => q.eq("externalId", identity.subject))
          .unique();
        if (user) {
          const membership = await ctx.db
            .query("class_members")
            .withIndex("byClassAndUser", (q) => 
              q.eq("classId", quiz.classId!).eq("userId", user._id)
            )
            .unique();
          if (!membership) return null;
        } else {
          return null;
        }
      } else {
        return null;
      }
    }

    // Check availability window
    const now = Date.now();
    if (!isCreator) {
      if (quiz.availableFrom && now < quiz.availableFrom) {
        return {
          _id: quiz._id,
          title: quiz.title,
          description: quiz.description,
          status: "not-yet" as const,
          availableFrom: quiz.availableFrom,
          availableTo: quiz.availableTo,
          timeLimitSeconds: quiz.timeLimitSeconds,
          allowUnlimitedAttempts: quiz.allowUnlimitedAttempts,
          accessCode: quiz.accessCode,
          questionCount: 0,
          questions: [],
          isCreator,
        };
      }
      if (quiz.availableTo && now > quiz.availableTo) {
        return {
          _id: quiz._id,
          title: quiz.title,
          description: quiz.description,
          status: "expired" as const,
          availableFrom: quiz.availableFrom,
          availableTo: quiz.availableTo,
          timeLimitSeconds: quiz.timeLimitSeconds,
          allowUnlimitedAttempts: quiz.allowUnlimitedAttempts,
          accessCode: quiz.accessCode,
          questionCount: 0,
          questions: [],
          isCreator,
        };
      }
    }

    const questions = await ctx.db
      .query("questions")
      .withIndex("byQuizId", (q) => q.eq("quizId", quiz._id))
      .collect();

    questions.sort((a, b) => a.orderIndex - b.orderIndex);

    // Strip isCorrect from options — quiz takers should not see correct answers
    const safeQuestions = questions.map((q) => ({
      _id: q._id,
      quizId: q.quizId,
      question: q.question,
      orderIndex: q.orderIndex,
      options: q.options.map((opt) => ({ text: opt.text })),
    }));

    return {
      _id: quiz._id,
      title: quiz.title,
      description: quiz.description,
      status: "available" as const,
      availableFrom: quiz.availableFrom,
      availableTo: quiz.availableTo,
      timeLimitSeconds: quiz.timeLimitSeconds,
      allowUnlimitedAttempts: quiz.allowUnlimitedAttempts,
      accessCode: quiz.accessCode,
      questionCount: questions.length,
      questions: safeQuestions,
      isCreator,
    };
  },
});

// ─── SCORE QUIZ (no auth required) ──────────────────────────────
// Accepts answers and returns score without persisting — used for
// immediate score display when allowUnlimitedAttempts is true

export const scoreQuiz = query({
  args: {
    quizId: v.id("quizzes"),
    answers: v.array(
      v.object({
        questionId: v.id("questions"),
        selectedOptionIndex: v.number(),
      })
    ),
  },
  handler: async (ctx, args) => {
    const questions = await ctx.db
      .query("questions")
      .withIndex("byQuizId", (q) => q.eq("quizId", args.quizId))
      .collect();

    const questionMap = new Map(questions.map((q) => [q._id.toString(), q]));

    let correctCount = 0;
    const enrichedAnswers = args.answers.map((ans) => {
      const question = questionMap.get(ans.questionId.toString());
      const isCorrect = question ? question.answer === ans.selectedOptionIndex : false;
      if (isCorrect) correctCount++;
      return {
        questionId: ans.questionId,
        selectedOptionIndex: ans.selectedOptionIndex,
        isCorrect,
        correctOptionIndex: question?.answer, // EXPOSE THE RIGHT ANSWER!
      };
    });

    const totalQuestions = questions.length;
    const percentage = totalQuestions > 0
      ? Math.round((correctCount / totalQuestions) * 100)
      : 0;

    return {
      score: correctCount,
      total: totalQuestions,
      percentage,
      answers: enrichedAnswers,
    };
  },
});

// ─── UPDATE QUESTION ────────────────────────────────────────────

export const updateQuestion = mutation({
  args: {
    questionId: v.id("questions"),
    question: v.optional(v.string()),
    explanation: v.optional(v.string()),
    answer: v.optional(v.number()),
    options: v.optional(
      v.array(
        v.object({
          text: v.string(),
          isCorrect: v.boolean(),
        })
      )
    ),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Unauthenticated");

    const user = await ctx.db
      .query("users")
      .withIndex("byExternalId", (q) => q.eq("externalId", identity.subject))
      .unique();
    if (!user) throw new Error("User not found");

    const existingQuestion = await ctx.db.get(args.questionId);
    if (!existingQuestion) throw new Error("Question not found");

    // Verify ownership via quiz
    const quiz = await ctx.db.get(existingQuestion.quizId);
    if (!quiz || quiz.userId !== user._id) throw new Error("Unauthorized");

    const { questionId, ...updates } = args;
    const cleanUpdates = Object.fromEntries(
      Object.entries(updates).filter(([, v]) => v !== undefined)
    );

    if (Object.keys(cleanUpdates).length > 0) {
      await ctx.db.patch(questionId, cleanUpdates);
    }
  },
});

// ─── DELETE QUESTION ────────────────────────────────────────────

export const deleteQuestion = mutation({
  args: { questionId: v.id("questions") },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Unauthenticated");

    const user = await ctx.db
      .query("users")
      .withIndex("byExternalId", (q) => q.eq("externalId", identity.subject))
      .unique();
    if (!user) throw new Error("User not found");

    const question = await ctx.db.get(args.questionId);
    if (!question) throw new Error("Question not found");

    const quiz = await ctx.db.get(question.quizId);
    if (!quiz || quiz.userId !== user._id) throw new Error("Unauthorized");

    await ctx.db.delete(args.questionId);
  },
});

// ─── ADD QUESTION ───────────────────────────────────────────────

export const addQuestion = mutation({
  args: {
    quizId: v.id("quizzes"),
    question: v.string(),
    explanation: v.string(),
    answer: v.number(),
    options: v.array(
      v.object({
        text: v.string(),
        isCorrect: v.boolean(),
      })
    ),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Unauthenticated");

    const user = await ctx.db
      .query("users")
      .withIndex("byExternalId", (q) => q.eq("externalId", identity.subject))
      .unique();
    if (!user) throw new Error("User not found");

    const quiz = await ctx.db.get(args.quizId);
    if (!quiz || quiz.userId !== user._id) throw new Error("Unauthorized");

    // Get the next orderIndex
    const existingQuestions = await ctx.db
      .query("questions")
      .withIndex("byQuizId", (q) => q.eq("quizId", args.quizId))
      .collect();

    const maxOrder = existingQuestions.length > 0
      ? Math.max(...existingQuestions.map((q) => q.orderIndex))
      : -1;

    const questionId = await ctx.db.insert("questions", {
      quizId: args.quizId,
      question: args.question,
      explanation: args.explanation,
      answer: args.answer,
      orderIndex: maxOrder + 1,
      options: args.options,
    });

    return questionId;
  },
});

// ─── GET QUIZ ATTEMPTS WITH USER DETAILS (creator view) ─────────

export const getQuizAttemptsWithUsers = query({
  args: { quizId: v.id("quizzes") },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return [];

    const user = await ctx.db
      .query("users")
      .withIndex("byExternalId", (q) => q.eq("externalId", identity.subject))
      .unique();
    if (!user) return [];

    // Verify the user owns this quiz
    const quiz = await ctx.db.get(args.quizId);
    if (!quiz || quiz.userId !== user._id) return [];

    const attempts = await ctx.db
      .query("quiz_attempts")
      .withIndex("byQuizId", (q) => q.eq("quizId", args.quizId))
      .order("desc")
      .collect();

    // Enrich with user details
    const enriched = await Promise.all(
      attempts.map(async (attempt) => {
        const student = await ctx.db.get(attempt.studentId);
        return {
          ...attempt,
          studentName: student?.name ?? "Unknown",
          studentEmail: student?.email ?? "",
        };
      })
    );

    return enriched;
  },
});

