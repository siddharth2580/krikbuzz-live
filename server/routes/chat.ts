import { Router } from 'express';
import { getRecentChatMessages, insertChatMessage } from '../db/chatRepo.ts';
import { matchExists } from '../db/matchesRepo.ts';
import { requireAuth } from '../middleware/auth.ts';
import { checkAndConsumeChatRateLimit } from '../services/chatRateLimiter.ts';
import { matchStore } from '../services/matchStore.ts';
import { moderateChatMessage } from '../services/moderationService.ts';

export const chatRouter = Router();

const VALID_MATCH_ID = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_MESSAGE_LENGTH = 200;
const DEFAULT_CHAT_LIMIT = 50;
const MAX_CHAT_LIMIT = 100;

/**
 * POST /api/matches/:id/chat
 * Body: { text: string }
 *
 * Pipeline:
 * 1. Require valid Bearer JWT (401 otherwise).
 * 2. Validate match ID and trimmed text length 1..200 chars (400 otherwise).
 * 3. Enforce per-user sliding-window rate limit: max 5 messages per 10s (429 + retryAfterSeconds).
 * 4. Run two-stage moderation (fast local blocklist -> Gemini with 3s timeout fallback).
 *    If blocked, return 422 { error: "Message blocked by moderation", reason } without saving or broadcasting.
 * 5. Persist to PostgreSQL and broadcast asynchronously over WebSocket to the match room.
 */
chatRouter.post('/matches/:id/chat', requireAuth, async (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID.test(matchId)) {
    res.status(400).json({ error: 'Invalid match ID format.' });
    return;
  }

  const existsInMemory = Boolean(matchStore.getRecord(matchId));
  if (!existsInMemory && !(await matchExists(matchId))) {
    res.status(404).json({ error: `Match "${matchId}" not found.` });
    return;
  }

  const body = req.body as { text?: unknown } | undefined;
  if (!body || typeof body.text !== 'string') {
    res.status(400).json({ error: 'Field "text" must be a non-empty string.' });
    return;
  }

  const trimmed = body.text.trim();
  if (trimmed.length < 1 || trimmed.length > MAX_MESSAGE_LENGTH) {
    res.status(400).json({
      error: `Message must be between 1 and ${MAX_MESSAGE_LENGTH} characters.`,
    });
    return;
  }

  // Enforce sliding-window rate limit BEFORE calling Gemini to protect quota and keep chat calm.
  const rateResult = checkAndConsumeChatRateLimit(req.user!.id);
  if (!rateResult.allowed) {
    res.setHeader('Retry-After', String(rateResult.retryAfterSeconds));
    res.status(429).json({
      error: 'Too many messages. Please slow down.',
      retryAfterSeconds: rateResult.retryAfterSeconds,
    });
    return;
  }

  const moderation = await moderateChatMessage(trimmed);
  if (!moderation.allowed) {
    res.status(422).json({
      error: 'Message blocked by moderation',
      reason: moderation.reason || 'Message violated chat guidelines.',
    });
    return;
  }

  try {
    const savedMessage = await insertChatMessage({
      matchId,
      userId: req.user!.id,
      userName: req.user!.name,
      text: trimmed,
    });

    // Non-blocking fan-out: matchStore.emitChatMessage schedules via setImmediate.
    matchStore.emitChatMessage(matchId, savedMessage);
    res.status(201).json({ message: savedMessage });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[chat] Failed to save chat message for "${matchId}":`, message);
    res.status(500).json({ error: 'Failed to save message.' });
  }
});

/**
 * GET /api/matches/:id/chat?limit=50
 * Public endpoint returning the latest chat messages ordered oldest-first.
 * Exposes display name only — never email addresses or password hashes.
 */
chatRouter.get('/matches/:id/chat', async (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID.test(matchId)) {
    res.status(400).json({ error: 'Invalid match ID format.' });
    return;
  }

  const existsInMemory = Boolean(matchStore.getRecord(matchId));
  if (!existsInMemory && !(await matchExists(matchId))) {
    res.status(404).json({ error: `Match "${matchId}" not found.` });
    return;
  }

  let limit = DEFAULT_CHAT_LIMIT;
  const rawLimit = req.query.limit;
  if (rawLimit !== undefined && rawLimit !== '') {
    if (typeof rawLimit !== 'string' || !/^\d+$/.test(rawLimit)) {
      res.status(400).json({ error: 'Query parameter "limit" must be a positive integer.' });
      return;
    }
    const parsed = Number.parseInt(rawLimit, 10);
    if (parsed < 1) {
      res.status(400).json({ error: 'Query parameter "limit" must be at least 1.' });
      return;
    }
    limit = Math.min(parsed, MAX_CHAT_LIMIT);
  }

  try {
    const messages = await getRecentChatMessages(matchId, limit);
    res.json({ messages });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[chat] Failed to load chat messages for "${matchId}":`, message);
    res.status(500).json({ error: 'Failed to load chat messages.' });
  }
});
