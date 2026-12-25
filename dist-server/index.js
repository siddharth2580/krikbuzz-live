// server/index.ts
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express2 from "express";

// server/app.ts
import express from "express";

// server/config.ts
import crypto from "node:crypto";
import dotenv from "dotenv";
dotenv.config();
function parsePositiveInt(raw, fallback) {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
function parseOrigins(raw) {
  if (!raw) return [];
  return raw.split(",").map((origin) => origin.trim()).filter((origin) => origin.length > 0);
}
var nodeEnv = process.env.NODE_ENV || "development";
function resolveJwtSecret() {
  const raw = process.env.JWT_SECRET?.trim();
  if (raw && raw.length >= 16) {
    return raw;
  }
  if (raw && raw.length > 0 && nodeEnv !== "production") {
    return raw;
  }
  if (nodeEnv === "production") {
    throw new Error("JWT_SECRET environment variable (min 16 characters) is required in production.");
  }
  console.warn(
    "[config] JWT_SECRET not set; using an ephemeral random secret for this process. Set JWT_SECRET in .env to persist logins across restarts."
  );
  return crypto.randomBytes(32).toString("hex");
}
var config = {
  port: parsePositiveInt(process.env.PORT, 3e3),
  nodeEnv,
  demoMatchId: "demo",
  demoBallIntervalMs: parsePositiveInt(process.env.DEMO_BALL_INTERVAL_MS, 3e3),
  maxBallHistory: parsePositiveInt(process.env.MAX_BALL_HISTORY, 300),
  /** Maximum balls returned by GET /api/matches/:id/balls?since=<seq> and WS replay. */
  maxBallsSinceLimit: 5e3,
  /** Number of recent balls loaded from PostgreSQL on server restart. */
  restoreBallLimit: 500,
  /** PostgreSQL connection string (read strictly from DATABASE_URL env var). */
  databaseUrl: (process.env.DATABASE_URL ?? "").trim(),
  /** Signing secret for JWT tokens. */
  jwtSecret: resolveJwtSecret(),
  /** JWT lifetime (7 days as required). */
  jwtExpiresIn: "7d",
  /** bcrypt work factor for password hashing. */
  bcryptSaltRounds: 10,
  /** Optional admin seed credentials read exclusively from environment variables. */
  adminEmail: process.env.ADMIN_EMAIL?.trim().toLowerCase() || "",
  adminPassword: process.env.ADMIN_PASSWORD || "",
  totalOvers: 20,
  maxWickets: 10,
  ballsPerOver: 6,
  allowedOrigins: parseOrigins(process.env.ALLOWED_ORIGINS),
  wsPath: "/ws",
  wsHeartbeatMs: 3e4
};

// server/routes/auth.ts
import bcrypt from "bcryptjs";
import { Router } from "express";

// server/db/connection.ts
import { Pool } from "pg";
var poolInstance = null;
var VALID_SCHEMA_NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
function assertDatabaseUrl() {
  const url = (process.env.DATABASE_URL ?? "").trim();
  if (!url) {
    throw new Error(
      "DATABASE_URL environment variable is required to connect to PostgreSQL. Set DATABASE_URL in your environment or Settings > Secrets."
    );
  }
  return url;
}
function resolveSslConfig(connectionString) {
  try {
    const parsed = new URL(connectionString);
    const sslMode = (parsed.searchParams.get("sslmode") ?? "").toLowerCase();
    if (sslMode === "disable") {
      return false;
    }
    const isLocalHost = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "::1";
    if (isLocalHost && sslMode !== "require" && sslMode !== "verify-full" && sslMode !== "verify-ca") {
      return false;
    }
  } catch {
  }
  return { rejectUnauthorized: false };
}
function resolveTestSchema() {
  const rawSchema = (process.env.PG_SCHEMA ?? "").trim();
  if (!rawSchema) return null;
  if (!VALID_SCHEMA_NAME.test(rawSchema)) {
    throw new Error("PG_SCHEMA contains invalid characters.");
  }
  return rawSchema;
}
function isUniqueViolation(err) {
  return Boolean(err && typeof err === "object" && err.code === "23505");
}
function getPool() {
  if (poolInstance) {
    return poolInstance;
  }
  const connectionString = assertDatabaseUrl();
  resolveTestSchema();
  const pool = new Pool({
    connectionString,
    ssl: resolveSslConfig(connectionString),
    max: 10,
    idleTimeoutMillis: 3e4,
    connectionTimeoutMillis: 1e4
  });
  pool.on("error", (err) => {
    console.error("[db] Unexpected idle PostgreSQL client error:", err.message);
  });
  poolInstance = pool;
  console.log("[db] PostgreSQL connection pool initialized.");
  return pool;
}
async function query(text, params = []) {
  const pool = getPool();
  const testSchema = resolveTestSchema();
  if (!testSchema) {
    return pool.query(text, params);
  }
  const client = await pool.connect();
  try {
    await client.query(`SET search_path TO "${testSchema}", public`);
    return await client.query(text, params);
  } finally {
    client.release();
  }
}
async function withTransaction(fn) {
  const pool = getPool();
  const testSchema = resolveTestSchema();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (testSchema) {
      await client.query(`SET LOCAL search_path TO "${testSchema}", public`);
    }
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackErr) {
      const msg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
      console.error("[db] Failed to roll back PostgreSQL transaction:", msg);
    }
    throw err;
  } finally {
    client.release();
  }
}
async function closeDb() {
  if (!poolInstance) return;
  const poolToClose = poolInstance;
  poolInstance = null;
  try {
    await poolToClose.end();
    console.log("[db] PostgreSQL connection pool closed.");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[db] Error closing PostgreSQL connection pool:", message);
  }
}

