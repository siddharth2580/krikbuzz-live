import { GoogleGenAI } from '@google/genai';
import type { MatchFacts } from '../db/matchFactsRepo.ts';
import { verifyAnswerNumbers } from './askGuardrail.ts';

/** Strict per-call timeout (6 seconds) so hanging Gemini requests fail cleanly with 503. */
export const ASK_TIMEOUT_MS = 6000;

/** Exact response requested when match facts cannot answer the user's question. */
export const MISSING_DATA_ANSWER = "I don't have that information in this match's data.";

/** Thrown whenever Gemini is unavailable, misconfigured, or times out (mapped to HTTP 503). */
export class AskServiceUnavailableError extends Error {
  constructor(message = 'Ask the Match is temporarily unavailable. Please try again in a moment.') {
    super(message);
    this.name = 'AskServiceUnavailableError';
  }
}

let cachedApiKey: string | null = null;
let cachedClient: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }

  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedApiKey = apiKey;
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedClient;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Gemini ask timed out after ${timeoutMs}ms`));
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

function cleanPlainText(raw: string | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

const STRICT_SYSTEM_INSTRUCTION =
  'You are a strict, factual live cricket match Q&A assistant. ' +
  'Answer in 1 to 2 concise plain-text sentences using ONLY the JSON match facts provided. ' +
  'NEVER calculate, sum, estimate, round, or invent any number — quote numbers EXACTLY as given in the facts. ' +
  `If the facts cannot answer the question, reply with EXACTLY: "${MISSING_DATA_ANSWER}" ` +
  'Refuse unrelated questions, opinions, comparisons outside this match, and predictions about what will happen next. ' +
  'Do not use markdown, bullet lists, or emojis.';

/**
 * Answers a fan's question strictly from SQL-derived `facts` using Gemini,
 * then enforces the post-generation numeric verification guardrail.
 */
export async function answerMatchQuestion(
  facts: MatchFacts,
  question: string,
): Promise<{ answer: string; verified: boolean }> {
  const client = getGeminiClient();
  if (!client) {
    console.warn('[ask] Warning: GEMINI_API_KEY is missing or unset.');
    throw new AskServiceUnavailableError();
  }

  const model = (process.env.GEMINI_MODEL ?? '').trim() || 'gemini-2.5-flash';
  const supportsTemperature = !/^gemini-(helium|4-)/i.test(model);

  try {
    const interaction = await withTimeout(
      client.interactions.create({
        model,
        system_instruction: STRICT_SYSTEM_INSTRUCTION,
        input: JSON.stringify({ facts, question }),
        ...(supportsTemperature ? { generation_config: { temperature: 0 } } : {}),
        store: false,
      }),
      ASK_TIMEOUT_MS,
    );

    const rawAnswer = cleanPlainText(interaction.output_text);
    if (!rawAnswer) {
      throw new Error('Gemini returned an empty answer');
    }

    // Post-generation guardrail: replace answer if any number is not in `facts` or `question`.
    const check = verifyAnswerNumbers(rawAnswer, facts, question);
    if (!check.verified) {
      console.warn(
        `[ask] Guardrail replaced answer with unverified number(s): ${check.unverifiedNumbers.join(', ')}`,
      );
    }

    return {
      answer: check.safeAnswer,
      verified: check.verified,
    };
  } catch (err) {
    // Log only a concise message — never log GEMINI_API_KEY or raw SDK headers.
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.warn(`[ask] Warning: Gemini call failed (${message}).`);
    throw new AskServiceUnavailableError();
  }
}

/** Resets the cached Gemini client (used by automated tests). */
export function resetAskClientCache(): void {
  cachedApiKey = null;
  cachedClient = null;
}
