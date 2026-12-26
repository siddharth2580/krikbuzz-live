# Krikbuzz Live — Architecture

This document describes the architecture of Krikbuzz Live based directly on the current codebase.

---

## 1. System Overview

```mermaid
flowchart LR
  subgraph Client["React Client (Vite + Tailwind)"]
    UI["Live Match Centre / API Tester / Auth / Pages"]
    Hook["useMatchSocket hook"]
  end

  subgraph Server["Single Node.js Server Process (server/index.ts)"]
    API["Express REST API (/api/*)"]
    WS["WebSocket Hub (/ws via ws)"]
    Store["matchStore (in-memory state + write queue)"]
    Sim["ballSimulator (setInterval loop)"]
    AI["AI Services\n(commentaryService, askService, moderationService)"]
  end

  DB[("PostgreSQL (Neon)\nvia pg.Pool")]
  Gemini["Gemini API\n(@google/genai Interactions API)"]

  UI -->|"REST + Bearer JWT"| API
  Hook <-->|"WebSocket /ws?matchId=demo&since=<seq>"| WS
  API --> Store
  API --> DB
  API --> AI
  Sim -->|"generates ball every DEMO_BALL_INTERVAL_MS"| Store
  Sim -->|"background AI commentary"| AI
  Store -->|"ball:new, commentary, chat, leaderboard,\ninnings:change, match:reset"| WS
  Store -->|"serialized upsertMatch + insertBall"| DB
  WS -->|"replay missed balls & chat:history"| DB
  AI -->|"server-side calls (store: false)"| Gemini
```

### Runtime Startup Sequence (`server/index.ts`)
1. Validates `DATABASE_URL` via `assertDatabaseUrl()` (fails fast without logging credentials).
2. Logs Gemini configuration once via `logCommentaryStartupConfig()` (`GEMINI_API_KEY=set|missing`, `GEMINI_MODEL`, `COMMENTARY_MODE`).
3. Attaches Vite middleware (development) or static `dist/` assets (production).
4. Runs idempotent DDL migrations (`runMigrations()`) and optionally seeds/updates the admin account (`seedAdminUser()`).
5. Attaches the WebSocket server (`wsHub.attach(server)`) to the same HTTP server as Express.
6. Restores the `demo` match and its last `500` balls from PostgreSQL (keeping `ballSequence` strictly greater than `MAX(sequence)`), then starts the simulator timer.

---

## 2. Data Flow of One Ball

The delivery pipeline runs inside `BallSimulator.stepMatch` (`server/simulator/ballSimulator.ts`):

1. **Generate outcome & mutate match state:** Computes runs, extras (`wide`, `no-ball`, `bye`, `none`), wicket flags, `over`, `ballInOver`, and increments `record.ballSequence` (`seq`). Builds the immutable `BallEvent` with template `commentary` and `ai_commentary: null`.
2. **Persist to PostgreSQL (ordered per match):** `matchStore.recordBall(record, ball)` appends the ball to bounded in-memory history (`Math.max(maxBallHistory, restoreBallLimit)`) and enqueues serialized writes per `matchId` so `upsertMatch(record)` always finishes before `insertBall(ball)` (preventing foreign-key races).
3. **Broadcast over WebSocket immediately:** As soon as `recordBall` completes, `matchStore` emits `ball:new`, and `wsHub` immediately pushes `{ type: "ball", seq, ball, state }` to all subscribed sockets. Neither prediction scoring nor AI commentary has started yet.
4. **AI commentary (fire-and-forget, background):** If `shouldGenerateAiCommentary(ball)` returns `true`, the simulator calls `void this.generateAndAttachAiCommentary(record.id, { ...ball })` **without awaiting it**. When Gemini finishes (within the 4s timeout), it updates `balls.ai_commentary` in PostgreSQL, updates the in-memory ball if present, and emits `{ type: "commentary", seq, text }` so clients replace the template line in place with an **AI** badge.
5. **Prediction scoring (after broadcast, on over completion):** When `isLegalDelivery && record.legalBalls % 6 === 0`, the simulator sums total runs for the completed over (including wides, no-balls, and byes) and runs `scoreOverPredictionsTransaction(...)` inside a PostgreSQL transaction (`BEGIN` / `COMMIT` / `ROLLBACK`), ensuring each over is scored once. Scored results emit `prediction_result` and an updated `leaderboard` event over WebSocket.
6. **Strike/bowler rotation & innings/match transitions:** Rotates strike on odd runs, rotates bowler and strike at end of over, transitions to 2nd innings or auto-resets to match `#N+1` while preserving monotonic `ballSequence`, and persists the updated match snapshot.