// server/db/usersRepo.ts
import crypto2 from "node:crypto";
function mapRowToInternal(row) {
  return {
    id: row.id,
    email: row.email.trim().toLowerCase(),
    passwordHash: row.password_hash,
    name: row.name,
    role: row.role === "admin" ? "admin" : "fan",
    createdAt: row.created_at
  };
}
function toPublicUser(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role
  };
}
async function findUserById(id) {
  const result = await query(
    `SELECT id, email, password_hash, name, role, created_at
     FROM users
     WHERE id = $1`,
    [id]
  );
  const row = result.rows[0];
  return row ? mapRowToInternal(row) : null;
}
async function findUserByEmail(email) {
  const normalized = email.trim().toLowerCase();
  const result = await query(
    `SELECT id, email, password_hash, name, role, created_at
     FROM users
     WHERE LOWER(TRIM(email)) = $1`,
    [normalized]
  );
  const row = result.rows[0];
  return row ? mapRowToInternal(row) : null;
}
async function createUser(input) {
  const id = crypto2.randomUUID();
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  const createdAt = (/* @__PURE__ */ new Date()).toISOString();
  await query(
    `INSERT INTO users (id, email, password_hash, name, role, created_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, email, input.passwordHash, name, input.role, createdAt]
  );
  return {
    id,
    email,
    passwordHash: input.passwordHash,
    name,
    role: input.role,
    createdAt
  };
}
async function ensureAdminRoleAndPassword(email, passwordHash) {
  const normalized = email.trim().toLowerCase();
  await query(
    `UPDATE users
     SET email = $1, role = 'admin', password_hash = $2
     WHERE LOWER(TRIM(email)) = $3`,
    [normalized, passwordHash, normalized]
  );
}

// server/middleware/auth.ts
import jwt from "jsonwebtoken";
function signAuthToken(user) {
  const payload = {
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role
  };
  return jwt.sign(payload, config.jwtSecret, {
    expiresIn: config.jwtExpiresIn
  });
}
function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }
  const token = authHeader.slice("Bearer ".length).trim();
  if (!token) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }
  try {
    const decoded = jwt.verify(token, config.jwtSecret);
    if (!decoded || typeof decoded.sub !== "string" || typeof decoded.email !== "string" || typeof decoded.name !== "string" || decoded.role !== "fan" && decoded.role !== "admin") {
      res.status(401).json({ error: "Invalid or expired token." });
      return;
    }
    req.user = {
      id: decoded.sub,
      email: decoded.email,
      name: decoded.name,
      role: decoded.role
    };
    next();
  } catch {
    res.status(401).json({ error: "Invalid or expired token." });
  }
}
function requireRole(role) {
  return (req, res, next) => {
    if (!req.user) {
      res.status(401).json({ error: "Authentication required." });
      return;
    }
    if (req.user.role !== role) {
      res.status(403).json({ error: "Forbidden: insufficient permissions." });
      return;
    }
    next();
  };
}

// server/middleware/rateLimit.ts
var MAX_TRACKED_IPS = 1e4;
function createRateLimiter(options) {
  const {
    windowMs,
    maxRequests,
    message = "Too many requests. Please try again shortly."
  } = options;
  const hitsByIp = /* @__PURE__ */ new Map();
  let lastPruneAt = Date.now();
  function pruneExpired(now) {
    const cutoff = now - windowMs;
    for (const [ip, timestamps] of hitsByIp.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        hitsByIp.delete(ip);
      } else {
        hitsByIp.set(ip, active);
      }
    }
    lastPruneAt = now;
  }
  return function rateLimitMiddleware(req, res, next) {
    const now = Date.now();
    if (now - lastPruneAt > windowMs || hitsByIp.size > MAX_TRACKED_IPS) {
      pruneExpired(now);
    }
    const clientIp = req.ip || req.socket.remoteAddress || "unknown";
    const cutoff = now - windowMs;
    const recentHits = (hitsByIp.get(clientIp) ?? []).filter((ts) => ts > cutoff);
    if (recentHits.length >= maxRequests) {
      const oldestHit = recentHits[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestHit + windowMs - now) / 1e3));
      res.setHeader("Retry-After", String(retryAfterSeconds));
      res.status(429).json({
        error: message,
        retryAfterSeconds
      });
      return;
    }
    recentHits.push(now);
    hitsByIp.set(clientIp, recentHits);
    next();
  };
}

// server/routes/auth.ts
var authRouter = Router();
var EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
var MIN_PASSWORD_LENGTH = 8;
var MAX_PASSWORD_LENGTH = 128;
var MIN_NAME_LENGTH = 2;
var MAX_NAME_LENGTH = 30;
var DUMMY_PASSWORD_HASH = bcrypt.hashSync("krikbuzz-dummy-timing-guard", config.bcryptSaltRounds);
var signupRateLimit = createRateLimiter({
  windowMs: 6e4,
  maxRequests: 10,
  message: "Too many signup attempts. Please wait a minute and try again."
});
var loginRateLimit = createRateLimiter({
  windowMs: 6e4,
  maxRequests: 15,
  message: "Too many login attempts. Please wait a minute and try again."
});
authRouter.post("/auth/signup", signupRateLimit, async (req, res) => {
  const body = req.body;
  if (!body || typeof body !== "object") {
    res.status(400).json({ error: "Request body must be valid JSON." });
    return;
  }
  const rawEmail = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const rawPassword = typeof body.password === "string" ? body.password : "";
  const rawName = typeof body.name === "string" ? body.name.trim() : "";
  if (!EMAIL_PATTERN.test(rawEmail) || rawEmail.length > 254) {
    res.status(400).json({ error: "Please provide a valid email address." });
    return;
  }
  if (rawPassword.length < MIN_PASSWORD_LENGTH || rawPassword.length > MAX_PASSWORD_LENGTH) {
    res.status(400).json({
      error: `Password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters.`
    });
    return;
  }
  if (rawName.length < MIN_NAME_LENGTH || rawName.length > MAX_NAME_LENGTH) {
    res.status(400).json({
      error: `Name must be between ${MIN_NAME_LENGTH} and ${MAX_NAME_LENGTH} characters.`
    });
    return;
  }
  try {
    const existing = await findUserByEmail(rawEmail);
    if (existing) {
      res.status(409).json({ error: "An account with this email already exists." });
      return;
    }
    const passwordHash = await bcrypt.hash(rawPassword, config.bcryptSaltRounds);
    const created = await createUser({
      email: rawEmail,
      passwordHash,
      name: rawName,
      role: "fan"
    });
    const user = toPublicUser(created);
    const token = signAuthToken(user);
    res.status(201).json({ token, user });
  } catch (err) {
    if (isUniqueViolation(err)) {
      res.status(409).json({ error: "An account with this email already exists." });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error("[auth] Signup failed:", message);
    res.status(500).json({ error: "Failed to create account." });
  }
});
authRouter.post("/auth/login", loginRateLimit, async (req, res) => {
  const body = req.body;
  if (!body || typeof body !== "object") {
    res.status(400).json({ error: "Request body must be valid JSON." });
    return;
  }
  const rawEmail = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const rawPassword = typeof body.password === "string" ? body.password : "";
  if (!EMAIL_PATTERN.test(rawEmail) || rawPassword.length === 0 || rawPassword.length > MAX_PASSWORD_LENGTH) {
    res.status(401).json({ error: "Invalid email or password." });
    return;
  }
  try {
    const account = await findUserByEmail(rawEmail);
    const hashToCompare = account?.passwordHash || DUMMY_PASSWORD_HASH;
    const isMatch = await bcrypt.compare(rawPassword, hashToCompare);
    if (!account || !isMatch) {
      res.status(401).json({ error: "Invalid email or password." });
      return;
    }
    const user = toPublicUser(account);
    const token = signAuthToken(user);
    res.status(200).json({ token, user });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[auth] Login failed:", message);
    res.status(500).json({ error: "Failed to sign in." });
  }
});
authRouter.get("/auth/me", requireAuth, async (req, res) => {
  try {
    const account = req.user ? await findUserById(req.user.id) : null;
    if (!account) {
      res.status(401).json({ error: "Invalid or expired token." });
      return;
    }
    res.json({ user: toPublicUser(account) });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[auth] Failed to load profile:", message);
    res.status(500).json({ error: "Failed to load profile." });
  }
});

// server/routes/chat.ts
import { Router as Router2 } from "express";

// server/db/chatRepo.ts
import crypto3 from "node:crypto";
async function insertChatMessage(input) {
  const id = crypto3.randomUUID();
  const createdAt = input.createdAt ?? (/* @__PURE__ */ new Date()).toISOString();
  await query(
    `INSERT INTO chat_messages (id, user_id, match_id, text, created_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [id, input.userId, input.matchId, input.text, createdAt]
  );
  return {
    id,
    userId: input.userId,
    name: input.userName,
    text: input.text,
    createdAt
  };
}
async function getRecentChatMessages(matchId, limit) {
  const result = await query(
    `SELECT
       c.id AS id,
       c.user_id AS user_id,
       u.name AS name,
       c.text AS text,
       c.created_at AS created_at
     FROM chat_messages c
     INNER JOIN users u ON u.id = c.user_id
     WHERE c.match_id = $1
     ORDER BY c.created_at DESC, c.id DESC
     LIMIT $2`,
    [matchId, limit]
  );
  return result.rows.reverse().map((row) => ({
    id: row.id,
    userId: row.user_id,
    name: row.name,
    text: row.text,
    createdAt: row.created_at
  }));
}

// server/db/matchesRepo.ts
function serializeMatchState(record) {
  const payload = {
    id: record.id,
    matchNumber: record.matchNumber,
    title: record.title,
    format: record.format,
    venue: record.venue,
    status: record.status,
    totalOvers: record.totalOvers,
    innings: record.innings,
    teamA: record.teamA,
    teamB: record.teamB,
    battingTeam: record.battingTeam,
    bowlingTeam: record.bowlingTeam,
    score: record.score,
    wickets: record.wickets,
    legalBalls: record.legalBalls,
    nextBatterIndex: record.nextBatterIndex,
    currentBowlerIndex: record.currentBowlerIndex,
    striker: record.striker,
    nonStriker: record.nonStriker,
    bowlerStats: Array.from(record.bowlerStats.entries()),
    currentBowlerName: record.currentBowlerName,
    target: record.target,
    firstInnings: record.firstInnings,
    lastResult: record.lastResult,
    ballSequence: record.ballSequence,
    updatedAt: record.updatedAt
  };
  return JSON.stringify(payload);
}
function isValidSerializedState(value) {
  if (!value || typeof value !== "object") return false;
  const candidate = value;
  return typeof candidate.id === "string" && typeof candidate.matchNumber === "number" && typeof candidate.score === "number" && typeof candidate.wickets === "number" && typeof candidate.legalBalls === "number" && typeof candidate.ballSequence === "number" && (candidate.innings === 1 || candidate.innings === 2) && typeof candidate.currentBowlerName === "string" && Array.isArray(candidate.bowlerStats) && Boolean(candidate.teamA?.players?.length) && Boolean(candidate.teamB?.players?.length) && Boolean(candidate.battingTeam?.players?.length) && Boolean(candidate.bowlingTeam?.bowlers?.length) && Boolean(candidate.striker?.name) && Boolean(candidate.nonStriker?.name);
}
async function upsertMatch(record) {
  const stateJson = serializeMatchState(record);
  const timestamp = record.updatedAt || (/* @__PURE__ */ new Date()).toISOString();
  await query(
    `INSERT INTO matches (id, match_number, title, status, innings, created_at, updated_at, state_json)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (id) DO UPDATE SET
       match_number = EXCLUDED.match_number,
       title = EXCLUDED.title,
       status = EXCLUDED.status,
       innings = EXCLUDED.innings,
       updated_at = EXCLUDED.updated_at,
       state_json = EXCLUDED.state_json`,
    [
      record.id,
      record.matchNumber,
      record.title,
      record.status,
      record.innings,
      timestamp,
      timestamp,
      stateJson
    ]
  );
}
async function matchExists(matchId) {
  const result = await query(
    "SELECT id FROM matches WHERE id = $1",
    [matchId]
  );
  return result.rowCount !== null && result.rowCount > 0;
}
async function loadMatchRecord(matchId) {
  const result = await query(
    `SELECT id, match_number, title, status, innings, created_at, updated_at, state_json
     FROM matches
     WHERE id = $1`,
    [matchId]
  );
  const row = result.rows[0];
  if (!row || !row.state_json) {
    return null;
  }
  const parsed = JSON.parse(row.state_json);
  if (!isValidSerializedState(parsed)) {
    throw new Error(`Saved state_json for match "${matchId}" failed validation.`);
  }
  return {
    ...parsed,
    bowlerStats: new Map(parsed.bowlerStats)
  };
}

// server/services/chatRateLimiter.ts
var WINDOW_MS = 1e4;
var MAX_MESSAGES_PER_WINDOW = 5;
var timestampsByUser = /* @__PURE__ */ new Map();
function checkAndConsumeChatRateLimit(userId, now = Date.now()) {
  const cutoff = now - WINDOW_MS;
  const existing = timestampsByUser.get(userId);
  const recent = existing ? existing.filter((ts) => ts > cutoff) : [];
  if (recent.length >= MAX_MESSAGES_PER_WINDOW) {
    timestampsByUser.set(userId, recent);
    const retryAfterMs = Math.max(1, recent[0] + WINDOW_MS - now);
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1e3)
    };
  }
  recent.push(now);
  timestampsByUser.set(userId, recent);
  if (timestampsByUser.size > 1e3) {
    for (const [id, list] of timestampsByUser.entries()) {
      const latest = list[list.length - 1] ?? 0;
      if (latest <= cutoff) {
        timestampsByUser.delete(id);
      }
    }
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

// server/db/ballsRepo.ts
function mapBallRow(row) {
  const seq = Number(row.sequence);
  const over = Number(row.over);
  const ballInOver = Number(row.ball_in_over);
  return {
    id: row.id,
    seq,
    sequence: seq,
    matchId: row.match_id,
    innings: Number(row.innings) === 2 ? 2 : 1,
    over,
    ballInOver,
    overLabel: `${over}.${ballInOver}`,
    batsman: row.batsman,
    bowler: row.bowler,
    runs: Number(row.runs),
    extras: row.extras,
    extraRuns: Number(row.extra_runs),
    totalRuns: Number(row.total_runs),
    isLegalDelivery: Boolean(Number(row.is_legal)),
    isWicket: Boolean(Number(row.is_wicket)),
    wicketType: row.wicket_type,
    dismissedBatsman: row.dismissed_batsman,
    commentary: row.commentary,
    timestamp: row.created_at
  };
}
async function insertBall(ball) {
  await query(
    `INSERT INTO balls (
       id, match_id, innings, over, ball_in_over, sequence,
       batsman, bowler, runs, extras, extra_runs, total_runs,
       is_legal, is_wicket, wicket_type, dismissed_batsman, commentary, created_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9, $10, $11, $12,
       $13, $14, $15, $16, $17, $18
     )
     ON CONFLICT DO NOTHING`,
    [
      ball.id,
      ball.matchId,
      ball.innings,
      ball.over,
      ball.ballInOver,
      ball.sequence,
      ball.batsman,
      ball.bowler,
      ball.runs,
      ball.extras,
      ball.extraRuns,
      ball.totalRuns,
      ball.isLegalDelivery ? 1 : 0,
      ball.isWicket ? 1 : 0,
      ball.wicketType,
      ball.dismissedBatsman,
      ball.commentary,
      ball.timestamp
    ]
  );
}
async function getLastBallsChronological(matchId, limit) {
  const result = await query(
    `SELECT
       id, match_id, innings, over, ball_in_over, sequence,
       batsman, bowler, runs, extras, extra_runs, total_runs,
       is_legal, is_wicket, wicket_type, dismissed_batsman, commentary, created_at
     FROM balls
     WHERE match_id = $1
     ORDER BY sequence DESC
     LIMIT $2`,
    [matchId, limit]
  );
  return result.rows.reverse().map(mapBallRow);
}
async function getBallHistory(matchId, limit, beforeSequence) {
  const result = beforeSequence !== void 0 ? await query(
    `SELECT
             id, match_id, innings, over, ball_in_over, sequence,
             batsman, bowler, runs, extras, extra_runs, total_runs,
             is_legal, is_wicket, wicket_type, dismissed_batsman, commentary, created_at
           FROM balls
           WHERE match_id = $1 AND sequence < $2
           ORDER BY sequence DESC
           LIMIT $3`,
    [matchId, beforeSequence, limit]
  ) : await query(
    `SELECT
             id, match_id, innings, over, ball_in_over, sequence,
             batsman, bowler, runs, extras, extra_runs, total_runs,
             is_legal, is_wicket, wicket_type, dismissed_batsman, commentary, created_at
           FROM balls
           WHERE match_id = $1
           ORDER BY sequence DESC
           LIMIT $2`,
    [matchId, limit]
  );
  return result.rows.map(mapBallRow);
}
async function getBallsSince(matchId, sinceSeq, limit) {
  const result = await query(
    `SELECT
       id, match_id, innings, over, ball_in_over, sequence,
       batsman, bowler, runs, extras, extra_runs, total_runs,
       is_legal, is_wicket, wicket_type, dismissed_batsman, commentary, created_at
     FROM balls
     WHERE match_id = $1 AND sequence > $2
     ORDER BY sequence ASC
     LIMIT $3`,
    [matchId, sinceSeq, limit]
  );
  return result.rows.map(mapBallRow);
}
async function getMaxBallSequence(matchId) {
  const result = await query(
    `SELECT COALESCE(MAX(sequence), 0) AS max_seq
     FROM balls
     WHERE match_id = $1`,
    [matchId]
  );
  const raw = result.rows[0]?.max_seq;
  return raw !== null && raw !== void 0 ? Number(raw) : 0;
}

// server/services/matchStore.ts
function formatOvers(legalBalls) {
  const completedOvers = Math.floor(legalBalls / config.ballsPerOver);
  const ballsInOver = legalBalls % config.ballsPerOver;
  return `${completedOvers}.${ballsInOver}`;
}
function calculateRunRate(runs, legalBalls) {
  if (legalBalls <= 0) return 0;
  const oversFloat = legalBalls / config.ballsPerOver;
  return Number((runs / oversFloat).toFixed(2));
}
function createBatsmanState(name, onStrike) {
  return { name, runs: 0, balls: 0, fours: 0, sixes: 0, onStrike };
}
function createBowlerState(name) {
  return { name, overs: "0.0", legalBalls: 0, runsConceded: 0, wickets: 0 };
}
function createMatchRecord(id, teamA, teamB, venue, matchNumber, lastResult = null, startingSequence = 0) {
  const battingTeam = teamA;
  const bowlingTeam = teamB;
  const openingBowlerName = bowlingTeam.bowlers[0];
  const bowlerStats = /* @__PURE__ */ new Map();
  bowlerStats.set(openingBowlerName, createBowlerState(openingBowlerName));
  return {
    id,
    matchNumber,
    title: `${teamA.name} vs ${teamB.name}`,
    format: "T20",
    venue,
    status: "live",
    totalOvers: config.totalOvers,
    innings: 1,
    teamA,
    teamB,
    battingTeam,
    bowlingTeam,
    score: 0,
    wickets: 0,
    legalBalls: 0,
    nextBatterIndex: 2,
    currentBowlerIndex: 0,
    striker: createBatsmanState(battingTeam.players[0], true),
    nonStriker: createBatsmanState(battingTeam.players[1], false),
    bowlerStats,
    currentBowlerName: openingBowlerName,
    target: null,
    firstInnings: null,
    lastResult,
    ballSequence: startingSequence,
    balls: [],
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
}
var MatchStore = class {
  constructor() {
    this.matches = /* @__PURE__ */ new Map();
    this.listeners = /* @__PURE__ */ new Set();
    /** Per-match promise queue so DB writes always execute in strict order (match upsert before ball insert). */
    this.writeQueues = /* @__PURE__ */ new Map();
  }
  /**
   * Registers a callback (used by the WebSocket hub) to receive real-time events.
   * Returns an unsubscribe function.
   */
  subscribe(listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  emit(event) {
    for (const listener of this.listeners) {
      listener(event);
    }
  }
  /**
   * Serializes asynchronous PostgreSQL writes for a given match ID so foreign keys
   * and state snapshots never race or finish out of order.
   */
  enqueueWrite(matchId, task) {
    const previous = this.writeQueues.get(matchId) ?? Promise.resolve();
    const next = previous.then(task, task);
    this.writeQueues.set(matchId, next);
    return next;
  }
  /**
   * Inserts or replaces a match record in memory and persists it to PostgreSQL.
   */
  async setMatch(record) {
    this.matches.set(record.id, record);
    await this.persistMatch(record);
  }
  /**
   * Safely persists the current match snapshot to PostgreSQL.
   * Errors are logged rather than thrown so transient glitches never stop the live loop.
   */
  async persistMatch(record) {
    await this.enqueueWrite(record.id, async () => {
      try {
        await upsertMatch(record);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[store] Failed to persist match "${record.id}":`, message);
      }
    });
  }
  /**
   * Returns the mutable internal record for simulator updates.
   */
  getRecord(matchId) {
    return this.matches.get(matchId);
  }
  /**
   * Ensures a bowler entry exists in the current innings stats map and returns it.
   */
  getOrCreateBowlerStats(record, name) {
    let stats = record.bowlerStats.get(name);
    if (!stats) {
      stats = createBowlerState(name);
      record.bowlerStats.set(name, stats);
    }
    return stats;
  }
  /**
   * Returns a shallow, read-only public snapshot of a match's live state.
   */
  getMatchState(matchId) {
    const record = this.matches.get(matchId);
    if (!record) return null;
    return this.toPublicState(record);
  }
  /**
   * Lists lightweight summaries for all active matches.
   */
  listMatches() {
    return Array.from(this.matches.values()).map((record) => ({
      id: record.id,
      matchNumber: record.matchNumber,
      title: record.title,
      format: record.format,
      venue: record.venue,
      status: record.status,
      innings: record.innings,
      battingTeam: { code: record.battingTeam.code, name: record.battingTeam.name },
      bowlingTeam: { code: record.bowlingTeam.code, name: record.bowlingTeam.name },
      score: record.score,
      wickets: record.wickets,
      overs: formatOvers(record.legalBalls),
      runRate: calculateRunRate(record.score, record.legalBalls),
      target: record.target,
      lastResult: record.lastResult,
      updatedAt: record.updatedAt
    }));
  }
  /**
   * Returns up to `limit` most recent balls for a match (newest first).
   */
  getRecentBalls(matchId, limit) {
    const record = this.matches.get(matchId);
    if (!record) return null;
    const start = Math.max(0, record.balls.length - limit);
    return record.balls.slice(start).reverse().map((ball) => ({ ...ball }));
  }
  /**
   * Appends a ball to bounded in-memory history, persists it to PostgreSQL
   * (after upserting the parent match row), and emits a `ball:new` event.
   */
  async recordBall(record, ball) {
    record.balls.push(ball);
    const memoryCap = Math.max(config.maxBallHistory, config.restoreBallLimit);
    if (record.balls.length > memoryCap) {
      record.balls.splice(0, record.balls.length - memoryCap);
    }
    record.updatedAt = ball.timestamp;
    await this.enqueueWrite(record.id, async () => {
      try {
        await upsertMatch(record);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[store] Failed to persist match "${record.id}":`, message);
        return;
      }
      try {
        await insertBall(ball);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[store] Failed to persist ball "${ball.id}":`, message);
      }
    });
    const state = this.toPublicState(record);
    this.emit({ type: "ball:new", matchId: record.id, ball, state });
    return state;
  }
  /**
   * Notifies listeners that the match transitioned from innings 1 to innings 2.
   */
  async notifyInningsChange(record, message) {
    record.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    await this.persistMatch(record);
    const state = this.toPublicState(record);
    this.emit({ type: "innings:change", matchId: record.id, message, state });
    return state;
  }
  /**
   * Replaces a finished match with a fresh one and emits a `match:reset` event.
   */
  async resetMatch(nextRecord, previousResult) {
    this.matches.set(nextRecord.id, nextRecord);
    await this.persistMatch(nextRecord);
    const state = this.toPublicState(nextRecord);
    this.emit({
      type: "match:reset",
      matchId: nextRecord.id,
      previousResult,
      state
    });
    return state;
  }
  /**
   * Broadcasts updated leaderboard standings to listeners subscribed to a match.
   */
  emitLeaderboardUpdate(matchId, leaderboard) {
    this.emit({ type: "leaderboard:update", matchId, leaderboard });
  }
  /**
   * Broadcasts an individual scored prediction result to listeners subscribed to a match.
   */
  emitPredictionResult(matchId, result) {
    this.emit({ type: "prediction:result", matchId, result });
  }
  /**
   * Broadcasts a moderated chat message asynchronously via `setImmediate`
   * so chat fan-out never delays or blocks the live ball broadcast pipeline.
   */
  emitChatMessage(matchId, message) {
    setImmediate(() => {
      this.emit({ type: "chat:message", matchId, message });
    });
  }
  getMatchCount() {
    return this.matches.size;
  }
  /**
   * Projects an internal record into the exact shape exposed by REST and WebSocket APIs.
   */
  toPublicState(record) {
    const currentBowler = this.getOrCreateBowlerStats(record, record.currentBowlerName);
    const runRate = calculateRunRate(record.score, record.legalBalls);
    let requiredRunRate = null;
    if (record.innings === 2 && record.target !== null) {
      const runsRemaining = Math.max(0, record.target - record.score);
      const ballsRemaining = record.totalOvers * config.ballsPerOver - record.legalBalls;
      requiredRunRate = runsRemaining === 0 ? 0 : ballsRemaining > 0 ? Number((runsRemaining / (ballsRemaining / config.ballsPerOver)).toFixed(2)) : null;
    }
    return {
      id: record.id,
      matchNumber: record.matchNumber,
      title: record.title,
      format: record.format,
      venue: record.venue,
      status: record.status,
      totalOvers: record.totalOvers,
      innings: record.innings,
      battingTeam: { code: record.battingTeam.code, name: record.battingTeam.name },
      bowlingTeam: { code: record.bowlingTeam.code, name: record.bowlingTeam.name },
      score: record.score,
      wickets: record.wickets,
      overs: formatOvers(record.legalBalls),
      legalBalls: record.legalBalls,
      currentBatsmen: [
        { ...record.striker, onStrike: true },
        { ...record.nonStriker, onStrike: false }
      ],
      currentBowler: { ...currentBowler },
      runRate,
      requiredRunRate,
      target: record.target,
      firstInnings: record.firstInnings ? { ...record.firstInnings } : null,
      lastResult: record.lastResult,
      // Last 12 deliveries in chronological order so ball strips read left-to-right.
      last12Balls: record.balls.slice(-12).map((ball) => ({ ...ball })),
      updatedAt: record.updatedAt
    };
  }
};
var matchStore = new MatchStore();

// server/services/moderationService.ts
import { GoogleGenAI } from "@google/genai";
var MODERATION_TIMEOUT_MS = 3e3;
var LOCAL_BLOCK_PATTERNS = [
  // Threats & violence
  {
    pattern: /\b(kill\s+you|murder\s+you|i\s+will\s+kill|hope\s+you\s+die|go\s+die|kys)\b/i,
    reason: "Threatening or violent language is not allowed."
  },
  // Personal attacks, hate statements, and mild/common insults
  {
    pattern: /\b(i\s+hate\s+you|hate\s+you|shut\s+up|stfu|idiot|idiots|stupid|loser|losers|moron|dumbass|dumb|imbecile|trash|pathetic|worthless|clown|scum|jerk|fool|disgusting\s+person|you\s+suck|go\s+to\s+hell)\b/i,
    reason: "Insults, name-calling, or personal attacks are not allowed."
  },
  // English profanity & slurs
  {
    pattern: /\b(fuck|fucker|fucking|motherfucker|bitch|bastard|asshole|cunt|dickhead|dick|slut|whore|rape|rapist|nigger|nigga|faggot|retard|retarded|shithead|bullshit|piss\s+off|son\s+of\s+a\s+bitch)\b/i,
    reason: "Abusive or offensive language is not allowed."
  },
  // Common Hindi / Hinglish abuse & insults
  {
    pattern: /\b(chutiya|chutiye|chuitya|madarchod|maderchod|bhenchod|behenchod|bhosdi|bhosdike|bsdk|gandu|gaandu|harami|haramkhor|kamina|kamine|kuttiya|kutte|kutta|suar|ullu|nalayak|bewakoof|bevakoof|bewakuf|bakwas|tatti|lodu|laudu|loda|lauda|lund|randi|chodu|jhatu|gand|mc|bc|bkl|mkc|bkm|terimaa|teribehn|pagal|saala|sala|kameena|kameene|ghatiya)\b/i,
    reason: "Abusive or insulting language is not allowed."
  },
  // Sexual content
  {
    pattern: /\b(porn|xxx|nudes|sex\s+chat|onlyfans|escort\s+service|blowjob|boobs)\b/i,
    reason: "Sexual content is not allowed."
  },
  // Spam / scam links
  {
    pattern: /\b(free\s+bitcoin|crypto\s+giveaway|double\s+your\s+money|t\.me\/|bit\.ly\/|whatsapp\s*\+?\d)\b/i,
    reason: "Spam or promotional links are not allowed."
  },
  // Extreme repeated-character flooding (15+ identical non-whitespace chars in a row)
  {
    pattern: /(\S)\1{14,}/,
    reason: "Spam or repetitive flooding is not allowed."
  }
];
var COMPACT_BLOCK_PHRASES = [
  { phrase: "ihateyou", reason: "Insults, name-calling, or personal attacks are not allowed." },
  { phrase: "killyou", reason: "Threatening or violent language is not allowed." },
  { phrase: "shutup", reason: "Insults, name-calling, or personal attacks are not allowed." },
  { phrase: "motherfucker", reason: "Abusive or offensive language is not allowed." },
  { phrase: "madarchod", reason: "Abusive or insulting language is not allowed." },
  { phrase: "bhenchod", reason: "Abusive or insulting language is not allowed." },
  { phrase: "behenchod", reason: "Abusive or insulting language is not allowed." },
  { phrase: "bhosdike", reason: "Abusive or insulting language is not allowed." },
  { phrase: "chutiya", reason: "Abusive or insulting language is not allowed." },
  { phrase: "asshole", reason: "Abusive or offensive language is not allowed." }
];
function buildNormalizedVariants(raw) {
  const lowered = raw.toLowerCase().replace(/@/g, "a").replace(/4/g, "a").replace(/0/g, "o").replace(/[1!|]/g, "i").replace(/3/g, "e").replace(/[$5]/g, "s").replace(/7/g, "t");
  const normalized = lowered.replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  const collapsed = normalized.replace(/([a-z])\1+/g, "$1");
  const despaced = normalized.replace(
    /\b(?:[a-z]\s+){2,}[a-z]\b/g,
    (run) => run.replace(/\s+/g, "")
  );
  const despacedCollapsed = despaced.replace(/([a-z])\1+/g, "$1");
  const compact = collapsed.replace(/\s+/g, "");
  return {
    raw,
    normalized,
    collapsed,
    despaced: despacedCollapsed,
    compact
  };
}
var cachedApiKey = null;
var cachedClient = null;
var authErrorWarnedForKey = null;
function isAuthError(err) {
  const status = err?.status ?? err?.code;
  if (status === 401 || status === 403) {
    return true;
  }
  const message = err instanceof Error ? err.message : String(err ?? "");
  return /\b(401|403|UNAUTHENTICATED|API_KEY_INVALID|ACCESS_TOKEN_TYPE_UNSUPPORTED|PERMISSION_DENIED)\b/i.test(
    message
  );
}
function getGeminiClient() {
  const apiKey = (process.env.GEMINI_API_KEY ?? "").trim();
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    console.warn(
      "[moderation] Warning: GEMINI_API_KEY is missing; falling back to local blocklist check only."
    );
    return null;
  }
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedApiKey = apiKey;
    authErrorWarnedForKey = null;
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } }
    });
  }
  return cachedClient;
}
function runLocalModerationCheck(text) {
  const variants = buildNormalizedVariants(text);
  const candidates = [
    variants.raw,
    variants.normalized,
    variants.collapsed,
    variants.despaced
  ];
  for (const entry of LOCAL_BLOCK_PATTERNS) {
    for (const candidate of candidates) {
      if (entry.pattern.test(candidate)) {
        return {
          allowed: false,
          reason: entry.reason,
          source: "local-blocklist"
        };
      }
    }
  }
  for (const item of COMPACT_BLOCK_PHRASES) {
    if (variants.compact.includes(item.phrase)) {
      return {
        allowed: false,
        reason: item.reason,
        source: "local-blocklist"
      };
    }
  }
  return { allowed: true, reason: "", source: "local-blocklist" };
}
async function withTimeout(promise, timeoutMs) {
  let timer;
  const timeoutPromise = new Promise((_resolve, reject) => {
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
function parseModerationVerdict(rawText) {
  if (!rawText) return null;
  const cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    const parsed = JSON.parse(cleaned);
    if (typeof parsed.allowed !== "boolean" || typeof parsed.reason !== "string") {
      return null;
    }
    const reason = parsed.reason.trim().length > 0 ? parsed.reason.trim().slice(0, 160) : parsed.allowed ? "" : "Message violated chat community guidelines.";
    return { allowed: parsed.allowed, reason };
  } catch {
    return null;
  }
}
function logDecision(result) {
  const status = result.allowed ? "allowed" : "blocked";
  const suffix = result.reason ? ` reason=${JSON.stringify(result.reason)}` : "";
  console.log(`[moderation] path=${result.source} result=${status}${suffix}`);
}
async function moderateChatMessage(text) {
  const localResult = runLocalModerationCheck(text);
  if (!localResult.allowed) {
    logDecision(localResult);
    return localResult;
  }
  const client = getGeminiClient();
  if (!client) {
    const fallback = { allowed: true, reason: "", source: "fallback" };
    logDecision(fallback);
    return fallback;
  }
  if (cachedApiKey && authErrorWarnedForKey === cachedApiKey) {
    const fallback = { allowed: true, reason: "", source: "fallback" };
    logDecision(fallback);
    return fallback;
  }
  const model = (process.env.GEMINI_MODEL ?? "").trim() || "gemini-2.5-flash";
  try {
    const interaction = await withTimeout(
      client.interactions.create({
        model,
        system_instruction: 'You are a strict content moderator for a live cricket fan chat room. BLOCK any insult, name-calling, harassment, personal attack, hate, threat, sexual content, profanity, or spam \u2014 including mild insults directed at a person (such as idiot, stupid, loser, trash, moron, clown, shut up) and statements like "I hate you". ALLOW normal cricket banter, cheering, and criticism of play or performance (for example "Great shot!", "terrible bowling", "worst over", "awful drop"). Respond ONLY with strict JSON matching {"allowed": boolean, "reason": string}. Set reason to "" when allowed is true.',
        input: `Classify this fan chat message: ${JSON.stringify(text)}`,
        generation_config: {
          temperature: 0
        },
        store: false,
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: {
            type: "object",
            properties: {
              allowed: { type: "boolean" },
              reason: { type: "string" }
            },
            required: ["allowed", "reason"]
          }
        }
      }),
      MODERATION_TIMEOUT_MS
    );
    const verdict = parseModerationVerdict(interaction.output_text);
    if (!verdict) {
      throw new Error("Gemini returned unparseable moderation JSON");
    }
    const result = {
      allowed: verdict.allowed,
      reason: verdict.reason,
      source: "gemini"
    };
    logDecision(result);
    return result;
  } catch (err) {
    if (isAuthError(err)) {
      if (cachedApiKey && authErrorWarnedForKey !== cachedApiKey) {
        authErrorWarnedForKey = cachedApiKey;
        console.warn(
          "[moderation] Warning: GEMINI_API_KEY was rejected (401/403). Check the key in Settings > Secrets; falling back to local blocklist check only."
        );
      }
    } else {
      const message = err instanceof Error ? err.message : "Unknown moderation error";
      console.warn(`[moderation] Warning: Gemini call failed (${message}).`);
    }
    const fallback = { allowed: true, reason: "", source: "fallback" };
    logDecision(fallback);
    return fallback;
  }
}

// server/routes/chat.ts
var chatRouter = Router2();
var VALID_MATCH_ID = /^[a-zA-Z0-9_-]{1,64}$/;
var MAX_MESSAGE_LENGTH = 200;
var DEFAULT_CHAT_LIMIT = 50;
var MAX_CHAT_LIMIT = 100;
chatRouter.post("/matches/:id/chat", requireAuth, async (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID.test(matchId)) {
    res.status(400).json({ error: "Invalid match ID format." });
    return;
  }
  const existsInMemory = Boolean(matchStore.getRecord(matchId));
  if (!existsInMemory && !await matchExists(matchId)) {
    res.status(404).json({ error: `Match "${matchId}" not found.` });
    return;
  }
  const body = req.body;
  if (!body || typeof body.text !== "string") {
    res.status(400).json({ error: 'Field "text" must be a non-empty string.' });
    return;
  }
  const trimmed = body.text.trim();
  if (trimmed.length < 1 || trimmed.length > MAX_MESSAGE_LENGTH) {
    res.status(400).json({
      error: `Message must be between 1 and ${MAX_MESSAGE_LENGTH} characters.`
    });
    return;
  }
  const rateResult = checkAndConsumeChatRateLimit(req.user.id);
  if (!rateResult.allowed) {
    res.setHeader("Retry-After", String(rateResult.retryAfterSeconds));
    res.status(429).json({
      error: "Too many messages. Please slow down.",
      retryAfterSeconds: rateResult.retryAfterSeconds
    });
    return;
  }
  const moderation = await moderateChatMessage(trimmed);
  if (!moderation.allowed) {
    res.status(422).json({
      error: "Message blocked by moderation",
      reason: moderation.reason || "Message violated chat guidelines."
    });
    return;
  }
  try {
    const savedMessage = await insertChatMessage({
      matchId,
      userId: req.user.id,
      userName: req.user.name,
      text: trimmed
    });
    matchStore.emitChatMessage(matchId, savedMessage);
    res.status(201).json({ message: savedMessage });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[chat] Failed to save chat message for "${matchId}":`, message);
    res.status(500).json({ error: "Failed to save message." });
  }
});
chatRouter.get("/matches/:id/chat", async (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID.test(matchId)) {
    res.status(400).json({ error: "Invalid match ID format." });
    return;
  }
  const existsInMemory = Boolean(matchStore.getRecord(matchId));
  if (!existsInMemory && !await matchExists(matchId)) {
    res.status(404).json({ error: `Match "${matchId}" not found.` });
    return;
  }
  let limit = DEFAULT_CHAT_LIMIT;
  const rawLimit = req.query.limit;
  if (rawLimit !== void 0 && rawLimit !== "") {
    if (typeof rawLimit !== "string" || !/^\d+$/.test(rawLimit)) {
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
    res.status(500).json({ error: "Failed to load chat messages." });
  }
});

// server/routes/health.ts
import { Router as Router3 } from "express";

// server/services/wsHub.ts
import { WebSocket, WebSocketServer } from "ws";
var MATCH_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
function parseSinceParam(raw) {
  if (raw === null || raw === "") return null;
  if (!/^\d+$/.test(raw)) return void 0;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return void 0;
  return parsed;
}
var WsHub = class {
  constructor() {
    this.wss = null;
    this.heartbeatTimer = null;
    this.unsubscribeStore = null;
  }
  attach(server2) {
    if (this.wss) return;
    this.wss = new WebSocketServer({ server: server2, path: config.wsPath });
    this.wss.on("connection", (rawSocket, request) => {
      const socket = rawSocket;
      socket.isAlive = true;
      socket.subscriptions = /* @__PURE__ */ new Set();
      socket.replayingMatches = /* @__PURE__ */ new Set();
      socket.replayBuffers = /* @__PURE__ */ new Map();
      socket.lastSentSeqByMatch = /* @__PURE__ */ new Map();
      socket.on("pong", () => {
        socket.isAlive = true;
      });
      try {
        const parsedUrl = new URL(request.url ?? "/", "http://localhost");
        const initialMatchId = parsedUrl.searchParams.get("matchId");
        const sinceParam = parseSinceParam(parsedUrl.searchParams.get("since"));
        if (sinceParam === void 0) {
          this.send(socket, {
            type: "error",
            message: 'Query parameter "since" must be a non-negative integer.'
          });
        } else if (initialMatchId && MATCH_ID_PATTERN.test(initialMatchId)) {
          void this.subscribeSocket(socket, initialMatchId, sinceParam);
        }
      } catch {
      }
      socket.on("message", (data) => {
        this.handleClientMessage(socket, data.toString());
      });
      const cleanup = () => {
        socket.subscriptions.clear();
        socket.replayingMatches.clear();
        socket.replayBuffers.clear();
        socket.lastSentSeqByMatch.clear();
      };
      socket.on("close", cleanup);
      socket.on("error", cleanup);
    });
    this.unsubscribeStore = matchStore.subscribe((event) => {
      this.broadcastMatchEvent(event);
    });
    this.heartbeatTimer = setInterval(() => {
      if (!this.wss) return;
      for (const client of this.wss.clients) {
        const tracked = client;
        if (!tracked.isAlive) {
          tracked.terminate();
          continue;
        }
        tracked.isAlive = false;
        tracked.ping();
      }
    }, config.wsHeartbeatMs);
    console.log(`[ws] WebSocket server listening on path "${config.wsPath}"`);
  }
  close() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.unsubscribeStore) {
      this.unsubscribeStore();
      this.unsubscribeStore = null;
    }
    if (this.wss) {
      for (const client of this.wss.clients) {
        client.close(1001, "Server shutting down");
      }
      this.wss.close();
      this.wss = null;
    }
  }
  getClientCount() {
    return this.wss ? this.wss.clients.size : 0;
  }
  handleClientMessage(socket, raw) {
    let message;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || !("type" in parsed)) {
        this.send(socket, { type: "error", message: "Invalid message format." });
        return;
      }
      message = parsed;
    } catch {
      this.send(socket, { type: "error", message: "Message must be valid JSON." });
      return;
    }
    if (message.type === "ping") {
      this.send(socket, { type: "pong", timestamp: (/* @__PURE__ */ new Date()).toISOString() });
      return;
    }
    if (message.type === "subscribe") {
      if (!message.matchId || !MATCH_ID_PATTERN.test(message.matchId)) {
        this.send(socket, { type: "error", message: "Provide a valid matchId to subscribe." });
        return;
      }
      void this.subscribeSocket(socket, message.matchId, null);
      return;
    }
    if (message.type === "unsubscribe" && message.matchId) {
      socket.subscriptions.delete(message.matchId);
      socket.replayingMatches.delete(message.matchId);
      socket.replayBuffers.delete(message.matchId);
    }
  }
  async subscribeSocket(socket, matchId, sinceSeq) {
    const snapshot = matchStore.getMatchState(matchId);
    if (!snapshot) {
      this.send(socket, { type: "error", message: `Match "${matchId}" not found.` });
      return;
    }
    if (sinceSeq === null) {
      socket.subscriptions.add(matchId);
      const maxSnapshotSeq = snapshot.last12Balls.reduce(
        (max, b) => Math.max(max, b.seq ?? b.sequence),
        0
      );
      if (maxSnapshotSeq > 0) {
        socket.lastSentSeqByMatch.set(matchId, maxSnapshotSeq);
      }
      this.send(socket, { type: "match:snapshot", matchId, data: snapshot });
      await this.sendInitialChatHistory(socket, matchId);
      return;
    }
    socket.subscriptions.add(matchId);
    socket.replayingMatches.add(matchId);
    socket.replayBuffers.set(matchId, []);
    socket.lastSentSeqByMatch.set(matchId, sinceSeq);
    try {
      const missedBalls = await getBallsSince(matchId, sinceSeq, config.maxBallsSinceLimit);
      let highestSeq = sinceSeq;
      for (const ball of missedBalls) {
        const seq = ball.seq ?? ball.sequence;
        if (seq <= highestSeq) continue;
        highestSeq = seq;
        this.send(socket, {
          type: "ball",
          seq,
          ball,
          state: snapshot
        });
      }
      const buffered = socket.replayBuffers.get(matchId) ?? [];
      buffered.sort((a, b) => a.seq - b.seq);
      for (const item of buffered) {
        if (item.seq <= highestSeq) continue;
        highestSeq = item.seq;
        this.send(socket, {
          type: "ball",
          seq: item.seq,
          ball: item.ball,
          state: item.state
        });
      }
      socket.lastSentSeqByMatch.set(matchId, highestSeq);
      await this.sendInitialChatHistory(socket, matchId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[ws] Replay failed for match "${matchId}" since ${sinceSeq}:`, message);
      this.send(socket, { type: "error", message: "Failed to replay missed balls." });
    } finally {
      socket.replayingMatches.delete(matchId);
      socket.replayBuffers.delete(matchId);
    }
  }
  /**
   * Sends the last 20 chat messages once when a socket connects/subscribes to a match.
   * Wrapped in try/catch so a chat query issue never interferes with live ball streaming.
   */
  async sendInitialChatHistory(socket, matchId) {
    try {
      const messages = await getRecentChatMessages(matchId, 20);
      this.send(socket, { type: "chat:history", messages });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[ws] Failed to load initial chat history for "${matchId}":`, message);
    }
  }
  broadcastMatchEvent(event) {
    if (!this.wss) return;
    if (event.type === "ball:new") {
      const seq = event.ball.seq ?? event.ball.sequence;
      const ballMessage = {
        type: "ball",
        seq,
        ball: event.ball,
        state: event.state
      };
      const serialized2 = JSON.stringify(ballMessage);
      for (const client of this.wss.clients) {
        const tracked = client;
        if (tracked.readyState !== WebSocket.OPEN || !tracked.subscriptions.has(event.matchId)) {
          continue;
        }
        if (tracked.replayingMatches.has(event.matchId)) {
          const buffer = tracked.replayBuffers.get(event.matchId);
          if (buffer) {
            buffer.push({ seq, ball: event.ball, state: event.state });
          }
          continue;
        }
        const lastSeq = tracked.lastSentSeqByMatch.get(event.matchId) ?? -1;
        if (seq <= lastSeq) {
          continue;
        }
        tracked.lastSentSeqByMatch.set(event.matchId, seq);
        tracked.send(serialized2);
      }
      return;
    }
    let payload;
    if (event.type === "innings:change") {
      payload = {
        type: "innings:change",
        matchId: event.matchId,
        data: { message: event.message, state: event.state }
      };
    } else if (event.type === "match:reset") {
      payload = {
        type: "match:reset",
        matchId: event.matchId,
        data: { previousResult: event.previousResult, state: event.state }
      };
    } else if (event.type === "leaderboard:update") {
      payload = {
        type: "leaderboard",
        leaderboard: event.leaderboard
      };
    } else if (event.type === "chat:message") {
      payload = {
        type: "chat",
        message: event.message
      };
    } else {
      payload = {
        type: "prediction_result",
        userId: event.result.userId,
        over: event.result.over,
        points: event.result.points,
        status: event.result.status
      };
    }
    const serialized = JSON.stringify(payload);
    for (const client of this.wss.clients) {
      const tracked = client;
      if (tracked.readyState === WebSocket.OPEN && tracked.subscriptions.has(event.matchId)) {
        tracked.send(serialized);
      }
    }
  }
  send(socket, message) {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }
};
var wsHub = new WsHub();

