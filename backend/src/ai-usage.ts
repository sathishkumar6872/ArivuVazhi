import { AsyncLocalStorage } from "node:async_hooks";

/** Real usage ChatGPT reported for one call. */
export type AiCallUsage = { model: string; inputTokens: number; outputTokens: number };

/** What an AiUsage row stores about the model and real token counts. */
export type AiUsageFields = { tokens: number; model: string; inputTokens: number; outputTokens: number };

const scope = new AsyncLocalStorage<AiCallUsage[]>();

/** Called after each successful ChatGPT call; counted by the nearest withAiUsage around it. */
export function noteAiCall(call: AiCallUsage) {
  scope.getStore()?.push(call);
}

/** Runs fn and adds up the real usage of the ChatGPT calls made inside it (not inside a nested withAiUsage). */
export async function withAiUsage<T>(fn: () => Promise<T>): Promise<{ value: T; calls: AiCallUsage[] }> {
  const calls: AiCallUsage[] = [];
  const value = await scope.run(calls, fn);
  return { value, calls };
}

/**
 * Fields for an AiUsage row. With real counts, tokens = input + output;
 * otherwise tokens keeps the text-length estimate and model/input/output stay empty.
 */
export function aiUsageFields(estimatedTokens: number, calls: AiCallUsage[] = []): AiUsageFields {
  const models = [...new Set(calls.map((call) => call.model).filter(Boolean))];
  const inputTokens = calls.reduce((sum, call) => sum + call.inputTokens, 0);
  const outputTokens = calls.reduce((sum, call) => sum + call.outputTokens, 0);
  const real = inputTokens + outputTokens;
  return { tokens: real > 0 ? real : estimatedTokens, model: models.join(", "), inputTokens, outputTokens };
}