---

## 3. Reconnect and Replay

Implemented in `server/services/wsHub.ts` and `server/db/ballsRepo.ts`:

1. Clients track the highest `seq` received and reconnect with `/ws?matchId=demo&since=<seq>` (validated as a non-negative integer; invalid values return `{ type: "error" }`).
2. **Subscribe and buffer before querying the DB:** The server immediately adds the socket to `subscriptions`, marks the match in `replayingMatches`, initializes `replayBuffers.set(matchId, [])`, and sets `lastSentSeqByMatch` to `sinceSeq`.
3. **Live balls during replay are buffered:** Inside `broadcastMatchEvent`, if a live `ball:new` event arrives while the socket is still in `replayingMatches`, it is pushed into that socket's `replayBuffers` queue instead of being sent out of order.
4. **Ordered DB replay:** The server queries PostgreSQL via `getBallsSince(matchId, sinceSeq, 5000)` (`WHERE match_id = $1 AND sequence > $2 ORDER BY sequence ASC LIMIT $3`), emitting each missed ball (including persisted `ai_commentary`) as `{ type: "ball", seq, ball, state }`, skipping any `seq <= highestSeq`.
5. **Flush and dedupe:** Buffered live balls are sorted by `seq`, deduplicated against `highestSeq`, and sent after the DB rows. `lastSentSeqByMatch` is updated to `highestSeq`, the replay buffer is cleared, and `chat:history` (last 20 messages) is sent.
6. **HTTP fallback:** Clients can also read the exact same PostgreSQL cursor via `GET /api/matches/:id/balls?since=<seq>`.

---

## 4. Data Model

Tables are created idempotently in `server/db/migrations.ts` using `CREATE TABLE IF NOT EXISTS` inside a transaction (`withTransaction`):

| Table | Key Columns | Constraints & Indexes |
| --- | --- | --- |
| `users` | `id`, `email`, `password_hash`, `name`, `role`, `created_at` | `PRIMARY KEY (id)`, `UNIQUE (email)`, unique index `idx_users_email_lower` on `LOWER(TRIM(email))`, `CHECK (role IN ('fan', 'admin'))` |
| `matches` | `id`, `match_number`, `title`, `status`, `innings`, `created_at`, `updated_at`, `state_json` | `PRIMARY KEY (id)`. `state_json` holds the full live snapshot (teams, batsmen, `bowlerStats`, target, `ballSequence`) for seamless restarts. |
| `balls` | `id`, `match_id`, `innings`, `over`, `ball_in_over`, `sequence`, `batsman`, `bowler`, `runs`, `extras`, `extra_runs`, `total_runs`, `is_legal`, `is_wicket`, `wicket_type`, `dismissed_batsman`, `commentary`, `ai_commentary`, `created_at` | `PRIMARY KEY (id)`, `FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE`, **`UNIQUE (match_id, sequence)`**, indexes `idx_balls_match_id`, `idx_balls_seq`, `idx_balls_match_sequence`. Startup migration also runs `ALTER TABLE balls ADD COLUMN IF NOT EXISTS ai_commentary TEXT`. |
| `predictions` | `id`, `user_id`, `match_id`, `match_number`, `innings`, `over_number`, `bucket`, `status`, `points`, `created_at` | `PRIMARY KEY (id)`, FKs to `users(id)` and `matches(id)` (`ON DELETE CASCADE`), **`UNIQUE (user_id, match_id, match_number, innings, over_number)`** (one prediction per user per over per match instance & innings), `CHECK (innings IN (1, 2))`, `CHECK (bucket IN ('0-5', '6-10', '11+'))`, `CHECK (status IN ('pending', 'won', 'near', 'lost'))`, indexes `idx_predictions_user_match`, `idx_predictions_scoring`. |
| `chat_messages` | `id`, `user_id`, `match_id`, `text`, `created_at` | `PRIMARY KEY (id)`, FKs to `users(id)` and `matches(id)` (`ON DELETE CASCADE`), index `idx_chat_messages_match_created` on `(match_id, created_at)`. |

> Note on `match_number`: Because the continuous demo match reuses `match_id = 'demo'` when it loops, `match_number` is part of the `predictions` uniqueness constraint so match `#2` accepts fresh predictions while keeping historical match `#1` rows intact for `?scope=all`.

---

## 5. Auth, Roles, and Rate Limits