// server/data/teams.ts
var INDIA = {
  code: "IND",
  name: "India",
  players: [
    "Rohit Sharma",
    "Shubman Gill",
    "Virat Kohli",
    "Suryakumar Yadav",
    "Rishabh Pant",
    "Hardik Pandya",
    "Ravindra Jadeja",
    "Axar Patel",
    "Kuldeep Yadav",
    "Jasprit Bumrah",
    "Arshdeep Singh"
  ],
  bowlers: [
    "Jasprit Bumrah",
    "Arshdeep Singh",
    "Hardik Pandya",
    "Kuldeep Yadav",
    "Axar Patel",
    "Ravindra Jadeja"
  ]
};
var AUSTRALIA = {
  code: "AUS",
  name: "Australia",
  players: [
    "Travis Head",
    "Mitchell Marsh",
    "Steve Smith",
    "Glenn Maxwell",
    "Marcus Stoinis",
    "Josh Inglis",
    "Tim David",
    "Pat Cummins",
    "Mitchell Starc",
    "Adam Zampa",
    "Josh Hazlewood"
  ],
  bowlers: [
    "Mitchell Starc",
    "Josh Hazlewood",
    "Pat Cummins",
    "Adam Zampa",
    "Glenn Maxwell",
    "Marcus Stoinis"
  ]
};
var DEMO_VENUE = "Melbourne Cricket Ground";

