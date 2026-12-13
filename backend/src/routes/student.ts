import { Router } from "express";
import argon2 from "argon2";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { deleteStudentAccount, newPasswordProblem, photoMimeType, PROFILE_PHOTO_MAX_BYTES } from "../account.js";
import { audit, publicUser, requireAuth } from "../auth.js";
import { dayKey, HttpError, nid, sendList, pageQuery, sha256, wrap } from "../http.js";
import { visibleToStudent } from "../question-ai.js";
import { levelsByTopic, NO_PROGRESS, practiceAnswers, studyStreak, topicProgress } from "../practice-progress.js";
import { prepareStudentMocks } from "../daily-mock.js";
import {
  AppFeedback,
  Bookmark,
  Exam,
  MockAttempt,
  Note,
  Notification,
  PlannerTask,
  PracticeSession,
  ProfilePhoto,
  Question,
  RefreshToken,
  Subject,
  Ticket,
  Topic,
  User,
} from "../models.js";

export const studentRouter = Router();
studentRouter.use(requireAuth);

function owner(req: { user?: { id: string } }) {
  if (!req.user) throw new HttpError(401, "Authentication required", "UNAUTHORIZED");
  return req.user.id;
}

studentRouter.get(
  "/me",
  wrap(async (req, res) => {
    res.json({ data: publicUser(req.user!) });
  }),
);

studentRouter.patch(
  "/profile",
  wrap(async (req, res) => {
    const body = z
      .object({
        firstName: z.string().trim().min(1).max(60).optional(),
        lastName: z.string().trim().max(60).optional(),
        phone: z.string().trim().max(20).optional(),
        language: z.enum(["ta", "en"]).optional(),
        education: z
          .array(z.object({ level: z.string().trim().max(80), institution: z.string().trim().max(120), year: z.string().trim().max(4) }))
          .max(10)
          .optional(),
        examHistory: z
          .array(z.object({ examName: z.string().trim().max(80), year: z.string().trim().max(4), result: z.string().trim().max(60) }))
          .max(20)
          .optional(),
        preferences: z.object({
          carryForward: z.boolean(),
          notifications: z.boolean(),
          appLanguage: z.enum(["ta", "en"]).optional(),
        }).optional(),
        aiMemoryEnabled: z.boolean().optional(),
      })
      .parse(req.body);
    const user = await User.findOneAndUpdate({ id: owner(req) }, body, { new: true }).lean();
    res.json({ data: publicUser(user as never) });
  }),
);

// Password checks: a few tries per 15 minutes per address, so a stolen session cannot guess the password.
const passwordLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });

async function checkPassword(userId: string, password: string) {
  const user = await User.findOne({ id: userId }).select("+passwordHash");
  if (!user) throw new HttpError(404, "Account not found", "NOT_FOUND");
  if (!(await argon2.verify(user.passwordHash, password))) {
    throw new HttpError(400, "Your current password is not correct.", "WRONG_PASSWORD");
  }
  return user;
}

studentRouter.post(
  "/account/password",
  passwordLimit,
  wrap(async (req, res) => {
    const body = z
      .object({ currentPassword: z.string().min(1).max(128), newPassword: z.string().max(256), refreshToken: z.string().optional() })
      .parse(req.body);
    const problem = newPasswordProblem(body.currentPassword, body.newPassword);
    if (problem) throw new HttpError(400, problem, "WEAK_PASSWORD");
    const user = await checkPassword(owner(req), body.currentPassword);
    user.passwordHash = await argon2.hash(body.newPassword);
    await user.save();
    // Sign out every other device; this one keeps its session.
    const keep = body.refreshToken ? sha256(body.refreshToken) : "";
    const signedOut = await RefreshToken.updateMany(
      { userId: user.id, revokedAt: null, ...(keep ? { tokenHash: { $ne: keep } } : {}) },
      { revokedAt: new Date() },
    );
    await audit(user.id, "password_change", "user", user.id);
    res.json({ data: { changed: true, otherDevicesSignedOut: signedOut.modifiedCount } });
  }),
);

