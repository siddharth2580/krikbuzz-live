// server/index.ts
import fs2 from "node:fs";
import http from "node:http";
import path2 from "node:path";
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
  /** Number of recent balls loaded from SQLite on server restart. */
  restoreBallLimit: 500,
  /** Path to the SQLite database file (relative to project root or absolute). */
  databasePath: process.env.DATABASE_PATH?.trim() || "./data/krikbuzz.db",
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

// server/db/usersRepo.ts
import crypto2 from "node:crypto";

// server/db/connection.ts
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
var dbInstance = null;
function resolveDatabasePath() {
  return path.resolve(process.cwd(), config.databasePath);
}
function getDb() {
  if (dbInstance) {
    return dbInstance;
  }
  const dbPath = resolveDatabasePath();
  const dbDir = path.dirname(dbPath);
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
    console.log(`[db] Created database directory: ${dbDir}`);
  }
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  db.pragma("foreign_keys = ON");
  dbInstance = db;
  console.log(`[db] Connected to SQLite database at ${dbPath}`);
  return db;
}
function closeDb() {
  if (!dbInstance) return;
  try {
    dbInstance.close();
    console.log("[db] SQLite database connection closed.");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[db] Error closing SQLite database:", message);
  } finally {
    dbInstance = null;
  }
}