// server/db/predictionsRepo.ts
import crypto4 from "node:crypto";

// server/services/predictionService.ts
var VALID_BUCKETS = ["0-5", "6-10", "11+"];
function isValidBucket(value) {
  return typeof value === "string" && VALID_BUCKETS.includes(value);
}
function getRunsBucket(totalRuns) {
  if (totalRuns <= 5) return "0-5";
  if (totalRuns <= 10) return "6-10";
  return "11+";
}
function evaluatePrediction(predicted, actual) {
  const diff = Math.abs(VALID_BUCKETS.indexOf(predicted) - VALID_BUCKETS.indexOf(actual));
  if (diff === 0) {
    return { status: "won", points: 10 };
  }
  if (diff === 1) {
    return { status: "near", points: 3 };
  }
  return { status: "lost", points: 0 };
}
function hasOverStarted(record, innings, over) {
  if (innings < record.innings) {
    return true;
  }
  if (innings > record.innings) {
    return false;
  }
  const currentOver = Math.floor(record.legalBalls / config.ballsPerOver);
  if (over < currentOver) {
    return true;
  }
  const matchPrefix = `${record.id}-m${record.matchNumber}-`;
  return record.balls.some(
    (ball) => ball.id.startsWith(matchPrefix) && ball.innings === innings && ball.over === over
  );
}
function getOpenOverInfo(record) {
  const currentOver = Math.floor(record.legalBalls / config.ballsPerOver);
  if (currentOver >= record.totalOvers) {
    return {
      matchNumber: record.matchNumber,
      innings: record.innings,
      openOver: null,
      state: "locked"
    };
  }
  const currentOverStarted = hasOverStarted(record, record.innings, currentOver);
  const candidateOver = currentOverStarted ? currentOver + 1 : currentOver;
  if (candidateOver >= record.totalOvers) {
    return {
      matchNumber: record.matchNumber,
      innings: record.innings,
      openOver: null,
      state: "locked"
    };
  }
  return {
    matchNumber: record.matchNumber,
    innings: record.innings,
    openOver: candidateOver,
    state: "open"
  };
}
function calculateOverTotalRuns(record, matchNumber, innings, over) {
  const matchPrefix = `${record.id}-m${matchNumber}-`;
  let total = 0;
  for (const ball of record.balls) {
    if (ball.id.startsWith(matchPrefix) && ball.innings === innings && ball.over === over) {
      total += ball.totalRuns;
    }
  }
  return total;
}