### Authentication (`server/routes/auth.ts`, `server/middleware/auth.ts`)
- Passwords are hashed with `bcryptjs` (`config.bcryptSaltRounds = 10`). Login always compares against a precomputed dummy hash when an email does not exist to prevent timing-based account enumeration.
- Tokens are signed HS256 JWTs valid for `7d`, containing `{ sub, email, name, role }`. `JWT_SECRET` is required in production; in dev/test without it, an ephemeral `crypto.randomBytes(32)` secret is generated per process.
- `requireAuth` validates `Authorization: Bearer <token>` on the server (`401` on missing/invalid/expired tokens) and populates `req.user`.

### Roles
- **`fan`:** Hardcoded on `POST /api/auth/signup` so clients can never self-elevate. Allowed to submit predictions, read `/predictions/me`, post chat messages, and call `/ask`.
- **`admin`:** Seeded or updated idempotently at startup from `ADMIN_EMAIL` and `ADMIN_PASSWORD` (`server/db/seedAdmin.ts`). Required via `requireRole('admin')` for `POST /api/matches/:id/simulate` (`403` for `fan`).

### Rate Limits (in-memory per Node process)
| Endpoint | Limiter | Limit |
| --- | --- | --- |
| `POST /api/auth/signup` | `createRateLimiter` (`server/middleware/rateLimit.ts`) | 10 requests / 60s |
| `POST /api/auth/login` | `createRateLimiter` (`server/middleware/rateLimit.ts`) | 15 requests / 60s |
| `POST /api/matches/:id/chat` | Sliding window per user (`server/services/chatRateLimiter.ts`) | 5 messages / 10s (`429` + `Retry-After`) |
| `POST /api/matches/:id/ask` | Sliding window per user (`server/services/askRateLimiter.ts`) | 5 questions / 60s (`429` + `Retry-After`) |

---

## 6. AI Design

All Gemini calls run strictly server-side using `@google/genai` (`ai.interactions.create`, `User-Agent: 'aistudio-build'`, `store: false`). `GEMINI_API_KEY` is never exposed to the browser or written to logs.

### AI Commentary (`server/services/commentaryService.ts`)
- **Strict grounding:** Prompt includes only the single ball's fields (`over`, `bowler`, `batsman`, `runs`, `extras`, `extraRuns`, `wicketType`). No scores, career stats, venue facts, or template text are sent.
- **Non-blocking & bounded:** Fired without `await` after the ball is already broadcast. Uses `temperature: 0.7`, plain-text sanitizer capped at 25 words, a `4000ms` timeout, and `MAX_CONCURRENT_COMMENTARY_CALLS = 3` (extra simultaneous calls log `reason=queue full` and skip).
- **Observability:** Logs startup status once and one line per attempt (`commentary ok seq=N` or `commentary failed seq=N reason=<short error>`). Late SDK rejections after the 4s timeout are caught inside `withTimeout` so underlying `429`/`401` errors update cooldown state without unhandled rejections.
- **Quota-safe `COMMENTARY_MODE`:**
  - `"important"` *(default)*: Generates commentary only for wickets, `4`s, `6`s, `wide`s, `no-ball`s, and the last legal ball of each over (`isInterestingBall`). Routine deliveries keep template commentary with no AI badge.
  - `"all"`: Attempts AI commentary for every ball.
  - **60s `429` cooldown:** Skips all commentary calls during cooldown to save daily quota for chat moderation and Ask the Match.
  - **Dedupe cache:** Tracks `(matchId, seq)` in a bounded `Set` (max 2,000 entries) and skips any ball that already has persisted `ai_commentary` (safe across restarts).

### Ask the Match (`server/db/matchFactsRepo.ts`, `server/services/askService.ts`, `server/services/askGuardrail.ts`)
- **SQL facts first:** Parameterized PostgreSQL queries aggregate `score`, `wickets`, `overs`, `runRate`, `innings`, `target`, `topScorers`, `bestBowler` (excluding byes from runs conceded and run-outs from wickets), `fours`, `sixes`, `extras`, `last6Balls`, and `recentWickets` for the current match instance (`LEFT(id, LENGTH($3)) = $3` matching `${matchId}-m${matchNumber}-b`). Timestamps and internal IDs are omitted so unrelated numbers cannot enter the prompt or guardrail.
- **Strict generation:** Calls Gemini with `{ facts, question }`, `temperature: 0` (omitted if `GEMINI_MODEL` matches `gemini-helium` or `gemini-4-*`), a 6s timeout (`503` on failure/timeout), and instructions to quote exact numbers, refuse opinion/prediction/off-topic prompts, and reply `"I don't have that information in this match's data."` when facts cannot answer.
- **Number guardrail (`verifyAnswerNumbers`):** Extracts every number (integers, decimals, comma-formatted) from the answer and verifies each against `facts` and `question`. Any unverified number causes the entire answer to be replaced with `"I can't verify that from the match data."`.