studentRouter.delete(
  "/account",
  passwordLimit,
  wrap(async (req, res) => {
    const body = z.object({ password: z.string().min(1).max(128), confirm: z.literal("DELETE") }).parse(req.body);
    if (req.user!.role !== "student") throw new HttpError(403, "Staff accounts are removed by an administrator.", "FORBIDDEN");
    const user = await checkPassword(owner(req), body.password);
    await audit(user.id, "account_delete", "user", user.id);
    await deleteStudentAccount(user.id);
    res.json({ data: { deleted: true } });
  }),
);

const photoLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: { code: "RATE_LIMITED", message: "Too many photo changes. Try again in a few minutes." } },
});

/** Upload or replace the profile photo: { data: base64 } of a JPEG, PNG or WebP up to 300 KB. */
studentRouter.put(
  "/profile/photo",
  photoLimit,
  wrap(async (req, res) => {
    const tooLarge = "This photo is too large. Choose a smaller one.";
    const body = z.object({ data: z.string().min(1).max(Math.ceil((PROFILE_PHOTO_MAX_BYTES * 4) / 3) + 8, tooLarge) }).parse(req.body);
    const bytes = Buffer.from(body.data, "base64");
    if (bytes.length > PROFILE_PHOTO_MAX_BYTES) throw new HttpError(413, tooLarge, "PHOTO_TOO_LARGE");
    const mimeType = photoMimeType(bytes);
    if (!mimeType) throw new HttpError(400, "Choose a JPG, PNG or WebP photo.", "PHOTO_INVALID");
    const userId = owner(req);
    await ProfilePhoto.updateOne({ userId }, { $set: { mimeType, data: bytes } }, { upsert: true });
    const user = await User.findOneAndUpdate({ id: userId }, { $set: { photoVersion: nid() } }, { new: true }).lean();
    res.json({ data: publicUser(user as never) });
  }),
);

studentRouter.get(
  "/profile/photo",
  wrap(async (req, res) => {
    // Not lean: a document gives the bytes as a Buffer (lean gives a BSON Binary).
    const photo = await ProfilePhoto.findOne({ userId: owner(req) });
    if (!photo) throw new HttpError(404, "No profile photo", "NOT_FOUND");
    // The app asks with ?v=<photoVersion>, so a new upload is a new URL; old ones may stay cached.
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    res.type(photo.mimeType).send(photo.data);
  }),
);

studentRouter.delete(
  "/profile/photo",
  photoLimit,
  wrap(async (req, res) => {
    const userId = owner(req);
    await ProfilePhoto.deleteOne({ userId });
    const user = await User.findOneAndUpdate({ id: userId }, { $set: { photoVersion: "" } }, { new: true }).lean();
    res.json({ data: publicUser(user as never) });
  }),
);

/** Prepare today's daily mock for each of the student's exams without delaying the response. */
function startMockPreparation(studentId: string) {
  void prepareStudentMocks(studentId).catch((error) =>
    console.warn(`Mock preparation for ${studentId} failed: ${error instanceof Error ? error.message : error}`),
  );
}

studentRouter.post(
  "/onboarding",
  wrap(async (req, res) => {
    const body = z
      .object({
        language: z.enum(["ta", "en"]),
        examId: z.string().min(8),
        education: z.array(z.object({ level: z.string(), institution: z.string(), year: z.string() })).optional(),
      })
      .parse(req.body);
    const exam = await Exam.findOne({ id: body.examId, lifecycle: "published" }).lean();
    if (!exam) throw new HttpError(404, "Published exam not found", "NOT_FOUND");
    const user = await User.findOneAndUpdate(
      { id: owner(req) },
      {
        language: body.language,
        primaryExamId: exam.id,
        examIds: [exam.id],
        onboardingComplete: true,
        education: body.education || [],
      },
      { new: true },
    ).lean();
    // No starter planner tasks: a new student's plan starts empty and is theirs to fill.
    // Build today's mock now (in the background) so a new student need not wait for 02:00.
    startMockPreparation(owner(req));
    await audit(owner(req), "onboarding_complete", "user", owner(req), { examId: exam.id });
    res.json({ data: publicUser(user as never) });
  }),
);

