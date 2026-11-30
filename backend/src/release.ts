import crypto from "node:crypto";
import type { Request } from "express";
import { config } from "./config.js";
import { HttpError, nid } from "./http.js";
import { AppInstallation, AppRelease, AppReleaseConfig, AuditLog, RefreshToken } from "./models.js";
import {
  APPLICATION_ID,
  ReleaseTokenError,
  checkRelease,
  decryptReleaseToken,
  encryptReleaseToken,
  releaseIdentity,
  tokenHash,
  type ReleasePayload,
} from "./release-crypto.js";

const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest("hex");
const CACHE_MS = 30_000;

// ---------------------------------------------------------------- policy

export type Policy = { enforceActivation: boolean; minAndroidBuild: number; updateUrl: string; maxNewInstallsPerIpHour: number };
let policyCache: { at: number; value: Policy } | null = null;

export async function releasePolicy(): Promise<Policy> {
  if (policyCache && Date.now() - policyCache.at < CACHE_MS) return policyCache.value;
  const row = await AppReleaseConfig.findOne({ id: "release" }).lean();
  const value: Policy = {
    enforceActivation: Boolean(row?.enforceActivation),
    minAndroidBuild: row?.minAndroidBuild || 0,
    updateUrl: row?.updateUrl || "",
    maxNewInstallsPerIpHour: row?.maxNewInstallsPerIpHour || 20,
  };
  policyCache = { at: Date.now(), value };
  return value;
}

/** Drop cached policy / installation checks after an admin change. */
export function clearReleaseCaches() {
  policyCache = null;
  sessionCache.clear();
}

function updateDetails(policy: Policy) {
  return { minBuild: policy.minAndroidBuild, updateUrl: policy.updateUrl };
}

// ---------------------------------------------------------------- create (release CLI)

export async function createRelease(input: {
  versionName: string;
  buildNumber: number;
  platform?: "android" | "ios";
  releaseChannel?: "pilot" | "production" | "internal";
  notes?: string;
  createdBy?: string;
  activate?: boolean;
}) {
  const keyVersion = config.releaseKeys.active;
  if (!keyVersion) throw new ReleaseTokenError("RELEASE_KEYS_NOT_CONFIGURED", "Set RELEASE_MASTER_KEYS before creating releases");
  if (!/^\d+\.\d+\.\d+$/.test(input.versionName)) throw new Error("versionName must look like 1.0.1");
  if (!Number.isInteger(input.buildNumber) || input.buildNumber < 1) throw new Error("buildNumber must be a positive integer");
  const platform = input.platform || "android";
  const existing = await AppRelease.findOne({ applicationId: APPLICATION_ID, platform, buildNumber: input.buildNumber }).lean();
  if (existing) throw new Error(`Build ${input.buildNumber} is already registered (${existing.releaseIdentity}); bump the build number`);
  const payload: ReleasePayload = {
    applicationId: APPLICATION_ID,
    releaseId: nid(),
    releaseIdentity: releaseIdentity(input.versionName),
    versionName: input.versionName,
    buildNumber: input.buildNumber,
    platform,
    releaseChannel: input.releaseChannel || "pilot",
    issuedAt: new Date().toISOString(),
    keyVersion,
  };
  const token = encryptReleaseToken(payload, config.releaseKeys);
  const now = new Date();
  await AppRelease.create({
    id: payload.releaseId,
    applicationId: payload.applicationId,
    releaseIdentity: payload.releaseIdentity,
    versionName: payload.versionName,
    buildNumber: payload.buildNumber,
    platform,
    releaseChannel: payload.releaseChannel,
    encryptedToken: token,
    tokenHash: tokenHash(token),
    keyVersion,
    status: input.activate ? "active" : "draft",
    activatedAt: input.activate ? now : null,
    notes: input.notes || "",
    createdBy: input.createdBy || "release-cli",
  });
  await AuditLog.create({
    id: nid(),
    actorId: input.createdBy || "release-cli",
    action: "release_create",
    entity: "app_release",
    entityId: payload.releaseId,
    meta: { releaseIdentity: payload.releaseIdentity, buildNumber: payload.buildNumber, status: input.activate ? "active" : "draft", keyVersion },
  });
  return { payload, token };
}

// ---------------------------------------------------------------- activation

export function clientIpHash(req: Request) {
  return sha256(`ip|${req.ip || ""}`).slice(0, 32);
}

/** Dart's HTTP client (the Flutter app) identifies itself as "Dart/x.y (dart:io)". */
export function isMobileClient(req: Request) {
  return String(req.headers["user-agent"] || "").startsWith("Dart/") || Boolean(req.headers["x-app-installation"]);
}

