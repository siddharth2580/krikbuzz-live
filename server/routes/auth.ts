import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { config } from '../config.ts';
import { isUniqueViolation } from '../db/connection.ts';
import { createUser, findUserByEmail, findUserById, toPublicUser } from '../db/usersRepo.ts';
import { requireAuth, signAuthToken } from '../middleware/auth.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';

export const authRouter = Router();

// Basic RFC-practical email validation.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128; // Bounds bcrypt CPU work against oversized inputs.
const MIN_NAME_LENGTH = 2;
const MAX_NAME_LENGTH = 30;

// Precomputed dummy bcrypt hash used when logging in with an unknown email so response
// timing matches a real password mismatch (prevents timing-based email enumeration).
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('krikbuzz-dummy-timing-guard', config.bcryptSaltRounds);

// Rate limiting on both signup and login routes to slow brute-force & spam attempts.
const signupRateLimit = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 10,
  message: 'Too many signup attempts. Please wait a minute and try again.',
});

const loginRateLimit = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 15,
  message: 'Too many login attempts. Please wait a minute and try again.',
});

/**
 * POST /api/auth/signup
 * Body: { email, password, name }
 * Always assigns role 'fan', hashes password with bcrypt, and returns `{ token, user }`.
 */
authRouter.post('/auth/signup', signupRateLimit, async (req, res) => {
  const body = req.body as { email?: unknown; password?: unknown; name?: unknown } | undefined;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ error: 'Request body must be valid JSON.' });
    return;
  }

  const rawEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const rawPassword = typeof body.password === 'string' ? body.password : '';
  const rawName = typeof body.name === 'string' ? body.name.trim() : '';

  if (!EMAIL_PATTERN.test(rawEmail) || rawEmail.length > 254) {
    res.status(400).json({ error: 'Please provide a valid email address.' });
    return;
  }

  if (rawPassword.length < MIN_PASSWORD_LENGTH || rawPassword.length > MAX_PASSWORD_LENGTH) {
    res.status(400).json({
      error: `Password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters.`,
    });
    return;
  }

  if (rawName.length < MIN_NAME_LENGTH || rawName.length > MAX_NAME_LENGTH) {
    res.status(400).json({
      error: `Name must be between ${MIN_NAME_LENGTH} and ${MAX_NAME_LENGTH} characters.`,
    });
    return;
  }

  try {
    const existing = await findUserByEmail(rawEmail);
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    const passwordHash = await bcrypt.hash(rawPassword, config.bcryptSaltRounds);
    // Role is hardcoded to 'fan' so clients can never self-elevate to 'admin'.
    const created = await createUser({
      email: rawEmail,
      passwordHash,
      name: rawName,
      role: 'fan',
    });

    const user = toPublicUser(created);
    const token = signAuthToken(user);
    res.status(201).json({ token, user });
  } catch (err) {
    if (isUniqueViolation(err)) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error('[auth] Signup failed:', message);
    res.status(500).json({ error: 'Failed to create account.' });
  }
});

/**
 * POST /api/auth/login
 * Body: { email, password }
 * Verifies credentials using bcrypt and returns `{ token, user }`.
 * Always responds with 401 and a generic message on any credential mismatch.
 */
authRouter.post('/auth/login', loginRateLimit, async (req, res) => {
  const body = req.body as { email?: unknown; password?: unknown } | undefined;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ error: 'Request body must be valid JSON.' });
    return;
  }

  const rawEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const rawPassword = typeof body.password === 'string' ? body.password : '';

  if (!EMAIL_PATTERN.test(rawEmail) || rawPassword.length === 0 || rawPassword.length > MAX_PASSWORD_LENGTH) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  try {
    const account = await findUserByEmail(rawEmail);
    const hashToCompare = account?.passwordHash || DUMMY_PASSWORD_HASH;
    const isMatch = await bcrypt.compare(rawPassword, hashToCompare);

    if (!account || !isMatch) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const user = toPublicUser(account);
    const token = signAuthToken(user);
    res.status(200).json({ token, user });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[auth] Login failed:', message);
    res.status(500).json({ error: 'Failed to sign in.' });
  }
});

/**
 * GET /api/auth/me
 * Protected route used by the frontend on page load to restore the current user session.
 */
authRouter.get('/auth/me', requireAuth, async (req, res) => {
  try {
    const account = req.user ? await findUserById(req.user.id) : null;
    if (!account) {
      res.status(401).json({ error: 'Invalid or expired token.' });
      return;
    }
    res.json({ user: toPublicUser(account) });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[auth] Failed to load profile:', message);
    res.status(500).json({ error: 'Failed to load profile.' });
  }
});