studentRouter.post(
  "/exams/:examId/select",
  wrap(async (req, res) => {
    const exam = await Exam.findOne({ id: req.params.examId, lifecycle: "published" }).lean();
    if (!exam) throw new HttpError(404, "Published exam not found", "NOT_FOUND");
    const makePrimary = req.body?.primary !== false;
    const user = await User.findOne({ id: owner(req) });
    if (!user) throw new HttpError(404, "Account not found", "NOT_FOUND");
    if (!user.examIds.includes(exam.id)) user.examIds.push(exam.id);
    if (makePrimary) user.primaryExamId = exam.id;
    await user.save();
    startMockPreparation(owner(req));
    res.json({ data: publicUser(user.toObject() as never) });
  }),
);

studentRouter.get(
  "/exams",
  wrap(async (_req, res) => {
    const exams = await Exam.find({ lifecycle: "published" }).sort({ name: 1 }).lean();
    res.json({ data: exams.map(presentExam) });
  }),
);

function localizedLabel(
  item: { name?: string; nameEn?: string; nameTa?: string },
  language: "en" | "ta",
) {
  if (language === "ta") return item.nameTa || item.nameEn || item.name || "";
  return item.nameEn || item.name || item.nameTa || "";
}

studentRouter.get(
  "/exams/:id",
  wrap(async (req, res) => {
    const exam = await Exam.findOne({ id: req.params.id, lifecycle: "published" }).lean();
    if (!exam) throw new HttpError(404, "Published exam not found", "NOT_FOUND");
    const language = (req.user!.language === "ta" ? "ta" : "en") as "en" | "ta";
    const [subjects, topics, rows] = await Promise.all([
      Subject.find({ examId: exam.id, status: "published" }).sort({ order: 1 }).lean(),
      Topic.find({ examId: exam.id, status: "published" }).sort({ order: 1 }).lean(),
      practiceAnswers(owner(req), exam.id),
    ]);
    const levels = levelsByTopic(rows);
    const topicStats = new Map<string, { correct: number; total: number }>();
    for (const row of rows) {
      const stat = topicStats.get(row.topicId) || { correct: 0, total: 0 };
      stat.total += 1;
      if (row.correct) stat.correct += 1;
      topicStats.set(row.topicId, stat);
    }
    res.json({
      data: {
        ...presentExam(exam),
        subjects: subjects.map((subject) => ({
          ...subject,
          name: localizedLabel(subject, language),
          nameEn: subject.nameEn || subject.name,
          nameTa: subject.nameTa || subject.name,
          topics: topics
            .filter((topic) => topic.subjectId === subject.id)
            .map((topic) => {
              const stat = topicStats.get(topic.id) || { correct: 0, total: 0 };
              const accuracy = stat.total ? Math.round((stat.correct / stat.total) * 100) : 0;
              const level = levels.get(topic.id) || NO_PROGRESS;
              return {
                ...topic,
                name: localizedLabel(topic, language),
                nameEn: topic.nameEn || topic.name,
                nameTa: topic.nameTa || topic.name,
                attempted: stat.total,
                accuracy,
                /** Easy passed at least. */
                studied: level.step >= 1,
                /** Easy -> Medium -> Hard standing; percent = levels passed of 3. */
                level,
              };
            }),
        })),
      },
    });
  }),
);

function presentExam(exam: any) {
  return {
    id: exam.id,
    name: exam.name,
    code: exam.code,
    authority: exam.authority,
    description: exam.description,
    lifecycle: exam.lifecycle,
    version: exam.version,
    pattern: exam.pattern,
  };
}

studentRouter.get(
  "/planner",
  wrap(async (req, res) => {
    const date = typeof req.query.date === "string" ? req.query.date : dayKey();
    const user = await User.findOne({ id: owner(req) }).lean();
    // Browsing future days must be read-only. Carry unfinished work only when
    // today's plan is requested; otherwise a week view can repeatedly push the
    // same tasks through every date it loads.
    if (user?.preferences?.carryForward && date === dayKey()) {
      await PlannerTask.updateMany(
        { studentId: owner(req), status: "pending", dueDate: { $lt: date } },
        { dueDate: date },
      );
    }
    const tasks = await PlannerTask.find({ studentId: owner(req), dueDate: date }).sort({ createdAt: 1 }).lean();
    res.json({ data: tasks });
  }),
);

