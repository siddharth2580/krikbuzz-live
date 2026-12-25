import { GoogleGenAI } from '@google/genai';

export interface ModerationResult {
  allowed: boolean;
  reason: string;
  source: 'local-blocklist' | 'gemini' | 'fallback';
}

const MODERATION_TIMEOUT_MS = 3000;

/**
 * Fast local blocklist checked BEFORE calling Gemini:
 * 1. Immediately catches obvious English and Hinglish abuse, insults, threats, sexual content, and spam.
 * 2. Keeps chat moderation working even when Gemini is unavailable, slow, or unconfigured.
 *
 * Word boundaries protect harmless cricket banter (e.g. "great shot", "terrible bowling",
 * "worst over", "class batting", "six", "balls").
 */
const LOCAL_BLOCK_PATTERNS: { pattern: RegExp; reason: string }[] = [
  // Threats & violence
  {
    pattern: /\b(kill\s+you|murder\s+you|i\s+will\s+kill|hope\s+you\s+die|go\s+die|kys)\b/i,
    reason: 'Threatening or violent language is not allowed.',
  },
  // Personal attacks, hate statements, and mild/common insults
  {
    pattern:
      /\b(i\s+hate\s+you|hate\s+you|shut\s+up|stfu|idiot|idiots|stupid|loser|losers|moron|dumbass|dumb|imbecile|trash|pathetic|worthless|clown|scum|jerk|fool|disgusting\s+person|you\s+suck|go\s+to\s+hell)\b/i,
    reason: 'Insults, name-calling, or personal attacks are not allowed.',
  },
  // English profanity & slurs
  {
    pattern:
      /\b(fuck|fucker|fucking|motherfucker|bitch|bastard|asshole|cunt|dickhead|dick|slut|whore|rape|rapist|nigger|nigga|faggot|retard|retarded|shithead|bullshit|piss\s+off|son\s+of\s+a\s+bitch)\b/i,
    reason: 'Abusive or offensive language is not allowed.',
  },
  // Common Hindi / Hinglish abuse & insults
  {
    pattern:
      /\b(chutiya|chutiye|chuitya|madarchod|maderchod|bhenchod|behenchod|bhosdi|bhosdike|bsdk|gandu|gaandu|harami|haramkhor|kamina|kamine|kuttiya|kutte|kutta|suar|ullu|nalayak|bewakoof|bevakoof|bewakuf|bakwas|tatti|lodu|laudu|loda|lauda|lund|randi|chodu|jhatu|gand|mc|bc|bkl|mkc|bkm|terimaa|teribehn|pagal|saala|sala|kameena|kameene|ghatiya)\b/i,
    reason: 'Abusive or insulting language is not allowed.',
  },
  // Sexual content
  {
    pattern: /\b(porn|xxx|nudes|sex\s+chat|onlyfans|escort\s+service|blowjob|boobs)\b/i,
    reason: 'Sexual content is not allowed.',
  },
  // Spam / scam links
  {
    pattern:
      /\b(free\s+bitcoin|crypto\s+giveaway|double\s+your\s+money|t\.me\/|bit\.ly\/|whatsapp\s*\+?\d)\b/i,
    reason: 'Spam or promotional links are not allowed.',
  },
  // Extreme repeated-character flooding (15+ identical non-whitespace chars in a row)
  {
    pattern: /(\S)\1{14,}/,
    reason: 'Spam or repetitive flooding is not allowed.',
  },
];

/**
 * Unambiguous multi-word/long phrases checked with ALL spaces removed so spaced-out
 * evasion like "i h a t e y o u" or "m a d a r c h o d" is caught without false positives.
 */
const COMPACT_BLOCK_PHRASES: { phrase: string; reason: string }[] = [
  { phrase: 'ihateyou', reason: 'Insults, name-calling, or personal attacks are not allowed.' },
  { phrase: 'killyou', reason: 'Threatening or violent language is not allowed.' },
  { phrase: 'shutup', reason: 'Insults, name-calling, or personal attacks are not allowed.' },
  { phrase: 'motherfucker', reason: 'Abusive or offensive language is not allowed.' },
  { phrase: 'madarchod', reason: 'Abusive or insulting language is not allowed.' },
  { phrase: 'bhenchod', reason: 'Abusive or insulting language is not allowed.' },
  { phrase: 'behenchod', reason: 'Abusive or insulting language is not allowed.' },
  { phrase: 'bhosdike', reason: 'Abusive or insulting language is not allowed.' },
  { phrase: 'chutiya', reason: 'Abusive or insulting language is not allowed.' },
  { phrase: 'asshole', reason: 'Abusive or offensive language is not allowed.' },
];

