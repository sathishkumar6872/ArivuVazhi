import assert from "node:assert/strict";
import test from "node:test";
import { batchSizes, knownLevel, planBankTopUp, singleFlight, type BankSlot } from "./practice-speed.js";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("singleFlight: overlapping identical starts run the work once and share the result", async () => {
  const inFlight = new Map<string, Promise<string>>();
  let runs = 0;
  const work = async () => {
    runs += 1;
    await wait(20);
    return `set-${runs}`;
  };
  const [first, second, third] = await Promise.all([
    singleFlight(inFlight, "student|exam|topic|easy", work),
    singleFlight(inFlight, "student|exam|topic|easy", work),
    singleFlight(inFlight, "student|exam|topic|easy", work),
  ]);
  assert.equal(runs, 1);
  assert.deepEqual([first, second, third], ["set-1", "set-1", "set-1"]);
  assert.equal(inFlight.size, 0, "the key is released once the work finishes");
});

test("singleFlight: different requests and later requests are not merged", async () => {
  const inFlight = new Map<string, Promise<string>>();
  let runs = 0;
  const work = async () => {
    const run = ++runs;
    await wait(5);
    return `set-${run}`;
  };
  const [easy, medium] = await Promise.all([singleFlight(inFlight, "a|easy", work), singleFlight(inFlight, "a|medium", work)]);
  assert.notEqual(easy, medium);
  const later = await singleFlight(inFlight, "a|easy", work);
  assert.equal(runs, 3, "a new start after the first finished gets a new set");
  assert.equal(later, "set-3");
});

test("singleFlight: a failure reaches every waiting caller and frees the key for a retry", async () => {
  const inFlight = new Map<string, Promise<string>>();
  let runs = 0;
  const failing = async () => {
    runs += 1;
    await wait(5);
    throw new Error("AI unavailable");
  };
  const results = await Promise.allSettled([singleFlight(inFlight, "k", failing), singleFlight(inFlight, "k", failing)]);
  assert.equal(runs, 1);
  assert.ok(results.every((result) => result.status === "rejected"));
  assert.equal(inFlight.size, 0);
  assert.equal(await singleFlight(inFlight, "k", async () => "ok"), "ok", "retry after a failure runs again");
});

const slot = (topicId: string, difficulty: BankSlot["difficulty"], ready: number, language: BankSlot["language"] = "ta"): BankSlot => ({
  examId: "exam",
  topicId,
  difficulty,
  language,
  ready,
});

test("planBankTopUp: only thin slots, emptiest first, Easy before Medium on a tie", () => {
  const plan = planBankTopUp(
    [slot("full", "easy", 12), slot("a", "medium", 0), slot("b", "easy", 4), slot("c", "easy", 0), slot("d", "easy", 10)],
    10,
    10,
  );
  assert.deepEqual(
    plan.map((row) => `${row.topicId}:${row.difficulty}`),
    ["c:easy", "a:medium", "b:easy"],
  );
});

test("planBankTopUp: respects the per-night limit and a zero limit", () => {
  const slots = Array.from({ length: 50 }, (_, index) => slot(`t${index}`, "easy", 0));
  assert.equal(planBankTopUp(slots, 10, 40).length, 40);
  assert.equal(planBankTopUp(slots, 10, 0).length, 0);
  assert.equal(planBankTopUp([], 10, 40).length, 0);
});

test("knownLevel: a Tamil or odd difficulty label is ignored instead of rejecting the question", () => {
  assert.equal(knownLevel("easy"), "easy");
  assert.equal(knownLevel(" Medium "), "medium");
  assert.equal(knownLevel("HARD"), "hard");
  assert.equal(knownLevel("எளிது"), undefined);
  assert.equal(knownLevel(3), undefined);
  assert.equal(knownLevel(undefined), undefined);
});

test("planBankTopUp: empty Hard slots are planned too, after equally thin Easy and Medium ones", () => {
  const slot = (difficulty: BankSlot["difficulty"], ready: number): BankSlot => ({ examId: "e", topicId: "t", difficulty, language: "ta", ready });
  const plan = planBankTopUp([slot("hard", 0), slot("medium", 0), slot("easy", 3), slot("easy", 0)], 10, 10);
  assert.deepEqual(plan.map((row) => `${row.difficulty}:${row.ready}`), ["easy:0", "medium:0", "hard:0", "easy:3"]);
});

test("batchSizes: live questions are split into near-equal parallel batches of at most the size", () => {
  assert.deepEqual(batchSizes(7, 4), [4, 3]);
  assert.deepEqual(batchSizes(5, 4), [3, 2]);
  assert.deepEqual(batchSizes(4, 4), [4]);
  assert.deepEqual(batchSizes(12, 4), [4, 4, 4]);
  assert.deepEqual(batchSizes(9, 4), [3, 3, 3]);
  assert.deepEqual(batchSizes(8), [8], "no size: one call (nightly jobs)");
  assert.deepEqual(batchSizes(0, 4), []);
  for (const count of [1, 6, 7, 11, 20]) assert.equal(batchSizes(count, 4).reduce((sum, n) => sum + n, 0), count);
});