studentRouter.post(
  "/planner",
  wrap(async (req, res) => {
    const body = z
      .object({
        title: z.string().trim().min(2).max(160),
        dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        minutes: z.number().int().min(5).max(240).optional(),
        examId: z.string().optional(),
      })
      .parse(req.body);
    const task = await PlannerTask.create({
      id: nid(),
      studentId: owner(req),
      examId: body.examId || req.user!.primaryExamId,
      title: body.title,
      dueDate: body.dueDate,
      minutes: body.minutes || 30,
    });
    res.status(201).json({ data: task });
  }),
);

studentRouter.patch(
  "/planner/:id",
  wrap(async (req, res) => {
    const body = z
      .object({
        title: z.string().trim().min(2).max(160).optional(),
        status: z.enum(["pending", "completed", "skipped"]).optional(),
        minutes: z.number().int().min(5).max(240).optional(),
      })
      .parse(req.body);
    const task = await PlannerTask.findOneAndUpdate({ id: req.params.id, studentId: owner(req) }, body, { new: true }).lean();
    if (!task) throw new HttpError(404, "Task not found", "NOT_FOUND");
    res.json({ data: task });
  }),
);

studentRouter.delete(
  "/planner/:id",
  wrap(async (req, res) => {
    const result = await PlannerTask.deleteOne({ id: req.params.id, studentId: owner(req) });
    if (!result.deletedCount) throw new HttpError(404, "Task not found", "NOT_FOUND");
    res.json({ data: { removed: true } });
  }),
);

