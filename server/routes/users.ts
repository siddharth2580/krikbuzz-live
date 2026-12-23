import { Router } from 'express';
import { createOrGetUser, findUserById } from '../db/usersRepo.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';

export const usersRouter = Router();

// Allow letters, numbers, spaces, and underscores (2-20 characters after trimming).
const DISPLAY_NAME_PATTERN = /^[a-zA-Z0-9_ ]{2,20}$/;
// Standard UUID format used for generated user IDs.
const USER_ID_PATTERN = /^[a-f0-9-]{8,64}$/i;

// Basic abuse protection: max 10 create/lookup requests per minute per IP.
const createUserRateLimit = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 10,
  message: 'Too many user creation attempts. Please wait a minute and try again.',
});

/**
 * POST /users
 * Body: { displayName: string }
 * Creates a lightweight passwordless user (201) or returns the existing one if the
 * display name is already taken (200).
 */
usersRouter.post('/users', createUserRateLimit, (req, res) => {
  const body = req.body as { displayName?: unknown } | undefined;
  if (!body || typeof body.displayName !== 'string') {
    res.status(400).json({ error: 'Field "displayName" is required and must be a string.' });
    return;
  }

  const trimmedName = body.displayName.trim();
  if (trimmedName.length < 2 || trimmedName.length > 20) {
    res.status(400).json({
      error: 'Display name must be between 2 and 20 characters.',
    });
    return;
  }

  if (!DISPLAY_NAME_PATTERN.test(trimmedName)) {
    res.status(400).json({
      error: 'Display name may only contain letters, numbers, spaces, and underscores.',
    });
    return;
  }

  try {
    const { user, created } = createOrGetUser(trimmedName);
    res.status(created ? 201 : 200).json({
      id: user.id,
      displayName: user.displayName,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[users] Failed to create/get user:', message);
    res.status(500).json({ error: 'Failed to save user.' });
  }
});

/**
 * GET /users/:id
 * Returns `{ id, displayName }` for a single user, or 404 if not found.
 */
usersRouter.get('/users/:id', (req, res) => {
  const userId = req.params.id;
  if (!USER_ID_PATTERN.test(userId)) {
    res.status(400).json({ error: 'Invalid user ID format.' });
    return;
  }

  try {
    const user = findUserById(userId);
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    res.json({
      id: user.id,
      displayName: user.displayName,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[users] Failed to fetch user:', message);
    res.status(500).json({ error: 'Failed to load user.' });
  }
});
