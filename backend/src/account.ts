import { z } from "zod";
import {
  AiUsage,
  AppFeedback,
  AppInstallation,
  Bookmark,
  Conversation,
  CurrentAffairReport,
  DailyMockSet,
  MemoryItem,
  MockAttempt,
  Note,
  Notification,
  PlannerTask,
  PracticeSession,
  QuestionReport,
  QuestionSeen,
  RefreshToken,
  SyncReceipt,
  Ticket,
  User,
} from "./models.js";

/** Same rule as sign-up: 8+ characters with at least one letter and one digit. */
export const newPasswordSchema = z
  .string()
  .min(8, "Use at least 8 characters.")
  .max(128, "Use at most 128 characters.")
  .regex(/[A-Za-z]/, "Add at least one letter.")
  .regex(/[0-9]/, "Add at least one number.");

/** Problem with a new password for the person to fix, or "" when it is fine. */
export function newPasswordProblem(current: string, next: string) {
  const parsed = newPasswordSchema.safeParse(next);
  if (!parsed.success) return parsed.error.issues[0]?.message || "Choose a stronger password.";
  if (current === next) return "The new password must be different from the current one.";
  return "";
}

/**
 * Removes a student's account and everything that belongs to them (Play Store account deletion).
 * Kept: the security audit log and anonymous AI usage counts (no personal content); installations
 * are kept for release tracking but unlinked from the account.
 */
export async function deleteStudentAccount(userId: string) {
  const byStudent = { studentId: userId };
  await Promise.all([
    PracticeSession.deleteMany(byStudent),
    MockAttempt.deleteMany(byStudent),
    DailyMockSet.deleteMany(byStudent),
    Conversation.deleteMany(byStudent),
    MemoryItem.deleteMany(byStudent),
    PlannerTask.deleteMany(byStudent),
    Bookmark.deleteMany(byStudent),
    Note.deleteMany(byStudent),
    Ticket.deleteMany(byStudent),
    AppFeedback.deleteMany(byStudent),
    SyncReceipt.deleteMany(byStudent),
    QuestionSeen.deleteMany(byStudent),
    QuestionReport.deleteMany(byStudent),
    CurrentAffairReport.deleteMany(byStudent),
    Notification.deleteMany({ userId }),
    RefreshToken.deleteMany({ userId }),
    AppInstallation.updateMany({ userId }, { $set: { userId: "" } }),
    AiUsage.updateMany({ userId }, { $set: { userId: "deleted" } }),
  ]);
  await User.deleteOne({ id: userId });
}