studentRouter.get(
  "/analytics",
  wrap(async (req, res) => {
    const examId = req.user!.primaryExamId;
    const [sessions, examTopics, attempts] = await Promise.all([
      PracticeSession.find({ studentId: owner(req), kind: { $ne: "retry" } }).select("examId answers completedAt").lean(),
      examId ? Topic.find({ examId, status: "published", kind: { $ne: "current_affairs" } }).select("id").lean() : Promise.resolve([]),
      MockAttempt.find({ studentId: owner(req), status: "submitted" })
        // Latest 30 (newest first here, put back in date order below).
        .sort({ submittedAt: -1 })
        .select("mockId rawScore maxScore submittedAt")
        .limit(30)
        .lean()
        .then((rows) => rows.reverse()),
    ]);
    const topicCount = examTopics.length;
    const answeredIds = [...new Set(sessions.flatMap((session) => session.answers.map((answer) => answer.questionId)))];
    const questions = answeredIds.length
      ? await Question.find({ id: { $in: answeredIds } }).select("id subjectId topicId difficulty").lean()
      : [];
    const questionMap = new Map(questions.map((question) => [question.id, question]));
    const [subjects, topics] = await Promise.all([
      Subject.find({ id: { $in: [...new Set(questions.map((question) => question.subjectId))] } })
        .select("id name nameEn")
        .lean(),
      Topic.find({ id: { $in: [...new Set(questions.map((question) => question.topicId))] } })
        .select("id name nameEn examId subjectId")
        .lean(),
    ]);
    const subjectName = new Map(subjects.map((subject) => [subject.id, subject.nameEn || subject.name]));
    const topicInfo = new Map(topics.map((topic) => [topic.id, topic]));
    let correct = 0;
    let total = 0;
    type Tally = { correct: number; total: number };
    const bySubject = new Map<string, Tally & { topics: Map<string, Tally> }>();
    // Days with at least one answer (India time) and how many answers each, last 28 days.
    const answersByDay = new Map<string, number>();
    const now = Date.now();
    const DAY = 24 * 60 * 60 * 1000;
    const since = now - 28 * DAY;
    // Last 7 days vs the 7 before, for the "improving" line.
    const thisWeek: Tally = { correct: 0, total: 0 };
    const lastWeek: Tally = { correct: 0, total: 0 };
    for (const session of sessions) {
      for (const answer of session.answers) {
        total += 1;
        if (answer.correct) correct += 1;
        const at = new Date(answer.answeredAt || session.completedAt || 0).getTime();
        const week = at >= now - 7 * DAY ? thisWeek : at >= now - 14 * DAY ? lastWeek : null;
        if (at >= since) {
          const day = dayKey(new Date(at));
          answersByDay.set(day, (answersByDay.get(day) || 0) + 1);
        }
        if (week) {
          week.total += 1;
          if (answer.correct) week.correct += 1;
        }
        const question = questionMap.get(answer.questionId);
        // Subjects that were removed are left out of the split (they still count in overall accuracy).
        if (!question || !subjectName.has(question.subjectId)) continue;
        const bucket = bySubject.get(question.subjectId) || { correct: 0, total: 0, topics: new Map<string, Tally>() };
        bucket.total += 1;
        if (answer.correct) bucket.correct += 1;
        if (topicInfo.has(question.topicId)) {
          const topic = bucket.topics.get(question.topicId) || { correct: 0, total: 0 };
          topic.total += 1;
          if (answer.correct) topic.correct += 1;
          bucket.topics.set(question.topicId, topic);
        }
        bySubject.set(question.subjectId, bucket);
      }
    }
    const percent = (tally: Tally) => (tally.total ? Math.round((tally.correct / tally.total) * 100) : 0);
    // Too few answers say little: no strong/focus label until there is enough practice.
    const band = (tally: Tally, minimum: number) =>
      tally.total < minimum ? "more_practice" : percent(tally) >= 75 ? "strong" : percent(tally) >= 50 ? "improving" : "focus";
    // Syllabus progress = average Easy -> Medium -> Hard standing over the exam's topics.
    const levels = examId ? await topicProgress(owner(req), examId) : new Map();
    const studiedTopics = examTopics.filter((topic) => (levels.get(topic.id)?.step || 0) >= 1);
    const accuracy = total ? Math.round((correct / total) * 100) : 0;
    const syllabus = topicCount
      ? Math.round(examTopics.reduce((sum, topic) => sum + (levels.get(topic.id)?.percent || 0), 0) / topicCount)
      : 0;
    const readiness = total < 8 ? "Building" : accuracy >= 75 && syllabus >= 40 ? "Strong trend" : "Developing";
    res.json({
      data: {
        accuracy,
        attempted: total,
        streak: await studyStreak(owner(req)),
        syllabusCompletion: syllabus,
        studiedTopics: studiedTopics.length,
        masteredTopics: examTopics.filter((topic) => levels.get(topic.id)?.mastered).length,
        topicCount,
        readiness,
        caveat: "Readiness is an estimate from your practice. It is not a guarantee of passing.",
        // `days`: India-time date (YYYY-MM-DD) -> questions answered that day, last 28 days.
        consistency: { activeDaysLast28: answersByDay.size, days: Object.fromEntries([...answersByDay].sort()) },
        mockTrend: attempts.map((attempt) => ({
          mockId: attempt.mockId,
          submittedAt: attempt.submittedAt,
          rawScore: attempt.rawScore,
          maxScore: attempt.maxScore,
          percent: attempt.maxScore ? Math.round(((attempt.rawScore || 0) / attempt.maxScore) * 100) : 0,
        })),
        weekly: {
          thisWeek: { attempted: thisWeek.total, accuracy: percent(thisWeek) },
          lastWeek: { attempted: lastWeek.total, accuracy: percent(lastWeek) },
        },
        subjects: [...bySubject.entries()]
          .map(([subjectId, subject]) => ({
            id: subjectId,
            name: subjectName.get(subjectId) || "",
            accuracy: percent(subject),
            attempted: subject.total,
            /** strong (75%+) · improving (50–74%) · focus (<50%) · more_practice (under 10 answers) */
            band: band(subject, 10),
            topics: [...subject.topics.entries()]
              .map(([topicId, topic]) => ({
                id: topicId,
                name: topicInfo.get(topicId)!.nameEn || topicInfo.get(topicId)!.name,
                examId: topicInfo.get(topicId)!.examId,
                accuracy: percent(topic),
                attempted: topic.total,
                band: band(topic, 5),
              }))
              // Weakest first, so the topics to work on are on top.
              .sort((a, b) => a.accuracy - b.accuracy || b.attempted - a.attempted),
          }))
          .sort((a, b) => b.attempted - a.attempted),
      },
    });
  }),
);

