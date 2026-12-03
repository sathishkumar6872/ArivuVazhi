/**
 * Helpers that keep practice starts fast:
 *  - singleFlight: identical requests that arrive together share one result (double taps,
 *    retries while the first call is still running) instead of generating twice;
 *  - planBankTopUp: which topic / level / language slots of the shared question bank are
 *    thin, so the nightly job can fill them before a student has to wait on live AI.
 */

/** Run `work` once per key at a time; callers with the same key while it runs get the same promise. */
export function singleFlight<T>(inFlight: Map<string, Promise<T>>, key: string, work: () => Promise<T>): Promise<T> {
  const running = inFlight.get(key);
  if (running) return running;
  const promise = (async () => {
    try {
      return await work();
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, promise);
  return promise;
}

export type BankSlot = {
  examId: string;
  topicId: string;
  difficulty: "easy" | "medium" | "hard";
  language: "en" | "ta";
  /** Published shared questions already in this slot. */
  ready: number;
};

/** Thin slots first (fewest questions), at most `limit` of them; slots at or above `target` are left alone. */
export function planBankTopUp(slots: BankSlot[], target: number, limit: number): BankSlot[] {
  return slots
    .filter((slot) => slot.ready < target)
    .sort((a, b) => a.ready - b.ready || (a.difficulty === b.difficulty ? 0 : a.difficulty === "easy" ? -1 : 1))
    .slice(0, Math.max(0, limit));
}

/** "easy" / "medium" / "hard" (any case), else undefined: the AI's own level label is only a hint. */
export function knownLevel(value: unknown): "easy" | "medium" | "hard" | undefined {
  const level = typeof value === "string" ? value.trim().toLowerCase() : "";
  return level === "easy" || level === "medium" || level === "hard" ? level : undefined;
}
