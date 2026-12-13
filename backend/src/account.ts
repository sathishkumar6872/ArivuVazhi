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
  ProfilePhoto,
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

/** Largest profile photo accepted; the app sends a resized JPEG well under this. */
export const PROFILE_PHOTO_MAX_BYTES = 300 * 1024;

/** Which image format the bytes really are (by their signature), or "" when not an accepted image. */
export function photoMimeType(bytes: Buffer): "image/jpeg" | "image/png" | "image/webp" | "" {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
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
    ProfilePhoto.deleteMany({ userId }),
    RefreshToken.deleteMany({ userId }),
    AppInstallation.updateMany({ userId }, { $set: { userId: "" } }),
    AiUsage.updateMany({ userId }, { $set: { userId: "deleted" } }),
  ]);
  await User.deleteOne({ id: userId });
}
