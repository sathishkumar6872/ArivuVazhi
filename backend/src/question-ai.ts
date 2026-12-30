import { z } from "zod";
import { completeChatGptResponse } from "./chatgpt-auth.js";
import { completeGemini } from "./gemini-settings.js";
import { config } from "./config.js";
import { HttpError, nid } from "./http.js";
import { assertAiBudgetAvailable, estimateAiInr } from "./ai-budget.js";
import { aiUsageFields, withAiUsage } from "./ai-usage.js";
import { AiUsage, AppConfig, Exam, PracticeSession, Question, QuestionSeen, Subject, Topic, User } from "./models.js";
import { stemKey } from "./governance.js";
import { getOpenAiSettings } from "./openai-settings.js";
import { batchSizes, knownLevel, planBankTopUp, type BankSlot } from "./practice-speed.js";
import { isTamilLanguageSubject, withWesternDigits } from "./digits.js";

const AI_TIMEOUT_MS = 55_000;
/** Live practice (a student is waiting) writes questions in parallel batches of this size. */
export const LIVE_BATCH_SIZE = 4;
/** Reasoning effort for writing practice questions (ChatGPT provider). */
export const GENERATION_EFFORT = (process.env.QUESTION_GENERATION_EFFORT || "low") as "minimal" | "low" | "medium" | "high";

async function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new HttpError(504, `${label} timed out. Try again.`, "AI_TIMEOUT")), AI_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const generatedQuestionSchema = z.object({
  stem: z.string().min(8).max(800),
  // AI sometimes returns options as {"A": "...", ...} or ["...", ...]: normalise to [{ key, text }].
  options: z.preprocess(
    (value) => {
      if (Array.isArray(value)) return value.map((item, index) => (typeof item === "string" ? { key: "ABCD"[index], text: item } : item));
      if (value && typeof value === "object") return Object.entries(value as Record<string, unknown>).map(([key, text]) => ({ key: key.trim().toUpperCase(), text }));
      return value;
    },
    z.array(z.object({ key: z.enum(["A", "B", "C", "D"]), text: z.string().min(1).max(280) })).length(4),
  ),
  correctKey: z.enum(["A", "B", "C", "D"]),
  explanation: z.string().min(8).max(1200),
  // Informational only (a question always gets the requested level). A label in another
  // language ("எளிது") must not throw away an otherwise good question.
  difficulty: z.preprocess(knownLevel, z.enum(["easy", "medium", "hard"]).optional()),
});

export type GeneratedMcq = z.infer<typeof generatedQuestionSchema>;

function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = (fenced?.[1] || text).trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("AI did not return JSON questions.");
  return JSON.parse(raw.slice(start, end + 1));
}

async function resolveProvider(): Promise<"chatgpt" | "gemini" | "openai" | "local"> {
  const settings = await AppConfig.findOne({ id: "app" }).lean();
  const chatgptOn = settings?.chatgptEnabled ?? settings?.aiProvider === "chatgpt";
  const geminiOn = settings?.geminiEnabled ?? settings?.aiProvider === "gemini";
  let provider = (settings?.aiProvider || "local") as "chatgpt" | "gemini" | "openai" | "local" | "ollama";
  if (provider === "chatgpt" && !chatgptOn) provider = geminiOn ? "gemini" : "local";
  if (provider === "gemini" && !geminiOn) provider = chatgptOn ? "chatgpt" : "local";
  if (provider === "ollama") return "local";
  return provider;
}

async function completeRaw(
  system: string,
  user: string,
  provider: "chatgpt" | "gemini" | "openai" | "local",
  reasoningEffort?: "minimal" | "low" | "medium" | "high",
) {
  if (provider === "chatgpt") {
    const openai = await getOpenAiSettings();
    const request = { model: openai.model || "gpt-5-mini", instructions: system, input: [{ role: "user" as const, content: user }] };
    const result = await completeChatGptResponse({ ...request, reasoningEffort }).catch((error) => {
      // A model chosen in Admin may not take this effort setting: retry once with its default.
      if (reasoningEffort && /reasoning|unsupported/i.test(error instanceof Error ? error.message : "")) return completeChatGptResponse(request);
      throw error;
    });
    return result.text || "";
  }
  if (provider === "gemini") {
    return (await completeGemini({ system, user })) || "";
  }
  if (provider === "openai") {
    const openai = await getOpenAiSettings();
    if (!openai.apiKey) throw new Error("OpenAI API key not configured.");
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${openai.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: openai.model || config.openaiModel,
        temperature: 0.35,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
      throw new Error(payload.error?.message || `OpenAI returned ${response.status}`);
    }
    const payload = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return payload.choices?.[0]?.message?.content || "";
  }
  throw new HttpError(503, "Enable ChatGPT or Gemini in AI providers to generate practice questions.", "AI_UNAVAILABLE");
}