// server/db/predictionsRepo.ts
function mapRow(row) {
  return {
    id: row.id,
    userId: row.user_id,
    matchId: row.match_id,
    matchNumber: Number(row.match_number),
    innings: Number(row.innings) === 2 ? 2 : 1,
    over: Number(row.over_number),
    bucket: row.bucket,
    status: row.status,
    points: Number(row.points),
    createdAt: row.created_at
  };
}
async function createPrediction(params) {
  const id = crypto4.randomUUID();
  const createdAt = params.createdAt ?? (/* @__PURE__ */ new Date()).toISOString();
  await query(
    `INSERT INTO predictions (
       id, user_id, match_id, match_number, innings, over_number, bucket, status, points, created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', 0, $8)`,
    [
      id,
      params.userId,
      params.matchId,
      params.matchNumber,
      params.innings,
      params.over,
      params.bucket,
      createdAt
    ]
  );
  return {
    id,
    userId: params.userId,
    matchId: params.matchId,
    matchNumber: params.matchNumber,
    innings: params.innings,
    over: params.over,
    bucket: params.bucket,
    status: "pending",
    points: 0,
    createdAt
  };
}
async function getUserPredictions(userId, matchId, matchNumber) {
  const result = await query(
    `SELECT
       id, user_id, match_id, match_number, innings, over_number, bucket, status, points, created_at
     FROM predictions
     WHERE user_id = $1 AND match_id = $2 AND match_number = $3
     ORDER BY innings DESC, over_number DESC, created_at DESC`,
    [userId, matchId, matchNumber]
  );
  return result.rows.map(mapRow);
}
async function scoreOverPredictionsTransaction(matchId, matchNumber, innings, overNumber, actualTotalRuns) {
  const actualBucket = getRunsBucket(actualTotalRuns);
  return withTransaction(async (client) => {
    const pendingResult = await client.query(
      `SELECT id, user_id, bucket, over_number
       FROM predictions
       WHERE match_id = $1
         AND match_number = $2
         AND innings = $3
         AND over_number = $4
         AND status = 'pending'
       FOR UPDATE`,
      [matchId, matchNumber, innings, overNumber]
    );
    if (pendingResult.rows.length === 0) {
      return [];
    }
    const results = [];
    for (const row of pendingResult.rows) {
      const { status, points } = evaluatePrediction(row.bucket, actualBucket);
      const updateResult = await client.query(
        `UPDATE predictions
         SET status = $1, points = $2
         WHERE id = $3 AND status = 'pending'`,
        [status, points, row.id]
      );
      if (updateResult.rowCount && updateResult.rowCount > 0) {
        results.push({
          userId: row.user_id,
          over: Number(row.over_number),
          points,
          status
        });
      }
    }
    return results;
  });
}
async function getLeaderboard(matchId, matchNumber, scope = "match") {
  const result = scope === "all" ? await query(
    `SELECT
             p.user_id AS user_id,
             u.name AS name,
             COALESCE(SUM(p.points), 0) AS points,
             COUNT(p.id) AS predictions_count,
             SUM(CASE WHEN p.status = 'won' THEN 1 ELSE 0 END) AS correct_count
           FROM predictions p
           INNER JOIN users u ON u.id = p.user_id
           WHERE p.match_id = $1
             AND p.status <> 'pending'
           GROUP BY p.user_id, u.name
           ORDER BY points DESC, correct_count DESC, MIN(p.created_at) ASC
           LIMIT 20`,
    [matchId]
  ) : await query(
    `SELECT
             p.user_id AS user_id,
             u.name AS name,
             COALESCE(SUM(p.points), 0) AS points,
             COUNT(p.id) AS predictions_count,
             SUM(CASE WHEN p.status = 'won' THEN 1 ELSE 0 END) AS correct_count
           FROM predictions p
           INNER JOIN users u ON u.id = p.user_id
           WHERE p.match_id = $1
             AND p.match_number = $2
             AND p.status <> 'pending'
           GROUP BY p.user_id, u.name
           ORDER BY points DESC, correct_count DESC, MIN(p.created_at) ASC
           LIMIT 20`,
    [matchId, matchNumber]
  );
  return result.rows.map((row, index) => ({
    rank: index + 1,
    userId: row.user_id,
    name: row.name,
    points: Number(row.points),
    predictionsCount: Number(row.predictions_count),
    correctCount: Number(row.correct_count)
  }));
}

