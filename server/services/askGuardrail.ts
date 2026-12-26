/**
 * Exact fallback sentence returned whenever the post-generation number guardrail
 * detects a numeric value that cannot be traced back to the SQL facts or question.
 */
export const UNVERIFIED_ANSWER_FALLBACK = "I can't verify that from the match data.";

/**
 * Normalizes a numeric token by removing thousands separators (e.g. "1,250" -> "1250").
 * Preserves decimals such as "2.3" or "8.50".
 */
function normalizeNumberToken(token: string): string {
  return token.replace(/,/g, '');
}

/**
 * Extracts every numeric token (integers and decimals) from arbitrary text.
 * Examples:
 * - "India are 42/2 in 4.3 overs (RR 9.33)" -> ["42", "2", "4.3", "9.33"]
 * - "1,200 runs" -> ["1200"]
 */
export function extractNumbers(text: string): string[] {
  const matches = text.match(/\d{1,3}(?:,\d{3})*(?:\.\d+)?|\d+(?:\.\d+)?/g);
  if (!matches) return [];
  return matches.map(normalizeNumberToken);
}

/**
 * Recursively collects all numeric tokens appearing inside any string or number field
 * of the grounding `facts` object (never inventing or re-computing extra numbers).
 */
function collectAllowedNumbers(value: unknown, allowed: Set<string>): void {
  if (typeof value === 'number') {
    if (Number.isFinite(value)) {
      allowed.add(normalizeNumberToken(String(Math.abs(value))));
    }
    return;
  }

  if (typeof value === 'string') {
    for (const num of extractNumbers(value)) {
      allowed.add(num);
    }
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      collectAllowedNumbers(item, allowed);
    }
    return;
  }

  if (value && typeof value === 'object') {
    for (const nested of Object.values(value)) {
      collectAllowedNumbers(nested, allowed);
    }
  }
}

/**
 * Post-generation guardrail for "Ask the Match".
 *
 * Extracts every number in `answer` and checks it against the exact numbers present
 * in `facts` or `question`. If even one number cannot be verified, the entire answer
 * is replaced with `UNVERIFIED_ANSWER_FALLBACK`.
 */
export function verifyAnswerNumbers(
  answer: string,
  facts: unknown,
  question: string,
): { safeAnswer: string; verified: boolean; unverifiedNumbers: string[] } {
  const answerNumbers = extractNumbers(answer);
  if (answerNumbers.length === 0) {
    return { safeAnswer: answer, verified: true, unverifiedNumbers: [] };
  }

  const allowed = new Set<string>();
  collectAllowedNumbers(facts, allowed);
  for (const num of extractNumbers(question)) {
    allowed.add(num);
  }

  // Also allow canonical float forms for decimal tokens (e.g. "8.50" in facts allows "8.5").
  // Whole integers remain exact so e.g. "4" never matches "42".
  const allowedCanonicalDecimals = new Set<string>();
  for (const token of allowed) {
    if (token.includes('.')) {
      const parsed = Number(token);
      if (Number.isFinite(parsed)) {
        allowedCanonicalDecimals.add(String(parsed));
      }
    }
  }

  const unverifiedNumbers: string[] = [];
  for (const token of answerNumbers) {
    if (allowed.has(token)) continue;

    if (token.includes('.')) {
      const parsed = Number(token);
      if (Number.isFinite(parsed) && allowedCanonicalDecimals.has(String(parsed))) {
        continue;
      }
    }

    unverifiedNumbers.push(token);
  }

  if (unverifiedNumbers.length > 0) {
    return {
      safeAnswer: UNVERIFIED_ANSWER_FALLBACK,
      verified: false,
      unverifiedNumbers,
    };
  }

  return { safeAnswer: answer, verified: true, unverifiedNumbers: [] };
}
