import assert from "node:assert/strict";
import test from "node:test";
import { newPasswordProblem, photoMimeType } from "./account.js";

test("new password follows the sign-up rule and must differ from the current one", () => {
  assert.equal(newPasswordProblem("Old12345", "Fresh2026"), "");
  assert.match(newPasswordProblem("Old12345", "short1"), /8 characters/);
  assert.match(newPasswordProblem("Old12345", "onlyletters"), /number/);
  assert.match(newPasswordProblem("Old12345", "1234567890"), /letter/);
  assert.match(newPasswordProblem("Same1234", "Same1234"), /different/);
  assert.match(newPasswordProblem("Old12345", `a1${"x".repeat(130)}`), /128/);
});

test("profile photos are recognised by their bytes, not by what the client says", () => {
  assert.equal(photoMimeType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), "image/jpeg");
  assert.equal(photoMimeType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), "image/png");
  assert.equal(photoMimeType(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")])), "image/webp");
  assert.equal(photoMimeType(Buffer.from("<svg onload=alert(1)>")), "");
  assert.equal(photoMimeType(Buffer.from("GIF89a")), "");
  assert.equal(photoMimeType(Buffer.alloc(0)), "");
});