// server/simulator/ballSimulator.ts
var WICKET_TYPES = ["bowled", "caught", "lbw", "run-out", "stumped"];
function rollDeliveryOutcome() {
  const roll = Math.random();
  if (roll < 0.04) {
    return { runs: 0, extras: "wide", extraRuns: 1, isWicket: false, wicketType: null };
  }
  if (roll < 0.055) {
    const offNoBall = Math.random() < 0.25 ? 4 : Math.random() < 0.5 ? 1 : 0;
    return { runs: offNoBall, extras: "no-ball", extraRuns: 1, isWicket: false, wicketType: null };
  }
  if (roll < 0.07) {
    const byeRuns = Math.random() < 0.7 ? 1 : Math.random() < 0.9 ? 2 : 4;
    return { runs: 0, extras: "bye", extraRuns: byeRuns, isWicket: false, wicketType: null };
  }
  if (roll < 0.13) {
    const wicketType = WICKET_TYPES[Math.floor(Math.random() * WICKET_TYPES.length)];
    return { runs: 0, extras: "none", extraRuns: 0, isWicket: true, wicketType };
  }
  const batRoll = Math.random();
  if (batRoll < 0.3) {
    return { runs: 0, extras: "none", extraRuns: 0, isWicket: false, wicketType: null };
  }
  if (batRoll < 0.65) {
    return { runs: 1, extras: "none", extraRuns: 0, isWicket: false, wicketType: null };
  }
  if (batRoll < 0.78) {
    return { runs: 2, extras: "none", extraRuns: 0, isWicket: false, wicketType: null };
  }
  if (batRoll < 0.81) {
    return { runs: 3, extras: "none", extraRuns: 0, isWicket: false, wicketType: null };
  }
  if (batRoll < 0.93) {
    return { runs: 4, extras: "none", extraRuns: 0, isWicket: false, wicketType: null };
  }
  return { runs: 6, extras: "none", extraRuns: 0, isWicket: false, wicketType: null };
}
function buildCommentary(bowler, batsman, outcome) {
  if (outcome.isWicket) {
    return `OUT! ${bowler} to ${batsman} \u2014 ${outcome.wicketType}. Huge breakthrough!`;
  }
  if (outcome.extras === "wide") {
    return `Wide ball from ${bowler}, drifts down the leg side. +1 extra.`;
  }
  if (outcome.extras === "no-ball") {
    return outcome.runs > 0 ? `No-ball! Overstepped by ${bowler} and ${batsman} punishes it for ${outcome.runs}.` : `No-ball! ${bowler} oversteps, free run awarded.`;
  }
  if (outcome.extras === "bye") {
    return `Swing and a miss past the keeper \u2014 ${outcome.extraRuns} bye(s) taken.`;
  }
  if (outcome.runs === 6) {
    return `SIX! ${batsman} launches ${bowler} high into the stands.`;
  }
  if (outcome.runs === 4) {
    return `FOUR! ${batsman} finds the gap off ${bowler} with crisp timing.`;
  }
  if (outcome.runs === 0) {
    return `Dot ball. ${bowler} keeps ${batsman} quiet on a tight line.`;
  }
  return `${bowler} to ${batsman}, ${outcome.runs} run${outcome.runs === 1 ? "" : "s"} taken.`;
}
function swapStrike(record) {
  const prevStriker = record.striker;
  record.striker = { ...record.nonStriker, onStrike: true };
  record.nonStriker = { ...prevStriker, onStrike: false };
}
function rotateBowler(record) {
  const bowlers = record.bowlingTeam.bowlers;
  record.currentBowlerIndex = (record.currentBowlerIndex + 1) % bowlers.length;
  record.currentBowlerName = bowlers[record.currentBowlerIndex];
  matchStore.getOrCreateBowlerStats(record, record.currentBowlerName);
}
function buildMatchResult(record) {
  const target = record.target ?? 0;
  const firstInningsScore = target - 1;
  if (record.score >= target) {
    const wicketsInHand = config.maxWickets - record.wickets;
    return `${record.battingTeam.name} won by ${wicketsInHand} wicket${wicketsInHand === 1 ? "" : "s"}`;
  }
  if (record.score === firstInningsScore) {
    return `Match tied between ${record.teamA.name} and ${record.teamB.name}`;
  }
  const runMargin = firstInningsScore - record.score;
  return `${record.bowlingTeam.name} won by ${runMargin} run${runMargin === 1 ? "" : "s"}`;
}
async function startSecondInnings(record) {
  const firstInningsScore = record.score;
  record.firstInnings = {
    teamCode: record.battingTeam.code,
    teamName: record.battingTeam.name,
    score: record.score,
    wickets: record.wickets,
    overs: formatOvers(record.legalBalls)
  };
  record.target = firstInningsScore + 1;
  const previousBatting = record.battingTeam;
  record.battingTeam = record.bowlingTeam;
  record.bowlingTeam = previousBatting;
  record.innings = 2;
  record.score = 0;
  record.wickets = 0;
  record.legalBalls = 0;
  record.nextBatterIndex = 2;
  record.currentBowlerIndex = 0;
  record.striker = createBatsmanState(record.battingTeam.players[0], true);
  record.nonStriker = createBatsmanState(record.battingTeam.players[1], false);
  record.bowlerStats.clear();
  record.currentBowlerName = record.bowlingTeam.bowlers[0];
  matchStore.getOrCreateBowlerStats(record, record.currentBowlerName);
  record.status = "live";
  const message = `Innings break complete. ${record.battingTeam.name} need ${record.target} runs in ${record.totalOvers} overs.`;
  await matchStore.notifyInningsChange(record, message);
}
var BallSimulator = class {
  constructor() {
    this.timer = null;
    this.isRunning = false;
    this.isStepping = false;
  }
  /**
   * Restores the demo match (and its last 500 balls) from PostgreSQL when available,
   * otherwise starts a fresh demo match, then begins the interval timer.
   */
  async start() {
    if (this.isRunning) return;
    if (!matchStore.getRecord(config.demoMatchId)) {
      const restored = await this.tryRestoreDemoMatch();
      if (restored) {
        await matchStore.setMatch(restored);
        console.log(
          `[simulator] Restored match "${restored.id}" (#${restored.matchNumber}, ${restored.score}/${restored.wickets} in ${formatOvers(restored.legalBalls)} ov, ${restored.balls.length} balls loaded).`
        );
      } else {
        const initialRecord = createMatchRecord(
          config.demoMatchId,
          INDIA,
          AUSTRALIA,
          DEMO_VENUE,
          1
        );
        await matchStore.setMatch(initialRecord);
        console.log(`[simulator] Starting fresh demo match "${config.demoMatchId}".`);
      }
    }
    this.isRunning = true;
    this.timer = setInterval(() => {
      void this.stepDemoMatch();
    }, config.demoBallIntervalMs);
    console.log(
      `[simulator] Started demo match "${config.demoMatchId}" (1 ball every ${config.demoBallIntervalMs}ms)`
    );
  }
  /**
   * Stops the interval cleanly during graceful shutdown.
   */
  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.isRunning = false;
  }
  getStatus() {
    return {
      running: this.isRunning,
      intervalMs: config.demoBallIntervalMs,
      matchId: config.demoMatchId
    };
  }
  /**
   * Attempts to restore the demo match state and its last 500 balls from PostgreSQL.
   * Returns null if no match has been saved yet or if loading fails for any reason,
   * so the simulator cleanly falls back to starting a fresh match.
   */
  async tryRestoreDemoMatch() {
    try {
      const saved = await loadMatchRecord(config.demoMatchId);
      if (!saved) {
        return null;
      }
      const balls = await getLastBallsChronological(config.demoMatchId, config.restoreBallLimit);
      const maxDbSequence = await getMaxBallSequence(config.demoMatchId);
      return {
        ...saved,
        // Ensure the next ball sequence is strictly greater than any row already in PostgreSQL.
        ballSequence: Math.max(saved.ballSequence, maxDbSequence),
        balls
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(
        `[simulator] Failed to restore match "${config.demoMatchId}" from PostgreSQL (${message}). Starting fresh.`
      );
      return null;
    }
  }
  /**
   * Advances the given match by one ball immediately (used by both the interval loop
   * and the admin POST /api/matches/:id/simulate { action: "next" } endpoint).
   * An optional `outcomeOverride` lets automated tests verify extras and exact over scoring
   * through the real simulator path without exposing any override over HTTP.
   */
  async triggerNextBall(matchId = config.demoMatchId, outcomeOverride) {
    const result = await this.stepMatch(matchId, outcomeOverride);
    if (!result) return null;
    return {
      ball: result,
      state: matchStore.getMatchState(matchId)
    };
  }
  /**
   * Immediately replaces a match with a fresh match #N+1 while keeping `ballSequence`
   * strictly monotonic so PostgreSQL replay and `since` cursors never collide.
   */
  async forceResetMatch(matchId = config.demoMatchId) {
    const record = matchStore.getRecord(matchId);
    if (!record) return null;
    const nextMatchNumber = record.matchNumber + 1;
    const nextTeamA = nextMatchNumber % 2 === 1 ? INDIA : AUSTRALIA;
    const nextTeamB = nextMatchNumber % 2 === 1 ? AUSTRALIA : INDIA;
    const freshMatch = createMatchRecord(
      matchId,
      nextTeamA,
      nextTeamB,
      DEMO_VENUE,
      nextMatchNumber,
      "Match reset by admin",
      record.ballSequence
    );
    return matchStore.resetMatch(freshMatch, "Match reset by admin");
  }
  /**
   * Advances the demo match by exactly one delivery, guarded so overlapping timer
   * ticks never race if a PostgreSQL round-trip takes longer than the interval.
   */
  async stepDemoMatch() {
    if (this.isStepping) return;
    this.isStepping = true;
    try {
      await this.stepMatch(config.demoMatchId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[simulator] Unexpected error during demo match tick:", message);
    } finally {
      this.isStepping = false;
    }
  }
  async stepMatch(matchId, outcomeOverride) {
    const record = matchStore.getRecord(matchId);
    if (!record) return null;
    const outcome = outcomeOverride ?? rollDeliveryOutcome();
    const isLegalDelivery = outcome.extras !== "wide" && outcome.extras !== "no-ball";
    const totalRuns = outcome.runs + outcome.extraRuns;
    const completedMatchNumber = record.matchNumber;
    const completedInnings = record.innings;
    const over = Math.floor(record.legalBalls / config.ballsPerOver);
    const ballInOver = record.legalBalls % config.ballsPerOver + 1;
    const overLabel = `${over}.${ballInOver}`;
    const facingBatter = record.striker.name;
    const activeBowler = record.currentBowlerName;
    const bowlerStats = matchStore.getOrCreateBowlerStats(record, activeBowler);
    record.score += totalRuns;
    if (isLegalDelivery) {
      record.legalBalls += 1;
      record.striker.balls += 1;
      bowlerStats.legalBalls += 1;
      bowlerStats.overs = formatOvers(bowlerStats.legalBalls);
    }
    if (outcome.runs > 0) {
      record.striker.runs += outcome.runs;
      if (outcome.runs === 4) record.striker.fours += 1;
      if (outcome.runs === 6) record.striker.sixes += 1;
    }
    if (outcome.extras !== "bye") {
      bowlerStats.runsConceded += totalRuns;
    }
    let dismissedBatsman = null;
    if (outcome.isWicket) {
      record.wickets += 1;
      dismissedBatsman = facingBatter;
      if (outcome.wicketType !== "run-out") {
        bowlerStats.wickets += 1;
      }
      if (record.wickets < config.maxWickets && record.nextBatterIndex < record.battingTeam.players.length) {
        const nextBatterName = record.battingTeam.players[record.nextBatterIndex];
        record.nextBatterIndex += 1;
        record.striker = createBatsmanState(nextBatterName, true);
      }
    }
    record.ballSequence += 1;
    const ball = {
      id: `${record.id}-m${record.matchNumber}-b${record.ballSequence}`,
      seq: record.ballSequence,
      sequence: record.ballSequence,
      matchId: record.id,
      innings: record.innings,
      over,
      ballInOver,
      overLabel,
      batsman: facingBatter,
      bowler: activeBowler,
      runs: outcome.runs,
      extras: outcome.extras,
      extraRuns: outcome.extraRuns,
      totalRuns,
      isLegalDelivery,
      isWicket: outcome.isWicket,
      wicketType: outcome.wicketType,
      dismissedBatsman,
      commentary: buildCommentary(activeBowler, facingBatter, outcome),
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    };
    await matchStore.recordBall(record, ball);
    const isOverComplete = isLegalDelivery && record.legalBalls % config.ballsPerOver === 0;
    if (isOverComplete) {
      try {
        const overTotalRuns = calculateOverTotalRuns(
          record,
          completedMatchNumber,
          completedInnings,
          over
        );
        const scoredResults = await scoreOverPredictionsTransaction(
          record.id,
          completedMatchNumber,
          completedInnings,
          over,
          overTotalRuns
        );
        if (scoredResults.length > 0) {
          for (const result of scoredResults) {
            matchStore.emitPredictionResult(record.id, result);
          }
          const leaderboard = await getLeaderboard(record.id, completedMatchNumber, "match");
          matchStore.emitLeaderboardUpdate(record.id, leaderboard);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(
          `[simulator] Failed to score predictions for "${record.id}" over ${over}:`,
          message
        );
      }
    }
    let stateMutatedAfterBall = false;
    const runsThatRotateStrike = outcome.runs + (outcome.extras === "bye" ? outcome.extraRuns : 0);
    if (!outcome.isWicket && runsThatRotateStrike % 2 === 1) {
      swapStrike(record);
      stateMutatedAfterBall = true;
    }
    const maxLegalBalls = record.totalOvers * config.ballsPerOver;
    const isInningsFinished = record.wickets >= config.maxWickets || record.legalBalls >= maxLegalBalls || record.innings === 2 && record.target !== null && record.score >= record.target;
    if (isInningsFinished) {
      if (record.innings === 1) {
        await startSecondInnings(record);
      } else {
        const result = buildMatchResult(record);
        const nextMatchNumber = record.matchNumber + 1;
        const nextTeamA = nextMatchNumber % 2 === 1 ? INDIA : AUSTRALIA;
        const nextTeamB = nextMatchNumber % 2 === 1 ? AUSTRALIA : INDIA;
        const freshMatch = createMatchRecord(
          config.demoMatchId,
          nextTeamA,
          nextTeamB,
          DEMO_VENUE,
          nextMatchNumber,
          result,
          // Keep ball sequence strictly increasing across matches so DB history pagination never collides.
          record.ballSequence
        );
        await matchStore.resetMatch(freshMatch, result);
        console.log(`[simulator] Match ended (${result}). Auto-starting match #${nextMatchNumber}.`);
      }
      return ball;
    }
    if (isOverComplete) {
      swapStrike(record);
      rotateBowler(record);
      stateMutatedAfterBall = true;
    }
    if (stateMutatedAfterBall) {
      await matchStore.persistMatch(record);
    }
    return ball;
  }
};
var ballSimulator = new BallSimulator();

// server/routes/health.ts
var healthRouter = Router3();
healthRouter.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});
healthRouter.get("/health/details", (_req, res) => {
  res.json({
    status: "ok",
    service: "krikbuzz-live-api",
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    matchesActive: matchStore.getMatchCount(),
    wsClientsConnected: wsHub.getClientCount(),
    simulator: ballSimulator.getStatus()
  });
});