studentRouter.get(
  "/bookmarks",
  wrap(async (req, res) => {
    const bookmarks = await Bookmark.find({ studentId: owner(req) }).sort({ createdAt: -1 }).lean();
    const questions = await Question.find({ id: { $in: bookmarks.map((item) => item.questionId) }, ...visibleToStudent(owner(req)) })
      .select("-correctKey")
      .lean();
    res.json({ data: questions });
  }),
);

studentRouter.post(
  "/bookmarks",
  wrap(async (req, res) => {
    const questionId = z.object({ questionId: z.string() }).parse(req.body).questionId;
    const question = await Question.findOne({ id: questionId, ...visibleToStudent(owner(req)) }).lean();
    if (!question) throw new HttpError(404, "Question not found", "NOT_FOUND");
    const existing = await Bookmark.findOne({ studentId: owner(req), questionId }).lean();
    if (existing) return res.json({ data: existing });
    const bookmark = await Bookmark.create({ id: nid(), studentId: owner(req), questionId });
    res.status(201).json({ data: bookmark });
  }),
);

studentRouter.delete(
  "/bookmarks/:questionId",
  wrap(async (req, res) => {
    await Bookmark.deleteOne({ studentId: owner(req), questionId: req.params.questionId });
    res.json({ data: { removed: true } });
  }),
);

studentRouter.get(
  "/notes",
  wrap(async (req, res) => {
    const notes = await Note.find({ studentId: owner(req) }).sort({ updatedAt: -1 }).lean();
    res.json({ data: notes });
  }),
);

studentRouter.post(
  "/notes",
  wrap(async (req, res) => {
    const body = z.object({ body: z.string().trim().min(1).max(4000), topicId: z.string().optional() }).parse(req.body);
    const note = await Note.create({ id: nid(), studentId: owner(req), topicId: body.topicId || "", body: body.body });
    res.status(201).json({ data: note });
  }),
);

studentRouter.patch(
  "/notes/:id",
  wrap(async (req, res) => {
    const body = z.object({ body: z.string().trim().min(1).max(4000) }).parse(req.body);
    const note = await Note.findOneAndUpdate({ id: req.params.id, studentId: owner(req) }, { body: body.body }, { new: true }).lean();
    if (!note) throw new HttpError(404, "Note not found", "NOT_FOUND");
    res.json({ data: note });
  }),
);

studentRouter.delete(
  "/notes/:id",
  wrap(async (req, res) => {
    const result = await Note.deleteOne({ id: req.params.id, studentId: owner(req) });
    if (!result.deletedCount) throw new HttpError(404, "Note not found", "NOT_FOUND");
    res.json({ data: { removed: true } });
  }),
);

studentRouter.get(
  "/notifications",
  wrap(async (req, res) => {
    const items = await Notification.find({
      status: "delivered",
      $or: [{ userId: "" }, { userId: owner(req) }],
    })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    // Only this student's own read state: never the readBy list (other students' ids).
    res.json({
      data: items.map((item) => ({
        id: item.id,
        title: item.title,
        body: item.body,
        channel: item.channel,
        createdAt: item.createdAt,
        read: item.readBy.includes(owner(req)),
      })),
    });
  }),
);

/** Mark every notification this student can see as read (one call for "Mark all as read"). */
studentRouter.post(
  "/notifications/read-all",
  wrap(async (req, res) => {
    const me = owner(req);
    const result = await Notification.updateMany(
      { status: "delivered", $or: [{ userId: "" }, { userId: me }], readBy: { $ne: me } },
      { $addToSet: { readBy: me } },
    );
    res.json({ data: { marked: result.modifiedCount } });
  }),
);

studentRouter.post(
  "/notifications/:id/read",
  wrap(async (req, res) => {
    const item = await Notification.findOne({ id: req.params.id, $or: [{ userId: "" }, { userId: owner(req) }] });
    if (!item) throw new HttpError(404, "Notification not found", "NOT_FOUND");
    if (!item.readBy.includes(owner(req))) item.readBy.push(owner(req));
    await item.save();
    res.json({ data: { read: true } });
  }),
);

