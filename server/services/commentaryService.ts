import { GoogleGenAI } from '@google/genai';
import type { BallEvent } from '../types.ts';

/** Strict per-call timeout so slow Gemini responses never linger in the background. */
export const COMMENTARY_TIMEOUT_MS = 4000;
/** Hard cap on simultaneous in-flight Gemini commentary requests. */
export const MAX_CONCURRENT_COMMENTARY_CALLS = 3;
/** Requested word ceiling for every single-line AI commentary call. */
const MAX_COMMENTARY_WORDS = 25;

/** Cooldown after a 429 quota error so we stop hammering an exhausted API until retry time. */
const QUOTA_COOLDOWN_MS = 60_000;
/** Max cached `(matchId:seq)` keys kept in memory so the same ball is never generated twice. */
const MAX_SEQ_CACHE_SIZE = 2000;

export type CommentaryMode = 'important' | 'all';

let cachedApiKey: string | null = null;
let cachedClient: GoogleGenAI | null = null;
let authErrorWarnedForKey: string | null = null;
let quotaCooldownUntil = 0;
let startupConfigLogged = false;
let inFlightCalls = 0;
const generatedSeqCache = new Set<string>();

/**
 * Reads `COMMENTARY_MODE` from env: `"all"` for every ball, or `"important"` (default)
 * for wickets, fours, sixes, wides, no-balls, and the last legal ball of each over.
 */
export function getCommentaryMode(): CommentaryMode {
  return (process.env.COMMENTARY_MODE ?? '').trim().toLowerCase() === 'all'
    ? 'all'
    : 'important';
}

/**
 * Returns true when a ball qualifies as "interesting" for quota-safe AI commentary:
 * wickets, fours, sixes, wides, no-balls, and the last legal ball of every over.
 */
export function isInterestingBall(ball: BallEvent): boolean {
  if (ball.isWicket) return true;
  if (ball.runs === 4 || ball.runs === 6) return true;
  if (ball.extras === 'wide' || ball.extras === 'no-ball') return true;
  if (ball.isLegalDelivery && ball.ballInOver === 6) return true;
  return false;
}

/**
 * Decides whether a ball should attempt Gemini AI commentary based on mode,
 * existing persisted `ai_commentary` (after restarts), and the in-memory `seq` cache.
 */
export function shouldGenerateAiCommentary(
  ball: BallEvent,
  mode: CommentaryMode = getCommentaryMode(),
): boolean {
  if (ball.ai_commentary) return false;
  if (generatedSeqCache.has(`${ball.matchId}:${ball.seq}`)) return false;
  return mode === 'all' || isInterestingBall(ball);
}

function rememberBallSeq(matchId: string, seq: number): void {
  const key = `${matchId}:${seq}`;
  if (generatedSeqCache.has(key)) return;
  generatedSeqCache.add(key);
  if (generatedSeqCache.size > MAX_SEQ_CACHE_SIZE) {
    const oldest = generatedSeqCache.values().next().value;
    if (oldest !== undefined) {
      generatedSeqCache.delete(oldest);
    }
  }
}

/**
 * Logs once at server startup whether GEMINI_API_KEY and GEMINI_MODEL are set.
 * Never logs the API key or its value — only whether it is present and the model name.
 */
export function logCommentaryStartupConfig(): void {
  if (startupConfigLogged) return;
  startupConfigLogged = true;

  const rawKey = (process.env.GEMINI_API_KEY ?? '').trim();
  const hasKey = Boolean(rawKey && rawKey !== 'MY_GEMINI_API_KEY');
  const rawModel = (process.env.GEMINI_MODEL ?? '').trim();
  const modelLabel = rawModel || 'unset (default: gemini-2.5-flash)';

  console.log(
    `[commentary] Startup config: GEMINI_API_KEY=${hasKey ? 'set' : 'missing'}, GEMINI_MODEL=${modelLabel}, COMMENTARY_MODE=${getCommentaryMode()}`,
  );
}

function getErrorStatus(err: unknown): number | undefined {
  const status =
    (err as { status?: number; code?: number } | null)?.status ??
    (err as { code?: number } | null)?.code;
  return typeof status === 'number' ? status : undefined;
}

