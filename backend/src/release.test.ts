import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import {
  APPLICATION_ID,
  ReleaseTokenError,
  checkRelease,
  decryptReleaseToken,
  encryptReleaseToken,
  releaseIdentity,
  tokenHash,
  type RegisteredRelease,
  type ReleasePayload,
} from "./release-crypto.js";

const keyV1 = crypto.randomBytes(32);
const keyV2 = crypto.randomBytes(32);
const keys = { keys: new Map([["v1", keyV1]]), active: "v1" };

function payload(overrides: Partial<ReleasePayload> = {}): ReleasePayload {
  return {
    applicationId: APPLICATION_ID,
    releaseId: "rel-1",
    releaseIdentity: releaseIdentity("1.0.1"),
    versionName: "1.0.1",
    buildNumber: 2,
    platform: "android",
    releaseChannel: "pilot",
    issuedAt: "2026-11-30T00:00:00.000Z",
    keyVersion: "v1",
    ...overrides,
  };
}

function registered(token: string, overrides: Partial<RegisteredRelease> = {}): RegisteredRelease {
  return {
    id: "rel-1",
    applicationId: APPLICATION_ID,
    platform: "android",
    versionName: "1.0.1",
    buildNumber: 2,
    status: "active",
    tokenHash: tokenHash(token),
    ...overrides,
  };
}

const policy = { minBuild: 0, updateUrl: "" };

function errorCode(fn: () => unknown) {
  try {
    fn();
  } catch (error) {
    return error instanceof ReleaseTokenError ? error.code : "OTHER";
  }
  return "NONE";
}

test("release identity follows SATHISH-ARIVUVAZHI-{VERSION}", () => {
  assert.equal(releaseIdentity("1.0.1"), "SATHISH-ARIVUVAZHI-1.0.1");
});

test("1. a valid token decrypts to its payload", () => {
  const token = encryptReleaseToken(payload(), keys);
  assert.match(token, /^avr1\.v1\./);
  assert.deepEqual(decryptReleaseToken(token, keys), payload());
});

test("each token gets a fresh nonce: same payload, different tokens", () => {
  assert.notEqual(encryptReleaseToken(payload(), keys), encryptReleaseToken(payload(), keys));
});

test("2. an invalid token is rejected as malformed", () => {
  assert.equal(errorCode(() => decryptReleaseToken("hello", keys)), "RELEASE_TOKEN_MALFORMED");
  assert.equal(errorCode(() => decryptReleaseToken("avr1.v1.a.b", keys)), "RELEASE_TOKEN_MALFORMED");
  assert.equal(errorCode(() => decryptReleaseToken("", keys)), "RELEASE_TOKEN_MALFORMED");
});

test("3. a modified ciphertext is rejected", () => {
  const parts = encryptReleaseToken(payload(), keys).split(".");
  const data = Buffer.from(parts[3], "base64url");
  data[0] ^= 0x01;
  parts[3] = data.toString("base64url");
  assert.equal(errorCode(() => decryptReleaseToken(parts.join("."), keys)), "RELEASE_TOKEN_INVALID");
});

test("4. a wrong authentication tag is rejected", () => {
  const parts = encryptReleaseToken(payload(), keys).split(".");
  parts[4] = crypto.randomBytes(16).toString("base64url");
  assert.equal(errorCode(() => decryptReleaseToken(parts.join("."), keys)), "RELEASE_TOKEN_INVALID");
});

test("a relabelled key version fails (version is authenticated data)", () => {
  const both = { keys: new Map([["v1", keyV1], ["v2", keyV1]]), active: "v1" };
  const parts = encryptReleaseToken(payload(), both).split(".");
  parts[1] = "v2";
  assert.equal(errorCode(() => decryptReleaseToken(parts.join("."), both)), "RELEASE_TOKEN_INVALID");
});

test("5. an unknown key version is rejected", () => {
  const token = encryptReleaseToken(payload(), keys).replace(/^avr1\.v1\./, "avr1.v9.");
  assert.equal(errorCode(() => decryptReleaseToken(token, keys)), "RELEASE_KEY_UNKNOWN");
});

