import assert from "node:assert/strict";
import test from "node:test";
import { newPasswordProblem } from "./account.js";

test("new password follows the sign-up rule and must differ from the current one", () => {
  assert.equal(newPasswordProblem("Old12345", "Fresh2026"), "");
  assert.match(newPasswordProblem("Old12345", "short1"), /8 characters/);
  assert.match(newPasswordProblem("Old12345", "onlyletters"), /number/);
  assert.match(newPasswordProblem("Old12345", "1234567890"), /letter/);
  assert.match(newPasswordProblem("Same1234", "Same1234"), /different/);
  assert.match(newPasswordProblem("Old12345", `a1${"x".repeat(130)}`), /128/);
});
