import crypto from "node:crypto";
import argon2 from "argon2";
import { newPasswordSchema } from "./account.js";
import { audit } from "./auth.js";
import { HttpError, nid, sha256 } from "./http.js";
import { mailConfigured, sendMail } from "./mail.js";
import { PasswordReset, RefreshToken, User } from "./models.js";

export const RESET_CODE_MINUTES = 15;
export const RESET_MAX_ATTEMPTS = 5;
/** A new code for the same account is sent at most once a minute. */
const RESEND_AFTER_MS = 60 * 1000;

export function newResetCode() {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
}

/** Codes are kept only as a hash tied to the account. */
export function resetCodeHash(userId: string, code: string) {
  return sha256(`password-reset:${userId}:${code}`);
}

/** Same check for every wrong, used, expired or unknown code, so it says nothing about the account. */
const invalidCode = () => new HttpError(400, "This code is not correct or has expired. Ask for a new code.", "RESET_CODE_INVALID");

export function resetEmailText(code: string) {
  return [
    `Your ArivuVazhi password reset code is ${code}.`,
    `It works for ${RESET_CODE_MINUTES} minutes. Enter it in the app to choose a new password.`,
    "",
    `உங்கள் ArivuVazhi கடவுச்சொல் மாற்றக் குறியீடு: ${code}. இது ${RESET_CODE_MINUTES} நிமிடங்கள் மட்டும் செயல்படும்.`,
    "",
    "If you did not ask for this, ignore this email. Your password stays the same.",
  ].join("\n");
}

/**
 * Emails a 6-digit code when the email belongs to an active student. The answer is the same
 * whether or not the account exists.
 */
export async function requestPasswordReset(email: string) {
  if (!mailConfigured()) {
    throw new HttpError(503, "Password reset by email is not available right now. Please contact support.", "RESET_UNAVAILABLE");
  }
  const user = await User.findOne({ email: email.toLowerCase() }).lean();
  if (!user || user.role !== "student" || user.status === "suspended") return;
  const recent = await PasswordReset.findOne({ userId: user.id, usedAt: null, createdAt: { $gt: new Date(Date.now() - RESEND_AFTER_MS) } }).lean();
  if (recent) return;
  const code = newResetCode();
  await PasswordReset.deleteMany({ userId: user.id });
  await PasswordReset.create({
    id: nid(),
    userId: user.id,
    codeHash: resetCodeHash(user.id, code),
    expiresAt: new Date(Date.now() + RESET_CODE_MINUTES * 60 * 1000),
  });
  await sendMail({ to: user.email, subject: `ArivuVazhi password reset code: ${code}`, text: resetEmailText(code) });
  await audit(user.id, "password_reset_request", "user", user.id);
}

/** Sets a new password with a valid code, then signs the account out everywhere. */
export async function resetPassword(email: string, code: string, newPassword: string) {
  const user = await User.findOne({ email: email.toLowerCase() }).lean();
  if (!user || user.role !== "student" || user.status === "suspended") throw invalidCode();
  const reset = await PasswordReset.findOne({ userId: user.id, usedAt: null, expiresAt: { $gt: new Date() } });
  if (!reset || reset.attempts >= RESET_MAX_ATTEMPTS) throw invalidCode();
  const given = Buffer.from(resetCodeHash(user.id, code.trim()));
  const stored = Buffer.from(reset.codeHash);
  if (given.length !== stored.length || !crypto.timingSafeEqual(given, stored)) {
    reset.attempts += 1;
    await reset.save();
    throw invalidCode();
  }
  const rule = newPasswordSchema.safeParse(newPassword);
  if (!rule.success) throw new HttpError(400, rule.error.issues[0]?.message || "Choose a stronger password.", "WEAK_PASSWORD");
  // Claim the code once, even if two requests race.
  const claimed = await PasswordReset.findOneAndUpdate({ id: reset.id, usedAt: null }, { $set: { usedAt: new Date() } });
  if (!claimed) throw invalidCode();
  await User.updateOne({ id: user.id }, { $set: { passwordHash: await argon2.hash(newPassword) } });
  await RefreshToken.updateMany({ userId: user.id, revokedAt: null }, { $set: { revokedAt: new Date() } });
  await audit(user.id, "password_reset", "user", user.id);
}