test("missing keys answer RELEASE_KEYS_NOT_CONFIGURED", () => {
  const token = encryptReleaseToken(payload(), keys);
  assert.equal(errorCode(() => decryptReleaseToken(token, { keys: new Map(), active: "" })), "RELEASE_KEYS_NOT_CONFIGURED");
});

test("16. key rotation: old releases still verify with the old key, new ones use the new key", () => {
  const oldToken = encryptReleaseToken(payload(), keys);
  const rotated = { keys: new Map([["v1", keyV1], ["v2", keyV2]]), active: "v2" };
  const newToken = encryptReleaseToken(payload({ releaseId: "rel-2", buildNumber: 3, keyVersion: "v2" }), rotated);
  assert.equal(decryptReleaseToken(oldToken, rotated).keyVersion, "v1");
  assert.equal(decryptReleaseToken(newToken, rotated).keyVersion, "v2");
  // A compromised v1 removed from the key list: its releases stop verifying.
  const v1Removed = { keys: new Map([["v2", keyV2]]), active: "v2" };
  assert.equal(errorCode(() => decryptReleaseToken(oldToken, v1Removed)), "RELEASE_KEY_UNKNOWN");
});

test("an active, registered release passes", () => {
  const token = encryptReleaseToken(payload(), keys);
  assert.deepEqual(checkRelease(payload(), token, registered(token), policy, "android"), { ok: true, deprecated: false });
});

test("6. a revoked release is refused with APP_RELEASE_REVOKED", () => {
  const token = encryptReleaseToken(payload(), keys);
  const verdict = checkRelease(payload(), token, registered(token, { status: "revoked" }), policy, "android");
  assert.equal(verdict.ok, false);
  assert.equal(!verdict.ok && verdict.code, "APP_RELEASE_REVOKED");
  assert.equal(!verdict.ok && verdict.status, 426);
});

test("7. a deprecated release still works but is flagged", () => {
  const token = encryptReleaseToken(payload(), keys);
  assert.deepEqual(checkRelease(payload(), token, registered(token, { status: "deprecated" }), policy, "android"), {
    ok: true,
    deprecated: true,
  });
});

test("a draft release is not usable until activated", () => {
  const token = encryptReleaseToken(payload(), keys);
  const verdict = checkRelease(payload(), token, registered(token, { status: "draft" }), policy, "android");
  assert.equal(!verdict.ok && verdict.code, "RELEASE_NOT_ACTIVE");
});

test("8 & 9. builds below the minimum get APP_UPDATE_REQUIRED; at the minimum they pass", () => {
  const token = encryptReleaseToken(payload(), keys);
  const below = checkRelease(payload(), token, registered(token), { minBuild: 3, updateUrl: "https://x" }, "android");
  assert.equal(!below.ok && below.code, "APP_UPDATE_REQUIRED");
  assert.equal(checkRelease(payload(), token, registered(token), { minBuild: 2, updateUrl: "" }, "android").ok, true);
});

test("18. a wrong application id is refused", () => {
  const p = payload({ applicationId: "someone-else" });
  const token = encryptReleaseToken(p, keys);
  assert.equal((() => { const v = checkRelease(p, token, registered(token), policy, "android"); return !v.ok && v.code; })(), "RELEASE_APP_MISMATCH");
});

test("19. a wrong platform is refused", () => {
  const token = encryptReleaseToken(payload(), keys);
  const verdict = checkRelease(payload(), token, registered(token), policy, "ios");
  assert.equal(!verdict.ok && verdict.code, "RELEASE_PLATFORM_MISMATCH");
});

test("an unregistered release, or a different token for the same release, is refused", () => {
  const token = encryptReleaseToken(payload(), keys);
  const other = encryptReleaseToken(payload(), keys);
  assert.equal((() => { const v = checkRelease(payload(), token, null, policy, "android"); return !v.ok && v.code; })(), "RELEASE_UNKNOWN");
  assert.equal((() => { const v = checkRelease(payload(), token, registered(other), policy, "android"); return !v.ok && v.code; })(), "RELEASE_UNKNOWN");
});

test("a registration with a different build number is refused", () => {
  const token = encryptReleaseToken(payload(), keys);
  const verdict = checkRelease(payload(), token, registered(token, { buildNumber: 5 }), policy, "android");
  assert.equal(!verdict.ok && verdict.code, "RELEASE_UNKNOWN");
});
