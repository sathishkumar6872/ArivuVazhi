const TAMIL_DIGIT = /[\u0BE6-\u0BEF]/g;

/** "௨௫%" → "25%". Exams print numbers as 0-9; AI writers sometimes use Tamil digits instead. */
export function westernDigits(text: string): string {
  return text.replace(TAMIL_DIGIT, (digit) => String(digit.charCodeAt(0) - 0x0be6));
}

/**
 * The Tamil language papers (General Tamil, Tamil Eligibility Test) may use and ask about Tamil
 * digits, so their questions keep them. "Tamil Nadu" history/geography subjects are not language papers.
 */
export function isTamilLanguageSubject(subject: { name?: string | null; nameEn?: string | null; nameTa?: string | null }) {
  const english = `${subject.name || ""} ${subject.nameEn || ""}`;
  if (/tamil/i.test(english)) return !/tamil\s*nadu/i.test(english);
  const tamil = `${subject.nameTa || ""} ${subject.name || ""}`;
  return /தமிழ்/.test(tamil) && !/தமிழ்\s?நா|தமிழக/.test(tamil);
}

/** A question's stem, options and explanation with 0-9 digits. */
export function withWesternDigits<T extends { stem: string; options: Array<{ key: string; text: string }>; explanation: string }>(q: T): T {
  return {
    ...q,
    stem: westernDigits(q.stem),
    options: q.options.map((option) => ({ ...option, text: westernDigits(option.text) })),
    explanation: westernDigits(q.explanation),
  };
}