function isAuthError(err: unknown): boolean {
  const status = getErrorStatus(err);
  if (status === 401 || status === 403) {
    return true;
  }
  const message = err instanceof Error ? err.message : String(err ?? '');
  return /\b(401|403|UNAUTHENTICATED|API_KEY_INVALID|ACCESS_TOKEN_TYPE_UNSUPPORTED|PERMISSION_DENIED)\b/i.test(
    message,
  );
}

function isQuotaError(err: unknown): boolean {
  const status = getErrorStatus(err);
  if (status === 429) {
    return true;
  }
  const message = err instanceof Error ? err.message : String(err ?? '');
  return /\b(429|RESOURCE_EXHAUSTED)\b|rate limit|quota/i.test(message);
}

/**
 * Converts any commentary error into a short, log-safe reason string.
 * Never includes the API key or raw SDK request headers.
 */
export function classifyCommentaryError(err: unknown): string {
  if (isAuthError(err)) return 'auth 401/403';
  if (isQuotaError(err)) return 'quota 429';

  const status = getErrorStatus(err);
  const message = (err instanceof Error ? err.message : String(err ?? '')).trim();

  if (status === 404 || /\b(404|NOT_FOUND)\b|model.*not found/i.test(message)) {
    return 'model not found';
  }
  if (/timed out|timeout|aborted|AbortError/i.test(message)) {
    return 'timeout';
  }
  if (err instanceof SyntaxError || /\bJSON\b/i.test(message)) {
    return 'bad JSON';
  }
  if (/empty commentary/i.test(message)) {
    return 'empty output';
  }
  if (status && status >= 500) {
    return `server error ${status}`;
  }

  // Strip any accidental secret values if a message ever echoed them.
  const secretKey = (process.env.GEMINI_API_KEY ?? '').trim();
  const safe = secretKey ? message.replaceAll(secretKey, '[redacted]') : message;
  const compact = safe.replace(/\s+/g, ' ').slice(0, 80);
  return compact || 'unknown error';
}

function recordBackgroundFailure(err: unknown): void {
  if (isAuthError(err) && cachedApiKey) {
    authErrorWarnedForKey = cachedApiKey;
  } else if (isQuotaError(err)) {
    quotaCooldownUntil = Math.max(quotaCooldownUntil, Date.now() + QUOTA_COOLDOWN_MS);
  }
}

/**
 * Lazily initializes the server-side `@google/genai` client.
 * Never logs `GEMINI_API_KEY`.
 */
function getGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }

  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedApiKey = apiKey;
    authErrorWarnedForKey = null;
    quotaCooldownUntil = 0;
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedClient;
}

/**
 * Wraps a promise with a strict timeout and always clears the timer in `finally`.
 * Also observes late rejections from the underlying SDK promise so a 429/401 masked
 * by internal SDK retries still records the real failure reason for subsequent balls.
 */
async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  let timedOut = false;

  const observedPromise = promise.then(
    (value) => value,
    (err: unknown) => {
      if (timedOut) {
        recordBackgroundFailure(err);
        return undefined as T;
      }
      throw err;
    },
  );

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new Error(`Gemini commentary timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([observedPromise, timeoutPromise]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

/**
 * Cleans Gemini output into a single plain-text line capped at 25 words.
 * Strips surrounding quotes, markdown markers, and extra whitespace/newlines.
 */
function sanitizeCommentary(rawText: string | undefined): string | null {
  if (!rawText) return null;

  const singleLine = rawText
    .replace(/[\r\n]+/g, ' ')
    .replace(/[*_`#>]/g, '')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!singleLine) return null;

  const words = singleLine.split(' ');
  if (words.length <= MAX_COMMENTARY_WORDS) {
    return singleLine;
  }
  return words.slice(0, MAX_COMMENTARY_WORDS).join(' ').replace(/[,;:\-]+$/, '');
}

/**
 * Builds the strict ball-only prompt payload so Gemini can ONLY reference fields
 * present on this exact delivery (no invented stats, scores, or career facts).
 */