studentRouter.get(
  "/support/tickets",
  wrap(async (req, res) => {
    const { page, limit, skip } = pageQuery(req.query);
    const filter = { studentId: owner(req) };
    const [items, total] = await Promise.all([
      Ticket.find(filter).sort({ updatedAt: -1 }).skip(skip).limit(limit).lean(),
      Ticket.countDocuments(filter),
    ]);
    sendList(res, items, page, limit, total);
  }),
);

studentRouter.post(
  "/support/tickets",
  wrap(async (req, res) => {
    const body = z
      .object({
        subject: z.string().trim().min(3).max(140),
        body: z.string().trim().min(3).max(4000),
        category: z.string().trim().max(40).optional(),
        priority: z.enum(["normal", "high"]).optional(),
      })
      .parse(req.body);
    const ticket = await Ticket.create({ id: nid(), studentId: owner(req), ...body, category: body.category || "general" });
    res.status(201).json({ data: ticket });
  }),
);

studentRouter.post(
  "/support/tickets/:id/reply",
  wrap(async (req, res) => {
    const body = z.object({ body: z.string().trim().min(1).max(4000) }).parse(req.body).body;
    const ticket = await Ticket.findOne({ id: req.params.id, studentId: owner(req) });
    if (!ticket) throw new HttpError(404, "Ticket not found", "NOT_FOUND");
    ticket.replies.push({ authorId: owner(req), authorRole: "student", body, createdAt: new Date() });
    if (ticket.status === "resolved") ticket.status = "open";
    await ticket.save();
    res.json({ data: ticket });
  }),
);

studentRouter.get(
  "/feedback",
  wrap(async (req, res) => {
    const items = await AppFeedback.find({ studentId: owner(req) }).sort({ createdAt: -1 }).limit(50).lean();
    res.json({ data: items });
  }),
);

studentRouter.post(
  "/feedback",
  wrap(async (req, res) => {
    const body = z
      .object({
        category: z.enum(["app_update", "new_feature", "bug", "general"]),
        message: z.string().trim().min(5).max(4000),
        rating: z.number().int().min(1).max(5).optional(),
        appVersion: z.string().max(40).optional(),
      })
      .parse(req.body);
    const item = await AppFeedback.create({
      id: nid(),
      studentId: owner(req),
      category: body.category,
      message: body.message,
      rating: body.rating ?? null,
      appVersion: body.appVersion || "",
      status: "new",
    });
    res.status(201).json({ data: item });
  }),
);

studentRouter.get(
  "/dashboard",
  wrap(async (req, res) => {
    const user = req.user!;
    const today = dayKey();
    if (user.preferences?.carryForward) {
      await PlannerTask.updateMany({ studentId: user.id, status: "pending", dueDate: { $lt: today } }, { dueDate: today });
    }
    const [exam, tasks, totals, unread] = await Promise.all([
      user.primaryExamId ? Exam.findOne({ id: user.primaryExamId }).select("id name authority").lean() : Promise.resolve(null),
      PlannerTask.find({ studentId: user.id, dueDate: today }).lean(),
      PracticeSession.aggregate<{ total: number; correct: number }>([
        { $match: { studentId: user.id, kind: { $ne: "retry" } } },
        { $unwind: "$answers" },
        { $group: { _id: null, total: { $sum: 1 }, correct: { $sum: { $cond: ["$answers.correct", 1, 0] } } } },
      ]),
      Notification.countDocuments({
        status: "delivered",
        readBy: { $ne: user.id },
        $or: [{ userId: "" }, { userId: user.id }],
      }),
    ]);
    const total = totals[0]?.total || 0;
    const correct = totals[0]?.correct || 0;
    res.json({
      data: {
        greetingName: user.firstName,
        exam: exam ? { id: exam.id, name: exam.name, authority: exam.authority } : null,
        streak: await studyStreak(user.id),
        accuracy: total ? Math.round((correct / total) * 100) : 0,
        tasks,
        unreadNotifications: unread,
        onboardingComplete: user.onboardingComplete,
      },
    });
  }),
);
