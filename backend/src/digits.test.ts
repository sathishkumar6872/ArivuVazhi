import assert from "node:assert/strict";
import test from "node:test";
import { isTamilLanguageSubject, westernDigits, withWesternDigits } from "./digits.js";

test("Tamil digits become 0-9 and Tamil letters stay", () => {
  assert.equal(westernDigits("௨௫% அதிகம், ௧௨.௫%"), "25% அதிகம், 12.5%");
  assert.equal(westernDigits("௧, ௨ மட்டும்"), "1, 2 மட்டும்");
  assert.equal(westernDigits("க. உ. no digits 42"), "க. உ. no digits 42");
  const q = withWesternDigits({ stem: "௨௪ + ௩௬?", options: [{ key: "A", text: "௬௦" }], explanation: "௨௪ + ௩௬ = ௬௦", correctKey: "A" });
  assert.deepEqual([q.stem, q.options[0].text, q.explanation, q.correctKey], ["24 + 36?", "60", "24 + 36 = 60", "A"]);
});

test("only the Tamil language papers keep Tamil digits", () => {
  assert.equal(isTamilLanguageSubject({ name: "General Tamil (SSLC Standard)" }), true);
  assert.equal(isTamilLanguageSubject({ name: "Tamil Eligibility Test", nameTa: "தமிழ் தகுதித் தேர்வு" }), true);
  assert.equal(isTamilLanguageSubject({ name: "பொதுத் தமிழ்" }), true);
  assert.equal(isTamilLanguageSubject({ name: "History, Culture, Heritage and Socio-Political Movements in Tamil Nadu" }), false);
  assert.equal(isTamilLanguageSubject({ name: "தமிழ்நாட்டின் வரலாறு" }), false);
  assert.equal(isTamilLanguageSubject({ name: "Aptitude and Mental Ability Test", nameTa: "திறனறிவு மற்றும் மனத்திறன் தேர்வு" }), false);
  assert.equal(isTamilLanguageSubject({ name: "General Studies", nameTa: "பொது அறிவு" }), false);
});