/**
 * Applies simple de-obfuscation rules so common tricks still match whole-word patterns:
 * - maps symbols/leetspeak (`@`->`a`, `1`/`!`->`i`, `0`->`o`, `3`->`e`, `$`/`5`->`s`, `4`->`a`, `7`->`t`)
 * - collapses punctuation to spaces
 * - returns:
 *   - `normalized`: clean spaced text with leet symbols decoded
 *   - `collapsed`: `normalized` with repeated consecutive letters collapsed (`idiiiot` -> `idiot`)
 *   - `despaced`: single-letter spaced-out evasion joined (`i d i o t` -> `idiot`)
 *   - `compact`: all spaces removed for checking `COMPACT_BLOCK_PHRASES`
 */
function buildNormalizedVariants(raw: string): {
  raw: string;
  normalized: string;
  collapsed: string;
  despaced: string;
  compact: string;
} {
  const lowered = raw
    .toLowerCase()
    .replace(/@/g, 'a')
    .replace(/4/g, 'a')
    .replace(/0/g, 'o')
    .replace(/[1!|]/g, 'i')
    .replace(/3/g, 'e')
    .replace(/[$5]/g, 's')
    .replace(/7/g, 't');

  // Keep t.me/ and bit.ly/ intact for link check on raw, while normalizing word boundaries.
  const normalized = lowered
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const collapsed = normalized.replace(/([a-z])\1+/g, '$1');

  // Join runs of single letters separated by spaces (e.g. "i d i o t" -> "idiot").
  const despaced = normalized.replace(/\b(?:[a-z]\s+){2,}[a-z]\b/g, (run) =>
    run.replace(/\s+/g, ''),
  );
  const despacedCollapsed = despaced.replace(/([a-z])\1+/g, '$1');
  const compact = collapsed.replace(/\s+/g, '');

  return {
    raw,
    normalized,
    collapsed,
    despaced: despacedCollapsed,
    compact,
  };
}

let cachedApiKey: string | null = null;
let cachedClient: GoogleGenAI | null = null;
let authErrorWarnedForKey: string | null = null;

function isAuthError(err: unknown): boolean {
  const status = (err as { status?: number; code?: number } | null)?.status ??
    (err as { code?: number } | null)?.code;
  if (status === 401 || status === 403) {
    return true;
  }
  const message = err instanceof Error ? err.message : String(err ?? '');
  return /\b(401|403|UNAUTHENTICATED|API_KEY_INVALID|ACCESS_TOKEN_TYPE_UNSUPPORTED|PERMISSION_DENIED)\b/i.test(
    message,
  );
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    console.warn(
      '[moderation] Warning: GEMINI_API_KEY is missing; falling back to local blocklist check only.',
    );
    return null;
  }

  // Reuse the SDK instance unless the environment key changes.
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedApiKey = apiKey;
    authErrorWarnedForKey = null;
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedClient;
}

/**
 * Runs the fast synchronous local keyword/phrase check across raw and de-obfuscated variants.
 */
export function runLocalModerationCheck(text: string): ModerationResult {
  const variants = buildNormalizedVariants(text);
  const candidates = [
    variants.raw,
    variants.normalized,
    variants.collapsed,
    variants.despaced,
  ];

  for (const entry of LOCAL_BLOCK_PATTERNS) {
    for (const candidate of candidates) {
      if (entry.pattern.test(candidate)) {
        return {
          allowed: false,
          reason: entry.reason,
          source: 'local-blocklist',
        };
      }
    }
  }

  for (const item of COMPACT_BLOCK_PHRASES) {
    if (variants.compact.includes(item.phrase)) {
      return {
        allowed: false,
        reason: item.reason,
        source: 'local-blocklist',
      };
    }
  }

  return { allowed: true, reason: '', source: 'local-blocklist' };
}

/**
 * Wraps a promise with a strict timeout and always clears the timer afterwards.
 */
async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Gemini moderation timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

/**
 * Parses Gemini's JSON moderation verdict strictly.
 * Returns null if the JSON cannot be parsed or lacks a boolean `allowed` field,
 * which callers treat as a failed Gemini call.
 */