// server/routes/matches.ts
import { Router as Router4 } from "express";
var matchesRouter = Router4();
var VALID_MATCH_ID2 = /^[a-zA-Z0-9_-]{1,64}$/;
matchesRouter.get("/matches", (_req, res) => {
  const matches = matchStore.listMatches();
  res.json({
    count: matches.length,
    matches
  });
});
matchesRouter.get("/matches/:id", (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID2.test(matchId)) {
    res.status(400).json({ error: "Invalid match ID format." });
    return;
  }
  const state = matchStore.getMatchState(matchId);
  if (!state) {
    res.status(404).json({ error: `Match "${matchId}" not found.` });
    return;
  }
  res.json(state);
});
matchesRouter.get("/matches/:id/balls", async (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID2.test(matchId)) {
    res.status(400).json({ error: "Invalid match ID format." });
    return;
  }
  const rawSince = req.query.since;
  if (rawSince !== void 0 && rawSince !== "") {
    if (typeof rawSince !== "string" || !/^\d+$/.test(rawSince)) {
      res.status(400).json({ error: 'Query parameter "since" must be a non-negative integer.' });
      return;
    }
    const sinceSeq = Number.parseInt(rawSince, 10);
    if (!Number.isSafeInteger(sinceSeq) || sinceSeq < 0) {
      res.status(400).json({ error: 'Query parameter "since" must be a non-negative integer.' });
      return;
    }
    try {
      const existsInMemory = Boolean(matchStore.getRecord(matchId));
      if (!existsInMemory && !await matchExists(matchId)) {
        res.status(404).json({ error: `Match "${matchId}" not found.` });
        return;
      }
      const balls2 = await getBallsSince(matchId, sinceSeq, config.maxBallsSinceLimit);
      res.json({ balls: balls2 });
      return;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[matches] Failed to fetch balls since ${sinceSeq} for "${matchId}":`, message);
      res.status(500).json({ error: "Failed to load balls." });
      return;
    }
  }
  let limit = 50;
  const rawLimit = req.query.limit;
  if (rawLimit !== void 0) {
    if (typeof rawLimit !== "string" || !/^\d+$/.test(rawLimit)) {
      res.status(400).json({ error: 'Query parameter "limit" must be a positive integer.' });
      return;
    }
    const parsed = Number.parseInt(rawLimit, 10);
    if (parsed < 1) {
      res.status(400).json({ error: 'Query parameter "limit" must be at least 1.' });
      return;
    }
    limit = Math.min(parsed, config.maxBallHistory);
  }
  const balls = matchStore.getRecentBalls(matchId, limit);
  if (balls === null) {
    res.status(404).json({ error: `Match "${matchId}" not found.` });
    return;
  }
  res.json({
    matchId,
    limit,
    count: balls.length,
    order: "newest_first",
    balls
  });
});
matchesRouter.get("/matches/:id/history", async (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID2.test(matchId)) {
    res.status(400).json({ error: "Invalid match ID format." });
    return;
  }
  let limit = 100;
  const rawLimit = req.query.limit;
  if (rawLimit !== void 0) {
    if (typeof rawLimit !== "string" || !/^\d+$/.test(rawLimit)) {
      res.status(400).json({ error: 'Query parameter "limit" must be a positive integer.' });
      return;
    }
    const parsed = Number.parseInt(rawLimit, 10);
    if (parsed < 1) {
      res.status(400).json({ error: 'Query parameter "limit" must be at least 1.' });
      return;
    }
    limit = Math.min(parsed, 200);
  }
  let before;
  const rawBefore = req.query.before;
  if (rawBefore !== void 0 && rawBefore !== "") {
    if (typeof rawBefore !== "string" || !/^\d+$/.test(rawBefore)) {
      res.status(400).json({ error: 'Query parameter "before" must be a positive integer sequence.' });
      return;
    }
    const parsedBefore = Number.parseInt(rawBefore, 10);
    if (parsedBefore < 1) {
      res.status(400).json({ error: 'Query parameter "before" must be at least 1.' });
      return;
    }
    before = parsedBefore;
  }
  try {
    const existsInMemory = Boolean(matchStore.getRecord(matchId));
    if (!existsInMemory && !await matchExists(matchId)) {
      res.status(404).json({ error: `Match "${matchId}" not found.` });
      return;
    }
    const balls = await getBallHistory(matchId, limit, before);
    const nextBefore = balls.length === limit ? balls[balls.length - 1].seq : null;
    res.json({
      matchId,
      limit,
      before: before ?? null,
      nextBefore,
      count: balls.length,
      order: "newest_first",
      balls
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[matches] Failed to load history for "${matchId}":`, message);
    res.status(500).json({ error: "Failed to load match history." });
  }
});
matchesRouter.post("/matches/:id/simulate", requireAuth, requireRole("admin"), async (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID2.test(matchId)) {
    res.status(400).json({ error: "Invalid match ID format." });
    return;
  }
  const body = req.body;
  const action = body?.action;
  if (action !== "next" && action !== "reset") {
    res.status(400).json({ error: 'Field "action" must be either "next" or "reset".' });
    return;
  }
  try {
    if (action === "next") {
      const result = await ballSimulator.triggerNextBall(matchId);
      if (!result) {
        res.status(404).json({ error: `Match "${matchId}" not found.` });
        return;
      }
      res.status(200).json({
        action: "next",
        ball: result.ball,
        state: result.state
      });
      return;
    }
    const state = await ballSimulator.forceResetMatch(matchId);
    if (!state) {
      res.status(404).json({ error: `Match "${matchId}" not found.` });
      return;
    }
    res.status(200).json({
      action: "reset",
      state
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[matches] Simulator action "${action}" failed for "${matchId}":`, message);
    res.status(500).json({ error: "Failed to execute simulator action." });
  }
});

// server/routes/predictions.ts
import { Router as Router5 } from "express";
var predictionsRouter = Router5();
var VALID_MATCH_ID3 = /^[a-zA-Z0-9_-]{1,64}$/;
predictionsRouter.post("/matches/:id/predictions", requireAuth, async (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID3.test(matchId)) {
    res.status(400).json({ error: "Invalid match ID format." });
    return;
  }
  const record = matchStore.getRecord(matchId);
  if (!record) {
    res.status(404).json({ error: `Match "${matchId}" not found.` });
    return;
  }
  const body = req.body;
  if (!isValidBucket(body?.bucket)) {
    res.status(400).json({
      error: `Field "bucket" must be one of: ${VALID_BUCKETS.join(", ")}.`
    });
    return;
  }
  const innings = body?.innings;
  if (innings !== 1 && innings !== 2) {
    res.status(400).json({ error: 'Field "innings" must be 1 or 2.' });
    return;
  }
  const over = body?.over;
  if (typeof over !== "number" || !Number.isInteger(over) || over < 0 || over >= record.totalOvers) {
    res.status(400).json({
      error: `Field "over" must be an integer between 0 and ${record.totalOvers - 1}.`
    });
    return;
  }
  if (innings < record.innings) {
    res.status(409).json({ error: "Predictions are locked for this over" });
    return;
  }
  if (innings > record.innings) {
    res.status(400).json({
      error: "Only the upcoming over in the current innings can be predicted."
    });
    return;
  }
  if (hasOverStarted(record, innings, over)) {
    res.status(409).json({ error: "Predictions are locked for this over" });
    return;
  }
  const { openOver } = getOpenOverInfo(record);
  if (openOver === null) {
    res.status(409).json({ error: "Predictions are locked for this over" });
    return;
  }
  if (over !== openOver) {
    res.status(400).json({
      error: `Only the upcoming over (over ${openOver}) can be predicted.`
    });
    return;
  }
  try {
    const prediction = await createPrediction({
      userId: req.user.id,
      matchId: record.id,
      matchNumber: record.matchNumber,
      innings,
      over,
      bucket: body.bucket
    });
    res.status(201).json(prediction);
  } catch (err) {
    if (isUniqueViolation(err)) {
      res.status(409).json({ error: "You have already predicted this over." });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error("[predictions] Failed to save prediction:", message);
    res.status(500).json({ error: "Failed to save prediction." });
  }
});
predictionsRouter.get("/matches/:id/predictions/me", requireAuth, async (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID3.test(matchId)) {
    res.status(400).json({ error: "Invalid match ID format." });
    return;
  }
  const record = matchStore.getRecord(matchId);
  if (!record) {
    res.status(404).json({ error: `Match "${matchId}" not found.` });
    return;
  }
  try {
    const openInfo = getOpenOverInfo(record);
    const predictions = await getUserPredictions(req.user.id, record.id, record.matchNumber);
    res.json({
      matchId: record.id,
      matchNumber: openInfo.matchNumber,
      innings: openInfo.innings,
      openOver: openInfo.openOver,
      state: openInfo.state,
      predictions
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[predictions] Failed to load predictions for "${matchId}":`, message);
    res.status(500).json({ error: "Failed to load predictions." });
  }
});
predictionsRouter.get("/matches/:id/leaderboard", async (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID3.test(matchId)) {
    res.status(400).json({ error: "Invalid match ID format." });
    return;
  }
  const record = matchStore.getRecord(matchId);
  if (!record) {
    res.status(404).json({ error: `Match "${matchId}" not found.` });
    return;
  }
  const scopeParam = req.query.scope;
  const scope = scopeParam === "all" ? "all" : "match";
  try {
    const leaderboard = await getLeaderboard(record.id, record.matchNumber, scope);
    res.json({
      matchId: record.id,
      matchNumber: record.matchNumber,
      scope,
      leaderboard
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[predictions] Failed to load leaderboard for "${matchId}":`, message);
    res.status(500).json({ error: "Failed to load leaderboard." });
  }
});

// server/app.ts
function createApiApp() {
  const app2 = express();
  app2.set("trust proxy", 1);
  app2.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });
  app2.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      const isExplicitlyAllowed = config.allowedOrigins.includes(origin);
      const isLocalDevOrigin = config.nodeEnv !== "production" && config.allowedOrigins.length === 0 && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
      if (isExplicitlyAllowed || isLocalDevOrigin) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
      }
    }
    if (req.method === "OPTIONS") {
      res.sendStatus(204);
      return;
    }
    next();
  });
  app2.use(express.json({ limit: "64kb" }));
  app2.use("/api", healthRouter);
  app2.use("/api", authRouter);
  app2.use("/api", matchesRouter);
  app2.use("/api", predictionsRouter);
  app2.use("/api", chatRouter);
  app2.use("/api", (_req, res) => {
    res.status(404).json({ error: "API route not found." });
  });
  return app2;
}
function attachFinalErrorHandlers(app2) {
  app2.use((_req, res) => {
    res.status(404).json({ error: "Route not found." });
  });
  app2.use((err, _req, res, _next) => {
    console.error("[server] Unhandled error:", err.message);
    res.status(500).json({ error: "Internal server error." });
  });
}

// server/db/migrations.ts
async function runMigrations() {
  await withTransaction(async (client) => {
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
        created_at TEXT NOT NULL
      );
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower
      ON users (LOWER(TRIM(email)));
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS matches (
        id TEXT PRIMARY KEY,
        match_number INTEGER NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        innings INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        state_json TEXT
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS balls (
        id TEXT PRIMARY KEY,
        match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        innings INTEGER NOT NULL,
        over INTEGER NOT NULL,
        ball_in_over INTEGER NOT NULL,
        sequence INTEGER NOT NULL,
        batsman TEXT NOT NULL,
        bowler TEXT NOT NULL,
        runs INTEGER NOT NULL,
        extras TEXT NOT NULL,
        extra_runs INTEGER NOT NULL,
        total_runs INTEGER NOT NULL,
        is_legal INTEGER NOT NULL,
        is_wicket INTEGER NOT NULL,
        wicket_type TEXT,
        dismissed_batsman TEXT,
        commentary TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (match_id, sequence)
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_balls_match_id
      ON balls (match_id);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_balls_seq
      ON balls (sequence);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_balls_match_sequence
      ON balls (match_id, sequence);
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS predictions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        match_number INTEGER NOT NULL DEFAULT 1,
        innings INTEGER NOT NULL DEFAULT 1 CHECK (innings IN (1, 2)),
        over_number INTEGER NOT NULL,
        bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'won', 'near', 'lost')),
        points INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        UNIQUE (user_id, match_id, match_number, innings, over_number)
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_predictions_user_match
      ON predictions (user_id, match_id);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_predictions_scoring
      ON predictions (match_id, match_number, innings, over_number, status);
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_chat_messages_match_created
      ON chat_messages (match_id, created_at);
    `);
  });
  console.log("[db] Migrations complete (users, matches, balls, predictions, chat_messages).");
}