// server/db/usersRepo.ts
function mapRowToInternal(row) {
  return {
    id: row.id,
    email: (row.email ?? "").toLowerCase(),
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
var cachedDb = null;
var selectByIdStmt = null;
var selectByEmailStmt = null;
var insertUserStmt = null;
var promoteAdminStmt = null;
function getStatements() {
  const db = getDb();
  if (cachedDb !== db || !selectByIdStmt || !selectByEmailStmt || !insertUserStmt || !promoteAdminStmt) {
    cachedDb = db;
    selectByIdStmt = db.prepare(
      "SELECT id, email, password_hash, name, role, created_at FROM users WHERE id = ?"
    );
    selectByEmailStmt = db.prepare(
      "SELECT id, email, password_hash, name, role, created_at FROM users WHERE email = ? COLLATE NOCASE"
    );
    insertUserStmt = db.prepare(
      "INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    );
    promoteAdminStmt = db.prepare(
      "UPDATE users SET role = 'admin', password_hash = ? WHERE email = ? COLLATE NOCASE AND role != 'admin' OR (email = ? COLLATE NOCASE AND role = 'admin')"
    );
  }
  return { selectByIdStmt, selectByEmailStmt, insertUserStmt, promoteAdminStmt };
}
function findUserById(id) {
  const { selectByIdStmt: selectByIdStmt2 } = getStatements();
  const row = selectByIdStmt2.get(id);
  return row ? mapRowToInternal(row) : null;
}
function findUserByEmail(email) {
  const normalized = email.trim().toLowerCase();
  const { selectByEmailStmt: selectByEmailStmt2 } = getStatements();
  const row = selectByEmailStmt2.get(normalized);
  return row ? mapRowToInternal(row) : null;
}
function createUser(input) {
  const { insertUserStmt: insertUserStmt2 } = getStatements();
  const id = crypto2.randomUUID();
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  const createdAt = (/* @__PURE__ */ new Date()).toISOString();
  insertUserStmt2.run(id, email, input.passwordHash, name, input.role, createdAt);
  return {
    id,
    email,
    passwordHash: input.passwordHash,
    name,
    role: input.role,
    createdAt
  };
}
function ensureAdminRoleAndPassword(email, passwordHash) {
  const normalized = email.trim().toLowerCase();
  const { promoteAdminStmt: promoteAdminStmt2 } = getStatements();
  promoteAdminStmt2.run(passwordHash, normalized, normalized);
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
    const existing = findUserByEmail(rawEmail);
    if (existing) {
      res.status(409).json({ error: "An account with this email already exists." });
      return;
    }
    const passwordHash = await bcrypt.hash(rawPassword, config.bcryptSaltRounds);
    const created = createUser({
      email: rawEmail,
      passwordHash,
      name: rawName,
      role: "fan"
    });
    const user = toPublicUser(created);
    const token = signAuthToken(user);
    res.status(201).json({ token, user });
  } catch (err) {
    const sqliteErr = err;
    if (sqliteErr?.code === "SQLITE_CONSTRAINT_UNIQUE") {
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
    const account = findUserByEmail(rawEmail);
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
authRouter.get("/auth/me", requireAuth, (req, res) => {
  const account = req.user ? findUserById(req.user.id) : null;
  if (!account) {
    res.status(401).json({ error: "Invalid or expired token." });
    return;
  }
  res.json({ user: toPublicUser(account) });
});

// server/routes/health.ts
import { Router as Router2 } from "express";

// server/db/ballsRepo.ts
function mapBallRow(row) {
  return {
    id: row.id,
    seq: row.sequence,
    sequence: row.sequence,
    matchId: row.match_id,
    innings: row.innings === 2 ? 2 : 1,
    over: row.over,
    ballInOver: row.ball_in_over,
    overLabel: `${row.over}.${row.ball_in_over}`,
    batsman: row.batsman,
    bowler: row.bowler,
    runs: row.runs,
    extras: row.extras,
    extraRuns: row.extra_runs,
    totalRuns: row.total_runs,
    isLegalDelivery: Boolean(row.is_legal),
    isWicket: Boolean(row.is_wicket),
    wicketType: row.wicket_type,
    dismissedBatsman: row.dismissed_batsman,
    commentary: row.commentary,
    timestamp: row.created_at
  };
}
var cachedDb2 = null;
var insertBallStmt = null;
var selectLatestBallsStmt = null;
var selectBallsBeforeStmt = null;
var selectBallsSinceStmt = null;
var selectMaxSequenceStmt = null;
function getStatements2() {
  const db = getDb();
  if (cachedDb2 !== db || !insertBallStmt || !selectLatestBallsStmt || !selectBallsBeforeStmt || !selectBallsSinceStmt || !selectMaxSequenceStmt) {
    cachedDb2 = db;
    insertBallStmt = db.prepare(`
      INSERT OR IGNORE INTO balls (
        id, match_id, innings, over, ball_in_over, sequence,
        batsman, bowler, runs, extras, extra_runs, total_runs,
        is_legal, is_wicket, wicket_type, dismissed_batsman, commentary, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    selectLatestBallsStmt = db.prepare(`
      SELECT
        id, match_id, innings, over, ball_in_over, sequence,
        batsman, bowler, runs, extras, extra_runs, total_runs,
        is_legal, is_wicket, wicket_type, dismissed_batsman, commentary, created_at
      FROM balls
      WHERE match_id = ?
      ORDER BY sequence DESC
      LIMIT ?
    `);
    selectBallsBeforeStmt = db.prepare(`
      SELECT
        id, match_id, innings, over, ball_in_over, sequence,
        batsman, bowler, runs, extras, extra_runs, total_runs,
        is_legal, is_wicket, wicket_type, dismissed_batsman, commentary, created_at
      FROM balls
      WHERE match_id = ? AND sequence < ?
      ORDER BY sequence DESC
      LIMIT ?
    `);
    selectBallsSinceStmt = db.prepare(`
      SELECT
        id, match_id, innings, over, ball_in_over, sequence,
        batsman, bowler, runs, extras, extra_runs, total_runs,
        is_legal, is_wicket, wicket_type, dismissed_batsman, commentary, created_at
      FROM balls
      WHERE match_id = ? AND sequence > ?
      ORDER BY sequence ASC
      LIMIT ?
    `);
    selectMaxSequenceStmt = db.prepare(`
      SELECT MAX(sequence) AS max_seq
      FROM balls
      WHERE match_id = ?
    `);
  }
  return {
    insertBallStmt,
    selectLatestBallsStmt,
    selectBallsBeforeStmt,
    selectBallsSinceStmt,
    selectMaxSequenceStmt
  };
}
function insertBall(ball) {
  const { insertBallStmt: insertBallStmt2 } = getStatements2();
  insertBallStmt2.run(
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
  );
}
function getLastBallsChronological(matchId, limit) {
  const { selectLatestBallsStmt: selectLatestBallsStmt2 } = getStatements2();
  const rows = selectLatestBallsStmt2.all(matchId, limit);
  return rows.reverse().map(mapBallRow);
}
function getBallHistory(matchId, limit, beforeSequence) {
  const { selectLatestBallsStmt: selectLatestBallsStmt2, selectBallsBeforeStmt: selectBallsBeforeStmt2 } = getStatements2();
  const rows = beforeSequence !== void 0 ? selectBallsBeforeStmt2.all(matchId, beforeSequence, limit) : selectLatestBallsStmt2.all(matchId, limit);
  return rows.map(mapBallRow);
}
function getBallsSince(matchId, sinceSeq, limit) {
  const { selectBallsSinceStmt: selectBallsSinceStmt2 } = getStatements2();
  const rows = selectBallsSinceStmt2.all(matchId, sinceSeq, limit);
  return rows.map(mapBallRow);
}
function getMaxBallSequence(matchId) {
  const { selectMaxSequenceStmt: selectMaxSequenceStmt2 } = getStatements2();
  const row = selectMaxSequenceStmt2.get(matchId);
  return row?.max_seq ?? 0;
}

// server/db/matchesRepo.ts
var cachedDb3 = null;
var upsertMatchStmt = null;
var selectMatchByIdStmt = null;
var existsMatchByIdStmt = null;
function getStatements3() {
  const db = getDb();
  if (cachedDb3 !== db || !upsertMatchStmt || !selectMatchByIdStmt || !existsMatchByIdStmt) {
    cachedDb3 = db;
    upsertMatchStmt = db.prepare(`
      INSERT INTO matches (id, match_number, title, status, innings, created_at, updated_at, state_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        match_number = excluded.match_number,
        title = excluded.title,
        status = excluded.status,
        innings = excluded.innings,
        updated_at = excluded.updated_at,
        state_json = excluded.state_json
    `);
    selectMatchByIdStmt = db.prepare(
      "SELECT id, match_number, title, status, innings, created_at, updated_at, state_json FROM matches WHERE id = ?"
    );
    existsMatchByIdStmt = db.prepare(
      "SELECT id FROM matches WHERE id = ?"
    );
  }
  return { upsertMatchStmt, selectMatchByIdStmt, existsMatchByIdStmt };
}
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
function upsertMatch(record) {
  const { upsertMatchStmt: upsertMatchStmt2 } = getStatements3();
  const stateJson = serializeMatchState(record);
  const timestamp = record.updatedAt || (/* @__PURE__ */ new Date()).toISOString();
  upsertMatchStmt2.run(
    record.id,
    record.matchNumber,
    record.title,
    record.status,
    record.innings,
    timestamp,
    timestamp,
    stateJson
  );
}
function matchExists(matchId) {
  const { existsMatchByIdStmt: existsMatchByIdStmt2 } = getStatements3();
  return Boolean(existsMatchByIdStmt2.get(matchId));
}
function loadMatchRecord(matchId) {
  const { selectMatchByIdStmt: selectMatchByIdStmt2 } = getStatements3();
  const row = selectMatchByIdStmt2.get(matchId);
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
   * Inserts or replaces a match record in memory and persists it to SQLite.
   */
  setMatch(record) {
    this.matches.set(record.id, record);
    this.persistMatch(record);
  }
  /**
   * Safely persists the current match snapshot to SQLite.
   * Errors are logged rather than thrown so transient disk glitches never stop the live loop.
   */
  persistMatch(record) {
    try {
      upsertMatch(record);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[store] Failed to persist match "${record.id}":`, message);
    }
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
   * Appends a ball to the bounded in-memory history and emits a `ball:new` event.
   */
  recordBall(record, ball) {
    record.balls.push(ball);
    const memoryCap = Math.max(config.maxBallHistory, config.restoreBallLimit);
    if (record.balls.length > memoryCap) {
      record.balls.splice(0, record.balls.length - memoryCap);
    }
    record.updatedAt = ball.timestamp;
    this.persistMatch(record);
    try {
      insertBall(ball);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[store] Failed to persist ball "${ball.id}":`, message);
    }
    const state = this.toPublicState(record);
    this.emit({ type: "ball:new", matchId: record.id, ball, state });
    return state;
  }
  /**
   * Notifies listeners that the match transitioned from innings 1 to innings 2.
   */
  notifyInningsChange(record, message) {
    record.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    this.persistMatch(record);
    const state = this.toPublicState(record);
    this.emit({ type: "innings:change", matchId: record.id, message, state });
    return state;
  }
  /**
   * Replaces a finished match with a fresh one and emits a `match:reset` event.
   */
  resetMatch(nextRecord, previousResult) {
    this.matches.set(nextRecord.id, nextRecord);
    this.persistMatch(nextRecord);
    const state = this.toPublicState(nextRecord);
    this.emit({
      type: "match:reset",
      matchId: nextRecord.id,
      previousResult,
      state
    });
    return state;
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
          this.subscribeSocket(socket, initialMatchId, sinceParam);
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
      this.subscribeSocket(socket, message.matchId, null);
      return;
    }
    if (message.type === "unsubscribe" && message.matchId) {
      socket.subscriptions.delete(message.matchId);
      socket.replayingMatches.delete(message.matchId);
      socket.replayBuffers.delete(message.matchId);
    }
  }
  subscribeSocket(socket, matchId, sinceSeq) {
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
      return;
    }
    socket.subscriptions.add(matchId);
    socket.replayingMatches.add(matchId);
    socket.replayBuffers.set(matchId, []);
    socket.lastSentSeqByMatch.set(matchId, sinceSeq);
    try {
      const missedBalls = getBallsSince(matchId, sinceSeq, config.maxBallsSinceLimit);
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
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[ws] Replay failed for match "${matchId}" since ${sinceSeq}:`, message);
      this.send(socket, { type: "error", message: "Failed to replay missed balls." });
    } finally {
      socket.replayingMatches.delete(matchId);
      socket.replayBuffers.delete(matchId);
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
    const payload = event.type === "innings:change" ? {
      type: "innings:change",
      matchId: event.matchId,
      data: { message: event.message, state: event.state }
    } : {
      type: "match:reset",
      matchId: event.matchId,
      data: { previousResult: event.previousResult, state: event.state }
    };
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
function startSecondInnings(record) {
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
  matchStore.notifyInningsChange(record, message);
}
var BallSimulator = class {
  constructor() {
    this.timer = null;
    this.isRunning = false;
  }
  /**
   * Seeds the demo match in the in-memory store and starts generating balls.
   */
  start() {
    if (this.isRunning) return;
    if (!matchStore.getRecord(config.demoMatchId)) {
      const restored = this.tryRestoreDemoMatch();
      if (restored) {
        matchStore.setMatch(restored);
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
        matchStore.setMatch(initialRecord);
        console.log(`[simulator] Starting fresh demo match "${config.demoMatchId}".`);
      }
    }
    this.isRunning = true;
    this.timer = setInterval(() => {
      this.stepDemoMatch();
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
   * Attempts to restore the demo match state and its last 500 balls from SQLite.
   * Returns null if no match has been saved yet or if loading fails for any reason,
   * so the simulator cleanly falls back to starting a fresh match.
   */
  tryRestoreDemoMatch() {
    try {
      const saved = loadMatchRecord(config.demoMatchId);
      if (!saved) {
        return null;
      }
      const balls = getLastBallsChronological(config.demoMatchId, config.restoreBallLimit);
      const maxDbSequence = getMaxBallSequence(config.demoMatchId);
      return {
        ...saved,
        // Ensure the next ball sequence is strictly greater than any row already in SQLite.
        ballSequence: Math.max(saved.ballSequence, maxDbSequence),
        balls
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(
        `[simulator] Failed to restore match "${config.demoMatchId}" from SQLite (${message}). Starting fresh.`
      );
      return null;
    }
  }
  /**
   * Advances the given match by one ball immediately (used by both the interval loop
   * and the admin POST /api/matches/:id/simulate { action: "next" } endpoint).
   */
  triggerNextBall(matchId = config.demoMatchId) {
    const result = this.stepMatch(matchId);
    if (!result) return null;
    return {
      ball: result,
      state: matchStore.getMatchState(matchId)
    };
  }
  /**
   * Immediately replaces a match with a fresh match #N+1 while keeping `ballSequence`
   * strictly monotonic so SQLite replay and `since` cursors never collide.
   */
  forceResetMatch(matchId = config.demoMatchId) {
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
   * Advances the demo match by exactly one delivery, automatically switching
   * innings or starting a fresh match when the current one ends.
   */
  stepDemoMatch() {
    this.stepMatch(config.demoMatchId);
  }
  stepMatch(matchId) {
    const record = matchStore.getRecord(matchId);
    if (!record) return null;
    const outcome = rollDeliveryOutcome();
    const isLegalDelivery = outcome.extras !== "wide" && outcome.extras !== "no-ball";
    const totalRuns = outcome.runs + outcome.extraRuns;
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
    matchStore.recordBall(record, ball);
    let stateMutatedAfterBall = false;
    const runsThatRotateStrike = outcome.runs + (outcome.extras === "bye" ? outcome.extraRuns : 0);
    if (!outcome.isWicket && runsThatRotateStrike % 2 === 1) {
      swapStrike(record);
      stateMutatedAfterBall = true;
    }
    const isOverComplete = isLegalDelivery && record.legalBalls % config.ballsPerOver === 0;
    const maxLegalBalls = record.totalOvers * config.ballsPerOver;
    const isInningsFinished = record.wickets >= config.maxWickets || record.legalBalls >= maxLegalBalls || record.innings === 2 && record.target !== null && record.score >= record.target;
    if (isInningsFinished) {
      if (record.innings === 1) {
        startSecondInnings(record);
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
        matchStore.resetMatch(freshMatch, result);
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
      matchStore.persistMatch(record);
    }
    return ball;
  }
};
var ballSimulator = new BallSimulator();

// server/routes/health.ts
var healthRouter = Router2();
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
import { Router as Router3 } from "express";
var matchesRouter = Router3();
var VALID_MATCH_ID = /^[a-zA-Z0-9_-]{1,64}$/;
matchesRouter.get("/matches", (_req, res) => {
  const matches = matchStore.listMatches();
  res.json({
    count: matches.length,
    matches
  });
});
matchesRouter.get("/matches/:id", (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID.test(matchId)) {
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
matchesRouter.get("/matches/:id/balls", (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID.test(matchId)) {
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
      if (!existsInMemory && !matchExists(matchId)) {
        res.status(404).json({ error: `Match "${matchId}" not found.` });
        return;
      }
      const balls2 = getBallsSince(matchId, sinceSeq, config.maxBallsSinceLimit);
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
matchesRouter.get("/matches/:id/history", (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID.test(matchId)) {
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
    if (!existsInMemory && !matchExists(matchId)) {
      res.status(404).json({ error: `Match "${matchId}" not found.` });
      return;
    }
    const balls = getBallHistory(matchId, limit, before);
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
matchesRouter.post("/matches/:id/simulate", requireAuth, requireRole("admin"), (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID.test(matchId)) {
    res.status(400).json({ error: "Invalid match ID format." });
    return;
  }
  const body = req.body;
  const action = body?.action;
  if (action !== "next" && action !== "reset") {
    res.status(400).json({ error: 'Field "action" must be either "next" or "reset".' });
    return;
  }
  if (action === "next") {
    const result = ballSimulator.triggerNextBall(matchId);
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
  const state = ballSimulator.forceResetMatch(matchId);
  if (!state) {
    res.status(404).json({ error: `Match "${matchId}" not found.` });
    return;
  }
  res.status(200).json({
    action: "reset",
    state
  });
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
function migrateUsersTableIfNeeded() {
  const db = getDb();
  const columns = db.prepare("PRAGMA table_info(users)").all();
  const columnNames = new Set(columns.map((c) => c.name));
  if (columnNames.size === 0) {
    db.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
        created_at TEXT NOT NULL
      );
    `);
    return;
  }
  if (columnNames.has("email") && columnNames.has("password_hash") && columnNames.has("name") && columnNames.has("role")) {
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email
      ON users(email COLLATE NOCASE)
      WHERE email IS NOT NULL;
    `);
    return;
  }
  console.log("[db] Migrating users table from Step 3 schema to Step 4A auth schema...");
  db.pragma("foreign_keys = OFF");
  try {
    const rebuildUsers = db.transaction(() => {
      db.exec(`
        CREATE TABLE users_new (
          id TEXT PRIMARY KEY,
          email TEXT UNIQUE COLLATE NOCASE,
          password_hash TEXT NOT NULL,
          name TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
          created_at TEXT NOT NULL
        );
      `);
      const sourceNameExpr = columnNames.has("name") ? "name" : columnNames.has("display_name") ? "display_name" : "'User'";
      db.exec(`
        INSERT INTO users_new (id, email, password_hash, name, role, created_at)
        SELECT id, NULL, '', ${sourceNameExpr}, 'fan', created_at
        FROM users;
      `);
      db.exec("DROP TABLE users;");
      db.exec("ALTER TABLE users_new RENAME TO users;");
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email
        ON users(email COLLATE NOCASE)
        WHERE email IS NOT NULL;
      `);
    });
    rebuildUsers();
  } finally {
    db.pragma("foreign_keys = ON");
  }
}
function runMigrations() {
  const db = getDb();
  migrateUsersTableIfNeeded();
  const migrate = db.transaction(() => {
    db.exec(`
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
    db.exec(`
      CREATE TABLE IF NOT EXISTS balls (
        id TEXT PRIMARY KEY,
        match_id TEXT NOT NULL,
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
        FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
      );
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS predictions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        match_id TEXT NOT NULL,
        over_number INTEGER NOT NULL,
        predicted_outcome TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'won', 'lost')),
        points INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
      );
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        match_id TEXT NOT NULL,
        message TEXT NOT NULL,
        is_flagged INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
      );
    `);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_balls_match_sequence
      ON balls(match_id, sequence);
    `);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_predictions_user_match
      ON predictions(user_id, match_id);
    `);
  });
  migrate();
  console.log("[db] Migrations complete (users, matches, balls, predictions, chat_messages).");
}

// server/db/seedAdmin.ts
import bcrypt2 from "bcryptjs";
function seedAdminUser() {
  const { adminEmail, adminPassword, bcryptSaltRounds } = config;
  if (!adminEmail || !adminPassword) {
    console.log(
      "[auth] Admin seeding skipped (set ADMIN_EMAIL and ADMIN_PASSWORD in .env to enable)."
    );
    return;
  }
  if (adminPassword.length < 8) {
    console.warn("[auth] Admin seeding skipped: ADMIN_PASSWORD must be at least 8 characters.");
    return;
  }
  const existing = findUserByEmail(adminEmail);
  const passwordHash = bcrypt2.hashSync(adminPassword, bcryptSaltRounds);
  if (!existing) {
    createUser({
      email: adminEmail,
      passwordHash,
      name: "Admin",
      role: "admin"
    });
    console.log(`[auth] Seeded admin account for ${adminEmail}.`);
    return;
  }
  const passwordMatches = existing.passwordHash ? bcrypt2.compareSync(adminPassword, existing.passwordHash) : false;
  if (existing.role !== "admin" || !passwordMatches) {
    ensureAdminRoleAndPassword(adminEmail, passwordHash);
    console.log(`[auth] Updated seeded admin credentials/role for ${adminEmail}.`);
  }
}

// server/index.ts
var __filename = fileURLToPath(import.meta.url);
var __dirname = path2.dirname(__filename);
var projectRoot = path2.resolve(__dirname, "..");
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
  const distDir = path2.resolve(projectRoot, "dist");
  const indexHtml = path2.resolve(distDir, "index.html");
  if (fs2.existsSync(distDir)) {
    app.use(express2.static(distDir));
  }
  app.get(["/", "/api-tester", "/about", "/terms", "/privacy", "/login", "/signup"], (_req, res) => {
    if (fs2.existsSync(indexHtml)) {
      res.sendFile(indexHtml);
      return;
    }
    res.status(404).json({ error: "Frontend build not found." });
  });
}
await attachFrontend();
attachFinalErrorHandlers(app);
runMigrations();
seedAdminUser();
var server = http.createServer(app);
wsHub.attach(server);
ballSimulator.start();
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
    closeDb();
    process.exit(0);
  });
  setTimeout(() => {
    closeDb();
    process.exit(0);
  }, 5e3).unref();
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