function normalizeOptions(item: GeneratedMcq): GeneratedMcq {
  const keys = ["A", "B", "C", "D"] as const;
  const byKey = new Map(item.options.map((option) => [option.key, option.text.trim()]));
  const options = keys.map((key) => ({ key, text: byKey.get(key) || "" }));
  if (options.some((option) => !option.text)) {
    throw new Error("AI returned incomplete options.");
  }
  if (!keys.includes(item.correctKey)) {
    throw new Error("AI returned an invalid correct key.");
  }
  return {
    ...item,
    stem: item.stem.trim(),
    explanation: item.explanation.trim(),
    options,
  };
}

/** What each level means, so the model makes easy, medium and hard genuinely different. */
const DIFFICULTY_RUBRIC: Record<"easy" | "medium" | "hard", string> = {
  easy: "direct recall of one well-known fact (a name, article, date or definition); one short sentence; distractors clearly different.",
  medium: "understanding or applying a concept, or linking two facts; distractors are plausible and from the same area.",
  hard: "multi-step reasoning or statement-based items (e.g. \"Which of the statements are correct? 1, 2, 3\" with answers like \"1 and 3 only\"), less-known specifics, or match-the-following; distractors are close and need careful elimination.",
};

type McqRequest = {
  examName: string;
  examCode: string;
  authority: string;
  subjectName: string;
  topicName: string;
  language: "en" | "ta";
  difficulty: "easy" | "medium" | "hard";
  count: number;
  /** Stems the student has already seen; the model is asked not to repeat them. */
  avoidStems?: string[];
  /**
   * While a student waits: write in parallel batches of at most this many questions.
   * Smaller batches finish sooner (7 at once ≈ 17–30 s, 4 at once ≈ 10–21 s).
   */
  batchSize?: number;
};

export async function generateMcqBundle(input: McqRequest): Promise<{ questions: GeneratedMcq[]; provider: string }> {
  await assertAiBudgetAvailable("practice generation");
  if (process.env.AI_FAKE_QUESTIONS === "1" && !config.isProd) return fakeBundle(input);
  const provider = await resolveProvider();
  if (provider === "local") {
    throw new HttpError(503, "Enable ChatGPT or Gemini in AI providers to generate practice questions.", "AI_UNAVAILABLE");
  }
  const sizes = batchSizes(Math.min(25, Math.max(1, input.count)), input.batchSize);
  if (sizes.length === 1) return { questions: await writeMcqs(input, provider, sizes[0]), provider };
  // One batch failing (timeout, bad JSON) must not throw away the others.
  const results = await Promise.allSettled(sizes.map((size, index) => writeMcqs(input, provider, size, { index, total: sizes.length })));
  const questions = results.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
  if (!questions.length) throw (results.find((result) => result.status === "rejected") as PromiseRejectedResult).reason;
  return { questions, provider };
}