export async function activate(
  req: Request,
  body: { releaseToken: string; platform?: string; installationId?: string; installationSecret?: string; deviceLabel?: string },
) {
  let payload: ReleasePayload;
  try {
    payload = decryptReleaseToken(body.releaseToken, config.releaseKeys);
  } catch (error) {
    if (error instanceof ReleaseTokenError) {
      const status = error.code === "RELEASE_KEYS_NOT_CONFIGURED" ? 503 : 403;
      throw new HttpError(status, error.code === "RELEASE_KEYS_NOT_CONFIGURED" ? "App activation is not available yet" : "This app build could not be verified", error.code);
    }
    throw error;
  }
  const [release, policy] = await Promise.all([
    AppRelease.findOne({ id: payload.releaseId }).lean(),
    releasePolicy(),
  ]);
  const verdict = checkRelease(
    payload,
    body.releaseToken,
    release as never,
    { minBuild: payload.platform === "android" ? policy.minAndroidBuild : 0, updateUrl: policy.updateUrl },
    body.platform || "",
  );
  if (!verdict.ok) {
    throw new HttpError(verdict.status, verdict.message, verdict.code, verdict.status === 426 ? updateDetails(policy) : undefined);
  }
  const ipHash = clientIpHash(req);
  let installation = null as null | { id: string };
  let secret = "";
  // Existing install: the server-issued secret must match.
  if (body.installationId && body.installationSecret) {
    const found = await AppInstallation.findOne({ id: body.installationId }).select("+secretHash").lean();
    if (found && !found.revokedAt && found.secretHash === sha256(body.installationSecret)) {
      await AppInstallation.updateOne(
        { id: found.id },
        { $set: { releaseId: release!.id, lastSeenAt: new Date(), ipHash }, $inc: { activationCount: 1 } },
      );
      installation = { id: found.id };
    }
  }
  if (!installation) {
    // New install: limit how many one network can create per hour (copied-token abuse).
    const recent = await AppInstallation.countDocuments({ ipHash, createdAt: { $gte: new Date(Date.now() - 60 * 60 * 1000) } });
    if (recent >= policy.maxNewInstallsPerIpHour) {
      await AuditLog.create({
        id: nid(),
        actorId: "system",
        action: "release_activation_flood",
        entity: "app_release",
        entityId: release!.id,
        meta: { ipHash, recent },
      });
      throw new HttpError(429, "Too many new app activations from this network. Try again later.", "ACTIVATION_RATE_LIMITED");
    }
    secret = crypto.randomBytes(32).toString("base64url");
    installation = { id: nid() };
    await AppInstallation.create({
      id: installation.id,
      secretHash: sha256(secret),
      releaseId: release!.id,
      platform: payload.platform,
      deviceLabel: String(body.deviceLabel || "").slice(0, 80),
      ipHash,
    });
  }
  await AppRelease.updateOne({ id: release!.id }, { $inc: { activationCount: 1 }, $set: { lastActivationAt: new Date() } });
  sessionCache.delete(installation.id);
  return {
    status: verdict.deprecated ? "deprecated" : "active",
    installationId: installation.id,
    // Returned only when a new install is created; the app stores it in secure storage.
    ...(secret ? { installationSecret: secret } : {}),
    release: {
      releaseIdentity: release!.releaseIdentity,
      versionName: release!.versionName,
      buildNumber: release!.buildNumber,
      releaseChannel: release!.releaseChannel,
    },
    policy: updateDetails(policy),
  };
}

// ---------------------------------------------------------------- sessions

/** Reads "X-App-Installation: <id>.<secret>" and returns the installation id if valid. */
export async function installationFromHeader(req: Request): Promise<string> {
  const header = String(req.headers["x-app-installation"] || "");
  if (!header) return "";
  const at = header.indexOf(".");
  const id = header.slice(0, at);
  const secret = header.slice(at + 1);
  if (at < 1 || !secret) throw new HttpError(401, "App activation is required", "APP_ACTIVATION_REQUIRED");
  const found = await AppInstallation.findOne({ id }).select("+secretHash").lean();
  if (!found || found.revokedAt || found.secretHash !== sha256(secret)) {
    throw new HttpError(401, "App activation is required", "APP_ACTIVATION_REQUIRED");
  }
  await assertInstallationAllowed(id);
  return id;
}

/** Login / register / refresh: bind a mobile session to its installation, or refuse old builds. */
export async function sessionInstallation(req: Request, userId?: string): Promise<string> {
  const installationId = await installationFromHeader(req);
  if (installationId) {
    if (userId) await AppInstallation.updateOne({ id: installationId }, { $set: { userId, lastSeenAt: new Date() } });
    return installationId;
  }
  const policy = await releasePolicy();
  if (policy.enforceActivation && isMobileClient(req)) {
    throw new HttpError(426, "Please update the app to continue", "APP_UPDATE_REQUIRED", updateDetails(policy));
  }
  return "";
}

const sessionCache = new Map<string, { at: number; error: HttpError | null }>();

/** Is this installation (and its release) still allowed? Cached for 30 s. */
export async function assertInstallationAllowed(installationId: string) {
  const cached = sessionCache.get(installationId);
  if (cached && Date.now() - cached.at < CACHE_MS) {
    if (cached.error) throw cached.error;
    return;
  }
  let error: HttpError | null = null;
  const installation = await AppInstallation.findOne({ id: installationId }).lean();
  if (!installation || installation.revokedAt) {
    error = new HttpError(401, "This app session was signed out", "SESSION_REVOKED");
  } else {
    const [release, policy] = await Promise.all([AppRelease.findOne({ id: installation.releaseId }).lean(), releasePolicy()]);
    if (!release || release.status === "revoked" || release.status === "archived") {
      error = new HttpError(426, "This version of the app is no longer allowed. Please update.", "APP_RELEASE_REVOKED", updateDetails(policy));
    } else if (release.platform === "android" && release.buildNumber < policy.minAndroidBuild) {
      error = new HttpError(426, "Please update the app to continue", "APP_UPDATE_REQUIRED", updateDetails(policy));
    }
  }
  sessionCache.set(installationId, { at: Date.now(), error });
  if (sessionCache.size > 5000) sessionCache.clear();
  if (error) throw error;
}

/** Admin: sign out one installation (its refresh tokens stop working at once). */
export async function revokeInstallation(installationId: string, reason: string) {
  await AppInstallation.updateOne({ id: installationId }, { $set: { revokedAt: new Date(), revokedReason: reason.slice(0, 200) } });
  await RefreshToken.updateMany({ installationId, revokedAt: null }, { $set: { revokedAt: new Date() } });
  sessionCache.delete(installationId);
}
