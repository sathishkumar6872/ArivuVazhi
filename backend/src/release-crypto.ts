import crypto from "node:crypto";

/**
 * Per-release encrypted token (AES-256-GCM).
 *
 * Format: avr1.<keyVersion>.<nonce>.<ciphertext>.<tag>   (base64url parts)
 * - nonce: 12 random bytes, new for every token (never reused with a key).
 * - AAD:   "arivuvazhi-release|avr1|<keyVersion>", so the version label cannot be swapped.
 * - tag:   16-byte GCM tag; decryption fails if any part was changed.
 *
 * The release identity ("SATHISH-ARIVUVAZHI-1.0.1") inside is metadata, not a secret. Security
 * comes from the backend-only master key plus the server-side release registry checks.
 */

export const RELEASE_TOKEN_PREFIX = "avr1";
export const APPLICATION_ID = "arivuvazhi-student";
export const RELEASE_OWNER = "SATHISH";

export type ReleasePayload = {
  applicationId: string;
  releaseId: string;
  releaseIdentity: string;
  versionName: string;
  buildNumber: number;
  platform: "android" | "ios";
  releaseChannel: "pilot" | "production" | "internal";
  issuedAt: string;
  keyVersion: string;
};

export type ReleaseKeys = { keys: Map<string, Buffer>; active: string };

export class ReleaseTokenError extends Error {
  constructor(
    public code:
      | "RELEASE_KEYS_NOT_CONFIGURED"
      | "RELEASE_TOKEN_MALFORMED"
      | "RELEASE_KEY_UNKNOWN"
      | "RELEASE_TOKEN_INVALID",
    message: string,
  ) {
    super(message);
  }
}

export function releaseIdentity(versionName: string) {
  return `${RELEASE_OWNER}-ARIVUVAZHI-${versionName}`;
}

const aad = (keyVersion: string) => Buffer.from(`arivuvazhi-release|${RELEASE_TOKEN_PREFIX}|${keyVersion}`, "utf8");
const b64url = (buffer: Buffer) => buffer.toString("base64url");

export function encryptReleaseToken(payload: ReleasePayload, releaseKeys: ReleaseKeys): string {
  const key = releaseKeys.keys.get(payload.keyVersion);
  if (!key) throw new ReleaseTokenError("RELEASE_KEY_UNKNOWN", `No release key ${payload.keyVersion}`);
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(aad(payload.keyVersion));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return [RELEASE_TOKEN_PREFIX, payload.keyVersion, b64url(nonce), b64url(ciphertext), b64url(cipher.getAuthTag())].join(".");
}

export function decryptReleaseToken(token: string, releaseKeys: ReleaseKeys): ReleasePayload {
  if (!releaseKeys.keys.size) throw new ReleaseTokenError("RELEASE_KEYS_NOT_CONFIGURED", "Release keys are not configured");
  const parts = typeof token === "string" ? token.trim().split(".") : [];
  if (parts.length !== 5 || parts[0] !== RELEASE_TOKEN_PREFIX || token.length > 4096) {
    throw new ReleaseTokenError("RELEASE_TOKEN_MALFORMED", "Release token is malformed");
  }
  const [, keyVersion, nonceText, dataText, tagText] = parts;
  const key = releaseKeys.keys.get(keyVersion);
  if (!key) throw new ReleaseTokenError("RELEASE_KEY_UNKNOWN", "Release token uses an unknown key");
  const nonce = Buffer.from(nonceText, "base64url");
  const tag = Buffer.from(tagText, "base64url");
  const data = Buffer.from(dataText, "base64url");
  if (nonce.length !== 12 || tag.length !== 16 || !data.length) {
    throw new ReleaseTokenError("RELEASE_TOKEN_MALFORMED", "Release token is malformed");
  }
  let plain: string;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
    decipher.setAAD(aad(keyVersion));
    decipher.setAuthTag(tag);
    plain = Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    throw new ReleaseTokenError("RELEASE_TOKEN_INVALID", "Release token failed verification");
  }
  let payload: ReleasePayload;
  try {
    payload = JSON.parse(plain) as ReleasePayload;
  } catch {
    throw new ReleaseTokenError("RELEASE_TOKEN_MALFORMED", "Release token payload is malformed");
  }
  const valid =
    payload &&
    typeof payload.applicationId === "string" &&
    typeof payload.releaseId === "string" &&
    typeof payload.versionName === "string" &&
    Number.isInteger(payload.buildNumber) &&
    typeof payload.platform === "string" &&
    payload.keyVersion === keyVersion;
  if (!valid) throw new ReleaseTokenError("RELEASE_TOKEN_MALFORMED", "Release token payload is malformed");
  return payload;
}

/** SHA-256 of a token; the registry matches tokens by hash. */
export function tokenHash(token: string) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export type ReleasePolicy = { minBuild: number; updateUrl: string };
export type RegisteredRelease = {
  id: string;
  applicationId: string;
  platform: string;
  versionName: string;
  buildNumber: number;
  status: "draft" | "active" | "deprecated" | "revoked" | "archived";
  tokenHash: string;
};

export type ActivationVerdict =
  | { ok: true; deprecated: boolean }
  | { ok: false; status: number; code: string; message: string };

/**
 * Pure check of a decrypted token against its registry entry and the version policy.
 * The token must be the exact one registered for that release (hash match).
 */
export function checkRelease(
  payload: ReleasePayload,
  token: string,
  release: RegisteredRelease | null,
  policy: ReleasePolicy,
  requestPlatform: string,
): ActivationVerdict {
  if (payload.applicationId !== APPLICATION_ID) {
    return { ok: false, status: 403, code: "RELEASE_APP_MISMATCH", message: "This build is not an ArivuVazhi student app" };
  }
  if (requestPlatform && payload.platform !== requestPlatform) {
    return { ok: false, status: 403, code: "RELEASE_PLATFORM_MISMATCH", message: "This build is for a different platform" };
  }
  if (!release || release.tokenHash !== tokenHash(token) || release.applicationId !== payload.applicationId) {
    return { ok: false, status: 403, code: "RELEASE_UNKNOWN", message: "This app build is not registered" };
  }
  if (release.platform !== payload.platform || release.buildNumber !== payload.buildNumber || release.versionName !== payload.versionName) {
    return { ok: false, status: 403, code: "RELEASE_UNKNOWN", message: "This app build does not match its registration" };
  }
  if (release.status === "revoked" || release.status === "archived") {
    return { ok: false, status: 426, code: "APP_RELEASE_REVOKED", message: "This version of the app is no longer allowed. Please update." };
  }
  if (release.status === "draft") {
    return { ok: false, status: 403, code: "RELEASE_NOT_ACTIVE", message: "This app build has not been activated yet" };
  }
  if (release.buildNumber < policy.minBuild) {
    return { ok: false, status: 426, code: "APP_UPDATE_REQUIRED", message: "Please update the app to continue" };
  }
  return { ok: true, deprecated: release.status === "deprecated" };
}