// server/db/seedAdmin.ts
import bcrypt2 from "bcryptjs";
async function seedAdminUser() {
  const adminEmail = (process.env.ADMIN_EMAIL ?? "").trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD ?? "";
  if (!adminEmail || !adminPassword) {
    console.log("[auth] Admin seeding skipped (ADMIN_EMAIL or ADMIN_PASSWORD not set).");
    return "skipped";
  }
  const existing = await findUserByEmail(adminEmail);
  const passwordHash = await bcrypt2.hash(adminPassword, config.bcryptSaltRounds);
  if (!existing) {
    await createUser({
      email: adminEmail,
      passwordHash,
      name: "Admin",
      role: "admin"
    });
    console.log(`[auth] Admin created for ${adminEmail}.`);
    return "created";
  }
  await ensureAdminRoleAndPassword(adminEmail, passwordHash);
  console.log(`[auth] Admin updated for ${adminEmail}.`);
  return "updated";
}

// server/index.ts
var __filename = fileURLToPath(import.meta.url);
var __dirname = path.dirname(__filename);
var projectRoot = path.resolve(__dirname, "..");
var app = createApiApp();
async function attachFrontend() {
  if (config.nodeEnv !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      root: projectRoot,
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
    return;
  }
  const distDir = path.resolve(projectRoot, "dist");
  const indexHtml = path.resolve(distDir, "index.html");
  if (fs.existsSync(distDir)) {
    app.use(express2.static(distDir));
  }
  app.get(["/", "/api-tester", "/about", "/terms", "/privacy", "/login", "/signup"], (_req, res) => {
    if (fs.existsSync(indexHtml)) {
      res.sendFile(indexHtml);
      return;
    }
    res.status(404).json({ error: "Frontend build not found." });
  });
}
assertDatabaseUrl();
await attachFrontend();
attachFinalErrorHandlers(app);
await runMigrations();
await seedAdminUser();
var server = http.createServer(app);
wsHub.attach(server);
await ballSimulator.start();
server.listen(config.port, "0.0.0.0", () => {
  console.log(
    `[server] Krikbuzz Live API listening on http://localhost:${config.port} (${config.nodeEnv})`
  );
});
function shutdown(signal) {
  console.log(`[server] Received ${signal}, shutting down gracefully...`);
  ballSimulator.stop();
  wsHub.close();
  server.close(() => {
    void closeDb().finally(() => process.exit(0));
  });
  setTimeout(() => {
    void closeDb().finally(() => process.exit(0));
  }, 5e3).unref();
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
