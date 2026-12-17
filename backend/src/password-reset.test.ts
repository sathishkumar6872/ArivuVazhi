import assert from "node:assert/strict";
import test from "node:test";
import { newResetCode, resetCodeHash, resetEmailText, RESET_CODE_MINUTES } from "./password-reset.js";

test("reset codes are 6 digits and differ", () => {
  const codes = new Set(Array.from({ length: 200 }, () => newResetCode()));
  for (const code of codes) assert.match(code, /^\d{6}$/);
  assert.ok(codes.size > 150);
});

test("a code's hash is tied to the account", () => {
  assert.equal(resetCodeHash("u1", "123456"), resetCodeHash("u1", "123456"));
  assert.notEqual(resetCodeHash("u1", "123456"), resetCodeHash("u2", "123456"));
  assert.notEqual(resetCodeHash("u1", "123456"), resetCodeHash("u1", "123457"));
  assert.ok(!resetCodeHash("u1", "123456").includes("123456"));
});

test("the email gives the code and how long it works, in English and Tamil", () => {
  const text = resetEmailText("042817");
  assert.equal(text.split("042817").length - 1, 2);
  assert.match(text, new RegExp(`${RESET_CODE_MINUTES} minutes`));
  assert.match(text, /நிமிடங்கள்/);
  assert.match(text, /did not ask/);
});
