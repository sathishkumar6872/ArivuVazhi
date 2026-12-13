import assert from "node:assert/strict";
import test from "node:test";
import { aiUsageFields, noteAiCall, withAiUsage } from "./ai-usage.js";

test("aiUsageFields uses real counts when the provider reported them", () => {
  const fields = aiUsageFields(500, [
    { model: "gpt-5.6-luna", inputTokens: 1200, outputTokens: 300 },
    { model: "gpt-5.6-luna", inputTokens: 800, outputTokens: 200 },
  ]);
  assert.deepEqual(fields, { tokens: 2500, model: "gpt-5.6-luna", inputTokens: 2000, outputTokens: 500 });
});

test("aiUsageFields keeps the estimate when there are no real counts", () => {
  assert.deepEqual(aiUsageFields(500), { tokens: 500, model: "", inputTokens: 0, outputTokens: 0 });
  assert.deepEqual(aiUsageFields(500, [{ model: "gpt-5.6-sol", inputTokens: 0, outputTokens: 0 }]), {
    tokens: 500,
    model: "gpt-5.6-sol",
    inputTokens: 0,
    outputTokens: 0,
  });
});

test("aiUsageFields lists each model once", () => {
  const fields = aiUsageFields(0, [
    { model: "gpt-5.6-luna", inputTokens: 1, outputTokens: 1 },
    { model: "gpt-5.6-sol", inputTokens: 1, outputTokens: 1 },
    { model: "gpt-5.6-luna", inputTokens: 1, outputTokens: 1 },
  ]);
  assert.equal(fields.model, "gpt-5.6-luna, gpt-5.6-sol");
});

test("withAiUsage counts only its own calls, also across awaits and in parallel", async () => {
  const call = (model: string) => async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    noteAiCall({ model, inputTokens: 10, outputTokens: 5 });
    return model;
  };
  const [a, b] = await Promise.all([withAiUsage(call("a")), withAiUsage(call("b"))]);
  assert.deepEqual(a.calls.map((c) => c.model), ["a"]);
  assert.deepEqual(b.calls.map((c) => c.model), ["b"]);

  const outer = await withAiUsage(async () => {
    noteAiCall({ model: "outer", inputTokens: 1, outputTokens: 1 });
    const inner = await withAiUsage(call("inner"));
    return inner.calls.length;
  });
  assert.equal(outer.value, 1);
  assert.deepEqual(outer.calls.map((c) => c.model), ["outer"]);

  // Outside any scope nothing is collected and nothing breaks.
  noteAiCall({ model: "loose", inputTokens: 1, outputTokens: 1 });
});