export function buildCommentaryInput(ball: BallEvent): string {
  const factLine = [
    `over: ${ball.overLabel}`,
    `bowler: ${ball.bowler}`,
    `batsman: ${ball.batsman}`,
    `runs: ${ball.runs}`,
    `extras: ${ball.extras}`,
    `extraRuns: ${ball.extraRuns}`,
    `wicketType: ${ball.isWicket ? (ball.wicketType ?? 'out') : 'none'}`,
  ].join(', ');

  return `Ball data: ${factLine}. Write one line of live cricket commentary using ONLY these facts.`;
}

/**
 * Generates ONE plain-text commentary line for a single ball via Gemini.
 *
 * Logs exactly one line per attempt:
 * - `commentary ok seq=N`
 * - `commentary failed seq=N reason=<short error>`
 *
 * Safeguards:
 * - Concurrency cap: max 3 calls at once; skips immediately if full (`queue full`).
 * - Timeout: aborts waiting after 4 seconds and keeps the template line (`timeout`).
 * - Quota cooldown: pauses 60s after a 429 so commentary recovers automatically after reset.
 * - Never throws — returns `null` on skip/failure so callers fall back to template commentary.
 */
export async function generateAiCommentary(ball: BallEvent): Promise<string | null> {
  // Never regenerate a ball that already has persisted AI commentary or was already attempted.
  if (ball.ai_commentary || generatedSeqCache.has(`${ball.matchId}:${ball.seq}`)) {
    return null;
  }

  // Respect COMMENTARY_MODE ("important" by default, or "all").
  if (getCommentaryMode() !== 'all' && !isInterestingBall(ball)) {
    return null;
  }

  if (inFlightCalls >= MAX_CONCURRENT_COMMENTARY_CALLS) {
    console.warn(`commentary failed seq=${ball.seq} reason=queue full`);
    return null;
  }

  const client = getGeminiClient();
  if (!client) {
    console.warn(`commentary failed seq=${ball.seq} reason=missing key`);
    return null;
  }

  // Avoid repeated failing calls if the current key already returned 401/403.
  if (cachedApiKey && authErrorWarnedForKey === cachedApiKey) {
    console.warn(`commentary failed seq=${ball.seq} reason=auth 401/403`);
    return null;
  }

  // While in 429 cooldown, skip commentary calls completely to preserve quota for chat & Ask.
  if (quotaCooldownUntil > Date.now()) {
    console.warn(`commentary failed seq=${ball.seq} reason=quota 429`);
    return null;
  }

  const model = (process.env.GEMINI_MODEL ?? '').trim() || 'gemini-2.5-flash';
  rememberBallSeq(ball.matchId, ball.seq);
  inFlightCalls += 1;

  try {
    const interaction = await withTimeout(
      client.interactions.create({
        model,
        system_instruction:
          'You are a crisp live cricket commentator. Write EXACTLY ONE sentence of exciting, plain-text commentary (maximum 25 words, no quotes, no markdown, no emojis). ' +
          'Use ONLY the ball data provided (batsman, bowler, runs, extras, wicket type, over). ' +
          'NEVER mention scores, strike rates, career stats, venue facts, match situation, or anything not in that data.',
        input: buildCommentaryInput(ball),
        generation_config: {
          temperature: 0.7,
        },
        store: false,
      }),
      COMMENTARY_TIMEOUT_MS,
    );

    const text = sanitizeCommentary(interaction.output_text);
    if (!text) {
      throw new Error('Gemini returned empty commentary text');
    }
    quotaCooldownUntil = 0;
    console.log(`commentary ok seq=${ball.seq}`);
    return text;
  } catch (err) {
    recordBackgroundFailure(err);
    const reason = classifyCommentaryError(err);
    console.warn(`commentary failed seq=${ball.seq} reason=${reason}`);
    return null;
  } finally {
    inFlightCalls = Math.max(0, inFlightCalls - 1);
  }
}

/** Exposes current in-flight count for automated tests. */
export function getInFlightCommentaryCount(): number {
  return inFlightCalls;
}

/** Resets cached client/warning state (used by automated tests). */
export function resetCommentaryClientCache(): void {
  cachedApiKey = null;
  cachedClient = null;
  authErrorWarnedForKey = null;
  quotaCooldownUntil = 0;
  startupConfigLogged = false;
  inFlightCalls = 0;
  generatedSeqCache.clear();
}
