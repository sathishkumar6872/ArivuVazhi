import { Router } from "express";
import argon2 from "argon2";
import rateLimit from "express-rate-limit";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { config } from "../config.js";
import { AppConfig, Exam, RefreshToken, User } from "../models.js";
import { audit, publicUser, signAccess, signRefresh } from "../auth.js";
import { dayKey, HttpError, nid, sha256, wrap } from "../http.js";
import { assertInstallationAllowed, sessionInstallation } from "../release.js";
import { requestPasswordReset, resetPassword } from "../password-reset.js";

export const authRouter = Router();

const registerSchema = z.object({
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().max(60).optional().default(""),
  email: z.string().email(),
  password: z.string().min(8).regex(/[A-Za-z]/).regex(/[0-9]/),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

/** installationId: the activated mobile install this session belongs to ("" for web / admin). */
async function issueSession(user: { id: string; role: string }, installationId = "") {
  const settings = await AppConfig.findOne({ id: "app" }).lean();
  const maxSessions = settings?.maxSessions || 5;
  const active = await RefreshToken.find({ userId: user.id, revokedAt: null, expiresAt: { $gt: new Date() } }).sort({ createdAt: 1 });
  if (active.length >= maxSessions) {
    const overflow = active.slice(0, active.length - maxSessions + 1);
    await RefreshToken.updateMany({ id: { $in: overflow.map((token) => token.id) } }, { revokedAt: new Date() });
  }
  const refreshToken = signRefresh(user.id);
  await RefreshToken.create({
    id: nid(),
    userId: user.id,
    tokenHash: sha256(refreshToken),
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    installationId,
  });
  return { accessToken: signAccess(user, installationId), refreshToken };
}

authRouter.get(
  "/catalogue",
  wrap(async (_req, res) => {
    const exams = await Exam.find({ lifecycle: "published" }).select("id name authority").lean();
    res.json({ data: exams.map((exam) => ({ id: exam.id, name: exam.name, authority: exam.authority })) });
  }),
);

authRouter.post(
  "/register",
  wrap(async (req, res) => {
    const body = registerSchema.parse(req.body);
    const email = body.email.toLowerCase();
    const existing = await User.findOne({ email }).lean();
    if (existing) throw new HttpError(409, "An account with this email already exists", "EMAIL_IN_USE");
    // Mobile: a valid activated install, or (when enforced) an update-required answer.
    const installationId = await sessionInstallation(req);
    const user = await User.create({
      id: nid(),
      email,
      passwordHash: await argon2.hash(body.password),
      role: "student",
      firstName: body.firstName,
      lastName: body.lastName,
    });
    const tokens = await issueSession(user, installationId);
    if (installationId) await sessionInstallation(req, user.id);
    const fresh = await User.findOne({ id: user.id }).lean();
    res.status(201).json({ data: { user: publicUser(fresh as never), ...tokens } });
  }),
);

/** Wrong-password guessing on one account (the /auth IP limit is shared by whole networks). */
const loginLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `login|${String(req.body?.email || "").trim().toLowerCase()}`,
  message: { error: { code: "RATE_LIMITED", message: "Too many wrong tries for this account. Please wait 15 minutes, or use Forgot password." } },
});

authRouter.post(
  "/login",
  loginLimit,
  wrap(async (req, res) => {
    const body = loginSchema.parse(req.body);
    const user = await User.findOne({ email: body.email.toLowerCase() }).select("+passwordHash");
    if (!user || user.status === "suspended") throw new HttpError(401, "Email or password is incorrect", "INVALID_CREDENTIALS");
    const ok = await argon2.verify(user.passwordHash, body.password);
    if (!ok) throw new HttpError(401, "Email or password is incorrect", "INVALID_CREDENTIALS");
    const installationId = await sessionInstallation(req, user.id);
    const today = dayKey();
    if (user.lastActiveDate !== today) {
      const yesterday = dayKey(new Date(Date.now() - 24 * 60 * 60 * 1000));
      user.streak = user.lastActiveDate === yesterday ? user.streak + 1 : 1;
      user.lastActiveDate = today;
      await user.save();
    }
    const tokens = await issueSession(user, installationId);
    const fresh = await User.findOne({ id: user.id }).lean();
    res.json({ data: { user: publicUser(fresh as never), ...tokens } });
  }),
);

/** Per email and network: many students may share one mobile-network IP. */
const resetLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => `${req.ip}|${String(req.body?.email || "").trim().toLowerCase()}`,
  message: { error: { code: "RATE_LIMITED", message: "Too many tries. Please wait 15 minutes and try again." } },
});

authRouter.post(
  "/password/forgot",
  resetLimit,
  wrap(async (req, res) => {
    const body = z.object({ email: z.string().trim().email() }).parse(req.body);
    await requestPasswordReset(body.email);
    res.json({ data: { sent: true } });
  }),
);

authRouter.post(
  "/password/reset",
  resetLimit,
  wrap(async (req, res) => {
    const body = z
      .object({ email: z.string().trim().email(), code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code."), newPassword: z.string().max(128) })
      .parse(req.body);
    await resetPassword(body.email, body.code, body.newPassword);
    res.json({ data: { reset: true } });
  }),
);

authRouter.post(
  "/refresh",
  wrap(async (req, res) => {
    const token = z.object({ refreshToken: z.string().min(10) }).parse(req.body).refreshToken;
    let payload: { sub: string; typ?: string };
    try {
      payload = jwt.verify(token, config.jwtRefreshSecret) as { sub: string; typ?: string };
    } catch {
      throw new HttpError(401, "Refresh token is invalid", "UNAUTHORIZED");
    }
    if (payload.typ !== "refresh") throw new HttpError(401, "Refresh token is invalid", "UNAUTHORIZED");
    // Atomic claim: of two concurrent refreshes with the same token only one wins.
    const stored = await RefreshToken.findOneAndUpdate(
      { tokenHash: sha256(token), userId: payload.sub, revokedAt: null, expiresAt: { $gt: new Date() } },
      { $set: { revokedAt: new Date() } },
    );
    if (!stored) throw new HttpError(401, "Refresh token is revoked or expired", "UNAUTHORIZED");
    const user = await User.findOne({ id: payload.sub }).lean();
    if (!user || user.status === "suspended") throw new HttpError(401, "Account is not available", "UNAUTHORIZED");
    // The new session keeps the installation of the old one; its release must still be allowed.
    // A session from before activation is bound now if the app sends its installation.
    let installationId = stored.installationId || "";
    if (installationId) await assertInstallationAllowed(installationId);
    else installationId = await sessionInstallation(req, user.id);
    const tokens = await issueSession(user, installationId);
    res.json({ data: tokens });
  }),
);

authRouter.post(
  "/logout",
  wrap(async (req, res) => {
    const token = z.object({ refreshToken: z.string().min(10) }).parse(req.body).refreshToken;
    await RefreshToken.updateOne({ tokenHash: sha256(token) }, { revokedAt: new Date() });
    res.json({ data: { loggedOut: true } });
  }),
);

authRouter.post(
  "/logout-all",
  wrap(async (req, res) => {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) throw new HttpError(401, "Authentication required", "UNAUTHORIZED");
    const payload = jwt.verify(header.slice(7), config.jwtAccessSecret) as { sub: string };
    await RefreshToken.updateMany({ userId: payload.sub, revokedAt: null }, { revokedAt: new Date() });
    await audit(payload.sub, "logout_all", "session", payload.sub);
    res.json({ data: { loggedOut: true } });
  }),
);