### Chat Moderation (`server/services/moderationService.ts`)
- **Stage 1 (local fast path):** Synchronous English/Hinglish regex blocklist plus de-obfuscation (leetspeak mapping, repeated-letter collapsing, spaced-out evasion joining) blocks obvious abuse, threats, sexual content, and spam without calling Gemini.
- **Stage 2 (Gemini):** Only messages passing the local check hit Gemini with `temperature: 0`, structured JSON (`response_format` requiring `{ allowed: boolean, reason: string }`), and a `3000ms` timeout. If Gemini is missing, rejected, times out, or returns invalid JSON, it falls back cleanly to the local verdict.

---

## 7. Trade-offs

- **PostgreSQL instead of SQLite:** Earlier builds used SQLite (`better-sqlite3`), but container disks are ephemeral and wiped on redeploy/restart. Migrating to hosted PostgreSQL (Neon via `pg.Pool`) ensures users, match history, predictions, chat messages, and `ai_commentary` survive restarts and redeploys.
- **Only interesting balls get AI commentary by default:** On the free tier (`gemini-2.5-flash` routing to `gemini-3.5-flash-lite` with a 500 requests/day cap), generating commentary for every ball at 1 ball every 3 seconds exhausts daily quota in ~25 minutes. Filtering to wickets, boundaries, wides, no-balls, and over-end balls (plus a 60s `429` cooldown and `seq` cache) stretches quota and protects Ask the Match and chat moderation.
- **Public reads, authenticated writes:** Live match state, balls, history, leaderboards, and chat history are publicly readable so anyone opening the link sees the match immediately with low friction. Mutations (`POST` predictions, chat, Ask the Match, and admin simulator controls) require a verified Bearer JWT to tie accountability, uniqueness constraints, and per-user rate limits to real accounts.

---

## 8. What Breaks First at 100,000 Fans & Scaling Plan

### What Breaks First Today
1. **Single Node.js process holding all WebSockets & fan-out CPU:** `wsHub` tracks every open socket in one `WebSocketServer` instance and calls `JSON.stringify` / `socket.send` in a single event loop. At 100,000 concurrent fans, memory per socket, heartbeat ping loops, and per-ball broadcast latency saturate one process.
2. **Per-ball synchronous database writes & replay spikes:** Every ball executes serialized `upsertMatch` + `insertBall` writes on the hot path before broadcasting, and a brief network flap across tens of thousands of clients triggers simultaneous `GET /balls?since=...` and `getBallsSince` PostgreSQL replay queries plus `getMatchFactsFromDb` aggregations.
3. **Gemini API quota & concurrency:** Free-tier daily quotas (500 RPD) and the in-process `MAX_CONCURRENT_COMMENTARY_CALLS = 3` cap cannot serve large concurrent Ask the Match and chat moderation traffic.
4. **In-memory single-instance state:** `matchStore`, rate limiters, the `seq` commentary cache, and the `429` cooldown exist only inside one process's memory.

### Scaling Plan *(Planned — Not Implemented)*
> **Important:** Redis, queues, read caches, load balancers, and multi-instance fan-out described below are a **future scaling plan only — none of them are implemented in the current codebase.**

1. **Horizontal WebSocket tier + Redis pub/sub *(planned, not implemented)*:** Run multiple stateless Node.js API/WS instances behind a load balancer, using **Redis pub/sub** to distribute match events (`ball`, `commentary`, `chat`, `leaderboard`, `prediction_result`) across every instance so each instance fans out only to its locally connected subset of sockets.
2. **Read cache for scoreboard & replay *(planned, not implemented)*:** Cache hot read payloads (`GET /api/matches/:id`, recent balls, leaderboards, and recent `since` windows) in memory/Redis so reconnect storms and polling fans avoid hitting PostgreSQL directly.
3. **Batched/decoupled DB writes:** Separate the live broadcast path from durable batch persistence (or write-behind queue) and move the simulator to a single dedicated worker/leader process so multiple web instances do not run duplicate timers.
4. **Background queue for AI calls:** Route AI commentary, Ask the Match, and moderation through a durable job queue with backpressure, per-feature budgets, and distributed rate limiting (backed by Redis).
5. **Paid Gemini quota:** Upgrade from Free Tier to a billing-enabled Gemini API quota to handle sustained commentary, moderation, and concurrent Ask the Match demand.