async function writeMcqs(
  input: McqRequest,
  provider: "chatgpt" | "gemini" | "openai",
  count: number,
  part?: { index: number; total: number },
): Promise<GeneratedMcq[]> {
  const levelLine = DIFFICULTY_RUBRIC[input.difficulty];
  const languageLine =
    input.language === "ta"
      ? `Write every stem, option, and explanation in Tamil script (தமிழ்).${
          isTamilLanguageSubject({ name: input.subjectName }) ? "" : " Write numbers with digits 0-9 (never Tamil digits like ௧ ௨ ௩)."
        }`
      : "Write every stem, option, and explanation in clear English.";
  const system = `You are ArivuVazhi, a government-exam question writer for Tamil Nadu / Indian competitive exams.
Return ONLY valid JSON. No markdown outside JSON.
Create original MCQs — never copy copyrighted PYQ wording verbatim.
Each question must have exactly 4 options with keys A,B,C,D and one correctKey.
Explanations must briefly say why the correct option is right.
Stay inside the given exam syllabus topic. Prefer factual, checkable items.
Every question in this request must be at the "${input.difficulty}" level: ${levelLine}
${languageLine}`;
  const user = `Exam: ${input.examName} (${input.examCode}) · Authority: ${input.authority}
Subject: ${input.subjectName}
Topic: ${input.topicName}
Difficulty: ${input.difficulty} — ${levelLine}
Count: ${count}${
  part
    ? `
This is batch ${part.index + 1} of ${part.total}, written at the same time as the others. To avoid overlap, take your facts from part ${part.index + 1} of ${part.total} of this topic (split the topic's syllabus into ${part.total} roughly equal parts in their usual order).`
    : ""
}
${
  input.avoidStems?.length
    ? `\nThe student has already practised these. Do NOT repeat or lightly reword them; ask about different facts:\n${input.avoidStems
        .slice(0, 30)
        .map((stem) => `- ${stem.slice(0, 120)}`)
        .join("\n")}\n`
    : ""
}
JSON shape:
{"questions":[{"stem":"...","options":[{"key":"A","text":"..."},{"key":"B","text":"..."},{"key":"C","text":"..."},{"key":"D","text":"..."}],"correctKey":"A","explanation":"...","difficulty":"${input.difficulty}"}]}`;

  // Writing questions needs little deliberation (a separate AI pass checks every answer);
  // the model's default thinking made Hard sets run past the time limit.
  const raw = await withTimeout(completeRaw(system, user, provider, GENERATION_EFFORT), "Question generation");
  return usableQuestions(extractJson(raw), count);
}

/**
 * Validate generated questions one by one: a single bad item (too-long explanation,
 * missing option…) is dropped instead of failing the whole batch.
 */
function usableQuestions(payload: unknown, count: number): GeneratedMcq[] {
  const items = z.object({ questions: z.array(z.unknown()) }).safeParse(payload);
  if (!items.success) throw new HttpError(502, "AI did not return a questions list. Try again.", "AI_EMPTY");
  const questions: GeneratedMcq[] = [];
  let firstProblem = "";
  for (const item of items.data.questions) {
    if (questions.length >= count) break;
    const parsed = generatedQuestionSchema.safeParse(item);
    if (!parsed.success) {
      firstProblem ||= parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
      continue;
    }
    try {
      questions.push(normalizeOptions(parsed.data));
    } catch (error) {
      firstProblem ||= error instanceof Error ? error.message : "invalid question";
    }
  }
  if (firstProblem) {
    console.warn(`Question generation: dropped ${items.data.questions.length - questions.length} invalid item(s). First problem: ${firstProblem}`);
  }
  if (!questions.length) {
    throw new HttpError(502, "AI returned no usable questions. Try again.", "AI_EMPTY");
  }
  return questions;
}

/**
 * Local verification only (AI_FAKE_QUESTIONS=1, never in production): deterministic
 * questions without calling a provider. It deliberately echoes one already-seen stem
 * so the duplicate filter can be exercised.
 */
async function fakeBundle(input: { topicName: string; count: number; avoidStems?: string[] }) {
  await new Promise((resolve) => setTimeout(resolve, 200));
  const count = Math.min(25, Math.max(1, input.count));
  const questions: GeneratedMcq[] = Array.from({ length: count }, (_, index) => ({
    stem: index === 0 && input.avoidStems?.length ? input.avoidStems[0] : `Fake ${input.topicName} question ${nid()}`,
    options: (["A", "B", "C", "D"] as const).map((key) => ({ key, text: `Option ${key}` })),
    correctKey: "A",
    explanation: "Fake explanation for local verification.",
    difficulty: "medium",
  }));
  return { questions, provider: "fake" };
}

async function pickTopicAnchor(input: {
  examId: string;
  topicId?: string;
  topicIds?: string[];
  subjectId?: string;
}): Promise<{ topic: any; subject: any }> {
  if (!input.topicId && input.topicIds?.length) {
    // Current-affairs topics only get questions written from verified facts, never live.
    const syllabus = await Topic.find({ id: { $in: input.topicIds }, kind: { $ne: "current_affairs" } }).select("id").lean();
    if (!syllabus.length) throw new HttpError(404, "No syllabus topics to generate for.", "SYLLABUS_EMPTY");
    return pickTopicAnchor({ examId: input.examId, topicId: syllabus[Math.floor(Math.random() * syllabus.length)].id });
  }
  if (input.topicId) {
    const topic = await Topic.findOne({ id: input.topicId, examId: input.examId }).lean();
    if (!topic) throw new HttpError(404, "Topic not found for this exam", "NOT_FOUND");
    const subject = await Subject.findOne({ id: topic.subjectId, examId: input.examId }).lean();
    if (!subject) throw new HttpError(404, "Subject missing for topic", "NOT_FOUND");
    return { topic, subject };
  }
  if (input.subjectId) {
    const subject = await Subject.findOne({ id: input.subjectId, examId: input.examId }).lean();
    if (!subject) throw new HttpError(404, "Subject not found for this exam", "NOT_FOUND");
    const topics = await Topic.find({ examId: input.examId, subjectId: subject.id }).sort({ order: 1 }).lean();
    if (!topics.length) {
      throw new HttpError(404, "No topics for this subject. Admin must refresh syllabus topics first.", "SYLLABUS_EMPTY");
    }
    return { topic: topics[Math.floor(Math.random() * topics.length)], subject };
  }
  const subjects = await Subject.find({ examId: input.examId, kind: { $ne: "current_affairs" } }).sort({ order: 1 }).lean();
  if (!subjects.length) {
    throw new HttpError(404, "No syllabus subjects yet. Admin must discover subjects for this exam first.", "SYLLABUS_EMPTY");
  }
  const subject = subjects[Math.floor(Math.random() * subjects.length)];
  const topics = await Topic.find({ examId: input.examId, subjectId: subject.id }).sort({ order: 1 }).lean();
  if (!topics.length) {
    throw new HttpError(404, "No topics yet. Admin must update topics for syllabus subjects first.", "SYLLABUS_EMPTY");
  }
  return { topic: topics[Math.floor(Math.random() * topics.length)], subject };
}

export const shuffle = <T,>(items: T[]) => {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
};

type BankQuestion = {
  id: string;
  examId: string;
  subjectId: string;
  topicId: string;
  stem: string;
  options: Array<{ key: string; text: string }>;
  correctKey: string;
  explanation: string;
  difficulty: string;
  language: string;
  source: string;
  ownerStudentId?: string;
};

/**
 * What a student may be served: the approved bank plus AI questions generated for
 * that student (still under review, never shown to anyone else).
 */
export function visibleToStudent(studentId: string) {
  // Shared pool: published questions (AI-checked or admin-approved) for everyone, plus the
  // student's own not-yet-reviewed ones. Flagged questions are hidden until an admin acts.
  return { flagged: { $ne: true }, $or: [{ status: "published" }, { status: "under_review", ownerStudentId: studentId }] };
}

/** Remember that a student has been shown these questions (the pool never repeats them). */
export async function recordSeen(studentId: string, examId: string, questionIds: string[], via: "practice" | "mock") {
  const ids = [...new Set(questionIds.filter(Boolean))];
  if (!ids.length) return;
  await QuestionSeen.bulkWrite(
    ids.map((questionId) => ({
      updateOne: {
        filter: { studentId, questionId },
        update: { $setOnInsert: { studentId, examId, questionId, via, at: new Date() } },
        upsert: true,
      },
    })),
    { ordered: false },
  );
}

/** Questions this student has been shown for the exam, newest first. */
export async function seenQuestionIds(studentId: string, examId: string) {
  const rows = await QuestionSeen.find({ studentId, examId }).sort({ at: -1 }).select("questionId").lean();
  return rows.map((row) => row.questionId);
}

/**
 * Questions this student must not be served again, newest first: everything they
 * answered, plus the whole of a set still in progress. Questions left unanswered
 * in a finished or abandoned set are free to come back.
 */
/** Everything a student must not be given again: seen questions plus the practice set in progress. */
export async function excludedQuestionIds(studentId: string, examId: string) {
  return (await seenPracticeIds(studentId, examId)).flat();
}

async function seenPracticeIds(studentId: string, examId: string) {
  const [active, seen] = await Promise.all([
    PracticeSession.find({ studentId, examId, status: "active", kind: { $ne: "retry" } }).select("questionIds").lean(),
    seenQuestionIds(studentId, examId),
  ]);
  // Newest first: the set in progress, then everything shown before (answered practice, daily mocks).
  return [active.flatMap((session) => session.questionIds), seen];
}

export async function stemsFor(ids: string[], limit: number) {
  if (!ids.length) return [];
  const rows = await Question.find({ id: { $in: ids.slice(0, limit) } }).select("stem").lean();
  return rows.map((row) => row.stem);
}

/**
 * Generate questions owned by one student. Drops anything whose normalised stem
 * already exists for the exam (or repeats inside the batch).
 */
export async function generateForStudent(input: {
  studentId: string;
  exam: { id: string; name: string; code: string; authority: string; pattern?: { marksPerQuestion?: number | null } | null };
  subject: { id: string; name: string; nameEn?: string | null; nameTa?: string | null };
  topic: { id: string; name: string; nameEn?: string | null; nameTa?: string | null };
  language: "en" | "ta";
  difficulty: "easy" | "medium" | "hard";
  count: number;
  avoidStems: string[];
  feature: string;
  /** daily_mock questions are kept out of practice. */
  source?: "student_ai" | "daily_mock";
  /** Wait for the AI answer check (background jobs) instead of running it after returning. */
  reviewInline?: boolean;
  /** A student is waiting: write in parallel batches of this size (see generateMcqBundle). */
  batchSize?: number;
}) {
  const label = (item: { name: string; nameEn?: string | null; nameTa?: string | null }) =>
    input.language === "ta" ? item.nameTa || item.name : item.nameEn || item.name;
  const {
    value: { questions: generated, provider },
    calls,
  } = await withAiUsage(() => generateMcqBundle({
      examName: input.exam.name,
      examCode: input.exam.code,
      authority: input.exam.authority,
      subjectName: label(input.subject),
      topicName: label(input.topic),
      language: input.language,
      difficulty: input.difficulty,
      count: input.count,
      avoidStems: input.avoidStems,
      batchSize: input.batchSize,
  }));
  const keyed = generated.map((item) => ({ item, key: stemKey(item.stem) }));
  const clashes = await Question.find({ examId: input.exam.id, stemKey: { $in: keyed.map((row) => row.key) } })
    .select("stemKey")
    .lean();
  const taken = new Set([...clashes.map((row) => row.stemKey), ...input.avoidStems.map(stemKey)]);
  const docs: BankQuestion[] = [];
  const keepTamilDigits = isTamilLanguageSubject(input.subject);
  for (const { item: written, key } of keyed) {
    const item = keepTamilDigits ? written : withWesternDigits(written);
    if (!key || taken.has(key)) continue;
    taken.add(key);
    docs.push({
      id: nid(),
      examId: input.exam.id,
      subjectId: input.subject.id,
      topicId: input.topic.id,
      stem: item.stem,
      options: item.options,
      correctKey: item.correctKey,
      explanation: item.explanation,
      // The requested level, so the question lands in the pool the student chose (the model's own label can drift).
      difficulty: input.difficulty,
      language: input.language,
      source: input.source || "student_ai",
      ownerStudentId: input.studentId,
    });
  }
  if (docs.length) {
    await Question.insertMany(
      docs.map((doc) => ({
        ...doc,
        stemKey: stemKey(doc.stem),
        status: "under_review",
        rightsStatus: "not_applicable",
        marks: input.exam.pattern?.marksPerQuestion || 1.5,
      })),
    );
    // A second AI pass checks the answers; passing questions join the shared pool.
    const review = autoReviewQuestions(docs.map((doc) => doc.id)).catch((error) =>
      console.warn(`Auto-review failed: ${error instanceof Error ? error.message : error}`),
    );
    if (input.reviewInline) await review;
  }
  const usage = aiUsageFields(Math.ceil(JSON.stringify(generated).length / 4), calls);
  await AiUsage.create({
    id: nid(),
    // Shared bank top-ups have no student.
    userId: input.studentId || "system",
    provider,
    feature: input.feature,
    ...usage,
    estimatedInr: estimateAiInr(usage.tokens, provider),
  });
  return { docs, provider };
}

const prefetching = new Set<string>();

/** Published shared questions a topic / level / language slot should hold before a student needs it. */
export const BANK_TARGET = 10;
const BANK_BATCH = 8;

/**
 * Nightly: fill thin Easy, Medium and Hard slots of the shared practice bank, so a student's first
 * set in a topic comes from the bank (well under a second) instead of waiting on live AI (Hard
 * questions take the longest to write, so a Hard set without a bank was the slowest of all).
 * Only exams and languages of active students; at most `limit` AI generations per run.
 * New questions go through the same AI answer check; only the ones that pass are published.
 */
export async function topUpPracticeBank(input: { examIds: string[]; languages: Map<string, Set<"en" | "ta">>; limit: number }) {
  let generated = 0;
  let published = 0;
  if (input.limit <= 0 || !input.examIds.length) return { slots: 0, generated, published };
  const exams = await Exam.find({ id: { $in: input.examIds }, lifecycle: "published" }).lean();
  const slots: BankSlot[] = [];
  for (const exam of exams) {
    const topics = await Topic.find({ examId: exam.id, status: "published", kind: { $ne: "current_affairs" } }).select("id").lean();
    if (!topics.length) continue;
    const counts = await Question.aggregate<{ _id: { t: string; d: string; l: string }; n: number }>([
      { $match: { examId: exam.id, status: "published", flagged: { $ne: true }, source: { $ne: "pyq" }, topicId: { $in: topics.map((topic) => topic.id) } } },
      { $group: { _id: { t: "$topicId", d: "$difficulty", l: "$language" }, n: { $sum: 1 } } },
    ]);
    const have = new Map(counts.map((row) => [`${row._id.t}|${row._id.d}|${row._id.l}`, row.n]));
    for (const topic of topics) {
      for (const difficulty of ["easy", "medium", "hard"] as const) {
        for (const language of input.languages.get(exam.id) || new Set<"en" | "ta">(["en"])) {
          slots.push({ examId: exam.id, topicId: topic.id, difficulty, language, ready: have.get(`${topic.id}|${difficulty}|${language}`) || 0 });
        }
      }
    }
  }
  const plan = planBankTopUp(slots, BANK_TARGET, input.limit);
  const byExam = new Map(exams.map((exam) => [exam.id, exam]));
  for (const slot of plan) {
    try {
      const anchor = await pickTopicAnchor({ examId: slot.examId, topicId: slot.topicId });
      const existing = await Question.find({ examId: slot.examId, topicId: slot.topicId, language: slot.language }).select("stem").sort({ createdAt: -1 }).limit(30).lean();
      const { docs } = await generateForStudent({
        studentId: "",
        exam: byExam.get(slot.examId)!,
        subject: anchor.subject,
        topic: anchor.topic,
        language: slot.language,
        difficulty: slot.difficulty,
        count: BANK_BATCH,
        avoidStems: existing.map((row) => row.stem),
        feature: "practice_bank",
        reviewInline: true,
        // Eight Hard questions in one call can run past the time limit; two batches of four do not.
        batchSize: slot.difficulty === "hard" ? LIVE_BATCH_SIZE : undefined,
      });
      generated += docs.length;
      published += await Question.countDocuments({ id: { $in: docs.map((doc) => doc.id) }, status: "published" });
    } catch (error) {
      const code = (error as { code?: string }).code;
      console.warn(`Practice bank top-up failed: ${error instanceof Error ? error.message : error}`);
      // Budget exhausted or no provider: every remaining call would fail the same way.
      if (code === "AI_BUDGET" || code === "AI_UNAVAILABLE") break;
    }
  }
  return { slots: plan.length, generated, published };
}

/** Prepare the student's next practice set in the background so the next start is instant. */
function prefetchPractice(input: {
  studentId: string;
  examId: string;
  topicId?: string;
  topicIds?: string[];
  difficulty?: "easy" | "medium" | "hard";
  language: "en" | "ta";
  count: number;
}) {
  const key = `${input.studentId}:${input.examId}:${input.topicId || input.topicIds?.join(",") || "*"}:${input.language}:${input.difficulty || "*"}`;
  if (prefetching.has(key)) return;
  prefetching.add(key);
  void (async () => {
    try {
      const seen = (await seenPracticeIds(input.studentId, input.examId)).flat();
      // Unseen questions already available to this student (shared pool + their own), capped for speed.
      const ready = await Question.countDocuments(
        {
          examId: input.examId,
          source: { $ne: "pyq" },
          ...visibleToStudent(input.studentId),
          language: input.language,
          id: { $nin: seen },
          ...(input.topicId ? { topicId: input.topicId } : input.topicIds?.length ? { topicId: { $in: input.topicIds } } : {}),
          // Count only questions at the chosen level; other levels don't help the next set.
          ...(input.difficulty ? { difficulty: input.difficulty } : {}),
        },
        { limit: input.count * 2 },
      );
      // Keep two sets ahead so the next starts never wait on the AI.
      if (ready >= input.count * 2) return;
      const exam = await Exam.findOne({ id: input.examId, lifecycle: "published" }).lean();
      if (!exam) return;
      const anchor = await pickTopicAnchor({ examId: input.examId, topicId: input.topicId, topicIds: input.topicIds });
      await generateForStudent({
        studentId: input.studentId,
        exam,
        subject: anchor.subject,
        topic: anchor.topic,
        language: input.language,
        difficulty: input.difficulty || "medium",
        // A few extra so duplicates dropped by the stem filter don't leave a short set.
        count: Math.min(25, input.count * 2 - ready + 2),
        avoidStems: await stemsFor(seen, 30),
        feature: "practice_prefetch",
        // Up to 12 questions: in one call a Hard prefetch ran past the time limit and prepared nothing.
        batchSize: LIVE_BATCH_SIZE,
      });
    } catch (error) {
      console.warn(`Practice prefetch failed: ${error instanceof Error ? error.message : "unknown"}`);
    } finally {
      prefetching.delete(key);
    }
  })();
}

async function sample(filter: Record<string, unknown>, size: number): Promise<BankQuestion[]> {
  if (size <= 0) return [];
  return Question.aggregate<BankQuestion>([{ $match: filter }, { $sample: { size } }]);
}

/**
 * Practice set for one student, never repeating a question they were already served:
 *  1. unseen questions prepared for them earlier (prefetch) or from the approved bank — instant;
 *  2. otherwise AI generates the shortfall live;
 *  3. only if AI is unavailable and nothing unseen is left, it falls back to repeats.
 * After serving, the next set is prefetched in the background.
 */
export async function ensurePracticeQuestions(input: {
  studentId: string;
  examId: string;
  topicId?: string;
  /** Quick practice: any of these topics (e.g. the ones where the chosen level is unlocked). */
  topicIds?: string[];
  difficulty?: "easy" | "medium" | "hard";
  language?: "en" | "ta";
  count: number;
}): Promise<{ questions: BankQuestion[]; generatedLive: number; repeated: number }> {
  const [exam, student, seenLists] = await Promise.all([
    Exam.findOne({ id: input.examId, lifecycle: "published" }).lean(),
    input.language ? Promise.resolve(null) : User.findOne({ id: input.studentId }).select("language").lean(),
    seenPracticeIds(input.studentId, input.examId),
  ]);
  if (!exam) throw new HttpError(404, "Published exam not found", "NOT_FOUND");
  const language: "en" | "ta" = input.language || (student?.language === "ta" ? "ta" : "en");
  const count = Math.min(20, Math.max(1, input.count));
  const seen = new Set(seenLists.flat());

  // The exam's shared pool; questions this student was already shown (practice or daily mock) are excluded below.
  const scope: Record<string, unknown> = { examId: input.examId, source: { $ne: "pyq" }, ...visibleToStudent(input.studentId) };
  if (input.topicId) scope.topicId = input.topicId;
  else if (input.topicIds?.length) scope.topicId = { $in: input.topicIds };
  const exact: Record<string, unknown> = { ...scope, language };
  if (input.difficulty) exact.difficulty = input.difficulty;

  const picked: BankQuestion[] = [];
  const take = (batch: BankQuestion[]) => {
    for (const question of batch) {
      if (picked.length >= count || seen.has(question.id)) continue;
      seen.add(question.id);
      picked.push(question);
    }
  };
  // Prepared-for-me first (prefetched AI questions), then the approved bank.
  take(await sample({ ...exact, ownerStudentId: input.studentId, status: "under_review", id: { $nin: [...seen] } }, count));
  take(await sample({ ...exact, id: { $nin: [...seen] } }, count - picked.length));

  let generatedLive = 0;
  // A current-affairs topic serves only questions written from verified facts: no live AI fill.
  const currentAffairsTopic = input.topicId
    ? Boolean(await Topic.exists({ id: input.topicId, kind: "current_affairs" }))
    : false;
  if (picked.length < count && !currentAffairsTopic) {
    try {
      const anchor = await pickTopicAnchor({ examId: input.examId, topicId: input.topicId, topicIds: input.topicIds });
      const { docs } = await generateForStudent({
        studentId: input.studentId,
        exam,
        subject: anchor.subject,
        topic: anchor.topic,
        language,
        difficulty: input.difficulty || "medium",
        // A couple extra: duplicates dropped by the stem filter must not leave the set short
        // (difficulty is never relaxed to fill it). Unused extras stay in the student's pool.
        count: count - picked.length + 2,
        avoidStems: await stemsFor(seenLists.flat(), 30),
        feature: "practice_generate",
        batchSize: LIVE_BATCH_SIZE,
      });
      generatedLive = docs.length;
      take(docs);
    } catch (error) {
      if (error instanceof HttpError && error.code === "SYLLABUS_EMPTY") throw error;
      console.warn(`Live practice generation failed: ${error instanceof Error ? error.message : "unknown"}`);
    }
  }
  // AI unavailable: the chosen difficulty and language are never relaxed — a "hard"
  // practice must not quietly serve easy questions, nor Tamil students English ones.

  // Last resort: repeat the questions seen longest ago (same difficulty and language) rather than return nothing.
  let repeated = 0;
  if (picked.length < count) {
    const oldestFirst = [...seenLists].reverse().flat();
    const pickedIds = new Set(picked.map((question) => question.id));
    const candidates = oldestFirst.filter((id, index) => !pickedIds.has(id) && oldestFirst.indexOf(id) === index);
    const rows = await Question.find({ id: { $in: candidates }, ...exactScopeWithoutIds(exact) }).lean<BankQuestion[]>();
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const id of candidates) {
      const row = byId.get(id);
      if (!row || picked.length >= count) continue;
      picked.push(row);
      repeated += 1;
    }
  }

  if (!picked.length) {
    throw new HttpError(
      404,
      `No ${input.difficulty ? `${input.difficulty} ` : ""}questions could be prepared for this selection right now. Try again shortly or pick another difficulty or topic.`,
      "NO_QUESTIONS",
    );
  }
  prefetchPractice({ studentId: input.studentId, examId: input.examId, topicId: input.topicId, topicIds: input.topicIds, difficulty: input.difficulty, language, count });
  return { questions: shuffle(picked), generatedLive, repeated };
}

function exactScopeWithoutIds(scope: Record<string, unknown>) {
  const copy = { ...scope };
  delete copy.id;
  return copy;
}


const reviewSchema = z.object({
  results: z.array(z.object({ index: z.number().int(), ok: z.boolean(), reason: z.string().optional().default("") })),
});

/**
 * Independent AI check of generated MCQs: is the marked answer correct and is the
 * question unambiguous and on-syllabus? Returns one verdict per question.
 */
async function checkMcqs(items: Array<{ stem: string; options: Array<{ key: string; text: string }>; correctKey: string; explanation: string }>) {
  await assertAiBudgetAvailable("question review");
  if (process.env.AI_FAKE_QUESTIONS === "1" && !config.isProd) {
    return { verdicts: items.map(() => ({ ok: true, reason: "" })), provider: "fake" };
  }
  const provider = await resolveProvider();
  if (provider === "local") throw new HttpError(503, "No AI provider for question review.", "AI_UNAVAILABLE");
  const system = `You are a strict exam-question reviewer for Indian government exams.
For each multiple-choice question decide if it is publishable: exactly one option is correct,
the marked correctKey is that option, the explanation supports it, and the wording is clear.
Return ONLY JSON: {"results":[{"index":0,"ok":true,"reason":""}]}. Give a short reason when ok is false.`;
  const user = JSON.stringify(
    items.map((item, index) => ({ index, stem: item.stem, options: item.options, correctKey: item.correctKey, explanation: item.explanation })),
  );
  const { value: raw, calls } = await withAiUsage(() => withTimeout(completeRaw(system, user, provider), "Question review"));
  const parsed = reviewSchema.parse(extractJson(raw));
  const byIndex = new Map(parsed.results.map((row) => [row.index, row]));
  const usage = aiUsageFields(Math.ceil((user.length + raw.length) / 4), calls);
  await AiUsage.create({ id: nid(), userId: "system", provider, feature: "question_review", ...usage, estimatedInr: estimateAiInr(usage.tokens, provider) });
  // Anything the reviewer did not return is treated as not checked (stays for an admin).
  return { verdicts: items.map((_, index) => ({ ok: byIndex.get(index)?.ok === true, reason: byIndex.get(index)?.reason || "Not checked" })), provider };
}

/**
 * Auto-approve: questions that pass the AI answer check are published to the exam's
 * shared pool; the rest stay under review for an admin (and only their student sees them).
 */
export async function autoReviewQuestions(
  ids: string[],
  onBatch?: (result: { passed: number; failed: number }) => void,
) {
  // Older questions have no reviewedBy at all; treat missing the same as "".
  const pending = await Question.find({ id: { $in: ids }, status: "under_review", reviewedBy: { $in: ["", null] } }).lean();
  for (let at = 0; at < pending.length; at += 10) {
    const batch = pending.slice(at, at + 10);
    const { verdicts } = await checkMcqs(batch);
    const passed = batch.filter((_, index) => verdicts[index].ok).map((question) => question.id);
    if (passed.length) {
      await Question.updateMany({ id: { $in: passed }, status: "under_review" }, { $set: { status: "published", reviewedBy: "auto" } });
    }
    // Failed ones keep their reason for the admin; they stay visible only to their own student.
    // An existing note (e.g. a PYQ's "No official answer yet") is kept after the AI reason.
    await Promise.all(
      batch.map((question, index) =>
        verdicts[index].ok
          ? null
          : Question.updateOne(
              { id: question.id },
              {
                $set: {
                  flagReason: [`AI check: ${verdicts[index].reason || "failed"}`.slice(0, 240), question.flagReason || ""]
                    .filter(Boolean)
                    .join(" · ")
                    .slice(0, 300),
                },
              },
            ),
      ),
    );
    onBatch?.({ passed: passed.length, failed: batch.length - passed.length });
  }
  return pending.length;
}

/** Practice signal: if most students get a question "wrong", its key is probably wrong. */
export async function recordAnswerStats(questionId: string, correct: boolean) {
  const updated = await Question.findOneAndUpdate(
    { id: questionId },
    { $inc: { "stats.answered": 1, "stats.correct": correct ? 1 : 0 } },
    { new: true },
  ).lean();
  const answered = updated?.stats?.answered || 0;
  const right = updated?.stats?.correct || 0;
  if (updated && !updated.flagged && updated.reviewedBy !== "admin" && answered >= 20 && right / answered < 0.2) {
    await Question.updateOne(
      { id: questionId },
      { $set: { flagged: true, flagReason: `Possible wrong key: ${Math.round((1 - right / answered) * 100)}% of ${answered} answers marked wrong` } },
    );
  }
}

/**
 * One AI call that must return JSON: budget check, provider choice, timeout and
 * usage logging in one place (used by PYQ import and pattern analysis).
 */
export async function completeAiJson(input: { system: string; user: string; feature: string; label: string; userId?: string; provider?: "auto" | "chatgpt" | "gemini" }) {
  await assertAiBudgetAvailable(input.label);
  let provider = await resolveProvider();
  if (input.provider === "chatgpt" || input.provider === "gemini") {
    // A specific provider was chosen: use it only if it is switched on.
    const settings = await AppConfig.findOne({ id: "app" }).lean();
    const enabled = input.provider === "chatgpt" ? settings?.chatgptEnabled ?? settings?.aiProvider === "chatgpt" : settings?.geminiEnabled ?? settings?.aiProvider === "gemini";
    const name = input.provider === "chatgpt" ? "ChatGPT" : "Gemini";
    if (!enabled) throw new HttpError(503, `${name} is not enabled. Turn it on in AI providers, or choose another provider.`, "AI_UNAVAILABLE");
    provider = input.provider;
  }
  if (provider === "local") throw new HttpError(503, "Enable ChatGPT or Gemini in AI providers first.", "AI_UNAVAILABLE");
  const { value: raw, calls } = await withAiUsage(() => withTimeout(completeRaw(input.system, input.user, provider), input.label));
  const usage = aiUsageFields(Math.ceil((input.system.length + input.user.length + raw.length) / 4), calls);
  await AiUsage.create({ id: nid(), userId: input.userId || "system", provider, feature: input.feature, ...usage, estimatedInr: estimateAiInr(usage.tokens, provider) });
  return { json: extractJson(raw), provider };
}
