import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { audit, requireAuth, requireRole } from "../auth.js";
import { HttpError, wrap } from "../http.js";
import { AppInstallation, AppRelease, AppReleaseConfig, AuditLog } from "../models.js";
import { activate, clearReleaseCaches, releasePolicy, revokeInstallation } from "../release.js";

/** Public: app activation (no login yet). */
export const appReleaseRouter = Router();

appReleaseRouter.use(
  "/activate",
  rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false }),
);

appReleaseRouter.post(
  "/activate",
  wrap(async (req, res) => {
    const body = z
      .object({
        releaseToken: z.string().min(20).max(4096),
        platform: z.enum(["android", "ios"]).optional(),
        installationId: z.string().max(64).optional(),
        installationSecret: z.string().max(128).optional(),
        deviceLabel: z.string().max(80).optional(),
      })
      .parse(req.body);
    res.json({ data: await activate(req, body) });
  }),
);

/** Public: minimum build and update link, so an app can show the update screen. */
appReleaseRouter.get(
  "/policy",
  wrap(async (_req, res) => {
    const policy = await releasePolicy();
    res.json({ data: { minBuild: policy.minAndroidBuild, updateUrl: policy.updateUrl } });
  }),
);

/** Admin: release registry and policy. */
export const releaseAdminRouter = Router();
releaseAdminRouter.use(requireAuth, requireRole("admin"));

const STATUSES = ["draft", "active", "deprecated", "revoked", "archived"] as const;

releaseAdminRouter.get(
  "/",
  wrap(async (_req, res) => {
    const [releases, policy, installs] = await Promise.all([
      AppRelease.find().sort({ buildNumber: -1 }).limit(200).lean(),
      releasePolicy(),
      AppInstallation.aggregate<{ _id: string; total: number; active: number }>([
        {
          $group: {
            _id: "$releaseId",
            total: { $sum: 1 },
            active: { $sum: { $cond: [{ $eq: ["$revokedAt", null] }, 1, 0] } },
          },
        },
      ]),
    ]);
    const byRelease = new Map(installs.map((row) => [row._id, row]));
    res.json({
      data: {
        policy,
        releases: releases.map((release) => ({
          id: release.id,
          releaseIdentity: release.releaseIdentity,
          versionName: release.versionName,
          buildNumber: release.buildNumber,
          platform: release.platform,
          releaseChannel: release.releaseChannel,
          keyVersion: release.keyVersion,
          status: release.status,
          activationCount: release.activationCount,
          installations: byRelease.get(release.id)?.total || 0,
          activeInstallations: byRelease.get(release.id)?.active || 0,
          createdAt: release.createdAt,
          activatedAt: release.activatedAt,
          revokedAt: release.revokedAt,
          lastActivationAt: release.lastActivationAt,
          belowMinimum: release.platform === "android" && release.buildNumber < policy.minAndroidBuild,
        })),
      },
    });
  }),
);

releaseAdminRouter.get(
  "/:id",
  wrap(async (req, res) => {
    const release = await AppRelease.findOne({ id: req.params.id }).lean();
    if (!release) throw new HttpError(404, "Release not found", "NOT_FOUND");
    const [installations, history] = await Promise.all([
      AppInstallation.find({ releaseId: release.id }).sort({ lastSeenAt: -1 }).limit(50).lean(),
      AuditLog.find({ entity: "app_release", entityId: release.id }).sort({ createdAt: -1 }).limit(50).lean(),
    ]);
    res.json({
      data: {
        release: { ...release, encryptedToken: undefined, tokenHash: undefined },
        installations: installations.map((item) => ({
          id: item.id,
          userId: item.userId,
          deviceLabel: item.deviceLabel,
          activationCount: item.activationCount,
          lastSeenAt: item.lastSeenAt,
          createdAt: item.createdAt,
          revokedAt: item.revokedAt,
          revokedReason: item.revokedReason,
        })),
        history: history.map((item) => ({ id: item.id, actorId: item.actorId, action: item.action, meta: item.meta, createdAt: item.createdAt })),
      },
    });
  }),
);

releaseAdminRouter.post(
  "/:id/status",
  wrap(async (req, res) => {
    const { status, reason } = z.object({ status: z.enum(STATUSES), reason: z.string().max(200).optional() }).parse(req.body);
    const release = await AppRelease.findOne({ id: req.params.id }).lean();
    if (!release) throw new HttpError(404, "Release not found", "NOT_FOUND");
    if (status === "draft" && release.status !== "draft") throw new HttpError(400, "A used release cannot go back to draft", "VALIDATION");
    const now = new Date();
    await AppRelease.updateOne(
      { id: release.id },
      {
        $set: {
          status,
          ...(status === "active" && !release.activatedAt ? { activatedAt: now } : {}),
          ...(status === "revoked" ? { revokedAt: now } : {}),
        },
      },
    );
    clearReleaseCaches();
    await audit(req.user!.id, "release_status", "app_release", release.id, { from: release.status, to: status, reason: reason || "" });
    res.json({ data: { id: release.id, status } });
  }),
);

releaseAdminRouter.put(
  "/policy",
  wrap(async (req, res) => {
    const body = z
      .object({
        enforceActivation: z.boolean(),
        minAndroidBuild: z.number().int().min(0).max(1_000_000),
        updateUrl: z.union([z.literal(""), z.string().url().max(500)]),
        maxNewInstallsPerIpHour: z.number().int().min(1).max(1000).optional(),
      })
      .parse(req.body);
    const before = await releasePolicy();
    await AppReleaseConfig.updateOne({ id: "release" }, { $set: body, $setOnInsert: { id: "release" } }, { upsert: true });
    clearReleaseCaches();
    await audit(req.user!.id, "release_policy", "app_release", "policy", { before, after: body });
    res.json({ data: await releasePolicy() });
  }),
);

releaseAdminRouter.post(
  "/installations/:id/revoke",
  wrap(async (req, res) => {
    const { reason } = z.object({ reason: z.string().max(200).optional() }).parse(req.body || {});
    const installation = await AppInstallation.findOne({ id: req.params.id }).lean();
    if (!installation) throw new HttpError(404, "Installation not found", "NOT_FOUND");
    await revokeInstallation(installation.id, reason || "Revoked by admin");
    await audit(req.user!.id, "installation_revoke", "app_release", installation.releaseId, { installationId: installation.id, reason: reason || "" });
    res.json({ data: { id: installation.id, revoked: true } });
  }),
);