function parseModerationVerdict(rawText: string | undefined): {
  allowed: boolean;
  reason: string;
} | null {
  if (!rawText) return null;
  const cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    const parsed = JSON.parse(cleaned) as { allowed?: unknown; reason?: unknown };
    if (typeof parsed.allowed !== 'boolean' || typeof parsed.reason !== 'string') {
      return null;
    }
    const reason =
      parsed.reason.trim().length > 0
        ? parsed.reason.trim().slice(0, 160)
        : parsed.allowed
          ? ''
          : 'Message violated chat community guidelines.';
    return { allowed: parsed.allowed, reason };
  } catch {
    return null;
  }
}

function logDecision(result: ModerationResult): void {
  const status = result.allowed ? 'allowed' : 'blocked';
  const suffix = result.reason ? ` reason=${JSON.stringify(result.reason)}` : '';
  console.log(`[moderation] path=${result.source} result=${status}${suffix}`);
}

/**
 * Two-stage chat moderation:
 * 1. Fast local keyword/phrase blocklist check (with simple de-obfuscation).
 * 2. Strict Gemini structured-JSON classification (temperature 0, 3s timeout).
 *
 * Logs exactly one decision line per message (`path=local-blocklist|gemini|fallback`).
 * Never logs `GEMINI_API_KEY`.
 */
export async function moderateChatMessage(text: string): Promise<ModerationResult> {
  // Stage 1: Fast local check (always runs first so abuse is blocked even if Gemini is down).
  const localResult = runLocalModerationCheck(text);
  if (!localResult.allowed) {
    logDecision(localResult);
    return localResult;
  }

  // Stage 2: Gemini AI moderation (server-side only via @google/genai Interactions API).
  const client = getGeminiClient();
  if (!client) {
    const fallback: ModerationResult = { allowed: true, reason: '', source: 'fallback' };
    logDecision(fallback);
    return fallback;
  }

  // If the current GEMINI_API_KEY was already rejected with 401/403, skip redundant
  // failing network round-trips until the key changes in the environment.
  if (cachedApiKey && authErrorWarnedForKey === cachedApiKey) {
    const fallback: ModerationResult = { allowed: true, reason: '', source: 'fallback' };
    logDecision(fallback);
    return fallback;
  }

  const model = (process.env.GEMINI_MODEL ?? '').trim() || 'gemini-2.5-flash';

  try {
    const interaction = await withTimeout(
      client.interactions.create({
        model,
        system_instruction:
          'You are a strict content moderator for a live cricket fan chat room. ' +
          'BLOCK any insult, name-calling, harassment, personal attack, hate, threat, sexual content, profanity, or spam — ' +
          'including mild insults directed at a person (such as idiot, stupid, loser, trash, moron, clown, shut up) and statements like "I hate you". ' +
          'ALLOW normal cricket banter, cheering, and criticism of play or performance (for example "Great shot!", "terrible bowling", "worst over", "awful drop"). ' +
          'Respond ONLY with strict JSON matching {"allowed": boolean, "reason": string}. ' +
          'Set reason to "" when allowed is true.',
        input: `Classify this fan chat message: ${JSON.stringify(text)}`,
        generation_config: {
          temperature: 0,
        },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              allowed: { type: 'boolean' },
              reason: { type: 'string' },
            },
            required: ['allowed', 'reason'],
          },
        },
      }),
      MODERATION_TIMEOUT_MS,
    );

    const verdict = parseModerationVerdict(interaction.output_text);
    if (!verdict) {
      throw new Error('Gemini returned unparseable moderation JSON');
    }

    const result: ModerationResult = {
      allowed: verdict.allowed,
      reason: verdict.reason,
      source: 'gemini',
    };
    logDecision(result);
    return result;
  } catch (err) {
    // Log only the short error reason — never print the API key or raw SDK headers.
    if (isAuthError(err)) {
      if (cachedApiKey && authErrorWarnedForKey !== cachedApiKey) {
        authErrorWarnedForKey = cachedApiKey;
        console.warn(
          '[moderation] Warning: GEMINI_API_KEY was rejected (401/403). Check the key in Settings > Secrets; falling back to local blocklist check only.',
        );
      }
    } else {
      const message = err instanceof Error ? err.message : 'Unknown moderation error';
      console.warn(`[moderation] Warning: Gemini call failed (${message}).`);
    }
    const fallback: ModerationResult = { allowed: true, reason: '', source: 'fallback' };
    logDecision(fallback);
    return fallback;
  }
}

/**
 * Resets cached SDK state (used by automated tests when toggling mocked env keys).
 */
export function resetModerationClientCache(): void {
  cachedApiKey = null;
  cachedClient = null;
  authErrorWarnedForKey = null;
}
