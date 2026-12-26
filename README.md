# Krikbuzz Live

**Live app:** https://krikbuzz-live-siddharth.ai.studio

Krikbuzz Live is a full-stack, real-time cricket match centre featuring a continuous server-driven T20 match simulator, PostgreSQL persistence, WebSocket streaming with gap-free reconnect replay, over-run predictions with a live leaderboard, moderated fan chat, and grounded Gemini AI commentary and Q&A.

---

## Features

- **Live T20 Ball Simulator:** Generates a continuous match (`demo`, India vs Australia) on a server interval, tracking score, wickets, overs, striker/non-striker, bowler rotation, extras (`wide`, `no-ball`, `bye`), 2nd-innings chase target, and automatic match restarts with strictly increasing `seq` numbers.
- **Real-Time WebSocket Streaming:** Broadcasts snapshots, balls, innings changes, match resets, AI commentary upgrades, prediction results, leaderboard updates, and chat over `/ws` with heartbeat pings and gap-free `?since=<seq>` replay.
- **PostgreSQL Persistence:** Automatically creates and migrates `users`, `matches`, `balls` (including `ai_commentary`), `predictions`, and `chat_messages` on server startup. Restores the latest match state and last 500 balls on restart so `seq` stays monotonic.
- **Authentication & Roles:** Email/password signup and login using `bcryptjs` password hashes and 7-day HS256 JWT Bearer tokens (`fan` and `admin` roles).
- **Over Predictions & Leaderboard:** Authenticated fans predict the run bucket (`0-5`, `6-10`, `11+`) for the upcoming over. Predictions lock as soon as any ball (including an extra) of that over is bowled, score transactionally when the over finishes (`10` pts exact, `3` pts adjacent, `0` pts miss), and update the top-20 leaderboard (`match` or `all` scope).
- **Moderated Fan Chat:** Authenticated chat (1–200 chars, 5 messages per 10 seconds per user) protected by a fast local English/Hinglish blocklist followed by Gemini structured-JSON moderation with a 3-second timeout fallback.
- **AI Commentary (Quota-Safe & Non-Blocking):** Broadcasts template commentary immediately, then generates a single plain-text Gemini line in the background (4-second timeout, max 3 concurrent calls) for interesting balls (by default), saves it to `balls.ai_commentary`, and swaps it into the feed with an **AI** badge.
- **Ask the Match:** Authenticated Q&A (`#ask`, 3–200 chars, 5 questions per minute per user) grounded strictly on SQL-computed match facts and verified by a post-generation number guardrail.
- **Built-in Pages:** Live Match Centre (`/`), API Tester (`/api-tester`), Login/Signup (`/login`, `/signup`), About (`/about`), FAQ (`/faq`), Terms (`/terms`), and Privacy (`/privacy`).

---

## Tech Stack

| Layer | Technologies |
| --- | --- |
| Frontend | React 19, TypeScript, Vite 8, Tailwind CSS 4 (`@tailwindcss/vite`), `lucide-react` |
| Backend | Node.js, Express 4, `tsx`, `ws` (WebSocket), `dotenv`, `esbuild` |
| Database | PostgreSQL via `pg` (connection `Pool`, Neon-compatible SSL handling) |
| Auth | `bcryptjs`, `jsonwebtoken` (HS256 Bearer JWT) |
| AI | `@google/genai` (server-side Interactions API, `ai.interactions.create`) |
| Testing | Vitest 5, Supertest 7 |

---

## Setup & Run Commands

### Prerequisites

- Node.js
- A PostgreSQL database connection string (e.g. Neon) set in `DATABASE_URL`
- A Gemini API key in `GEMINI_API_KEY` (optional for basic simulation; required for AI commentary, Ask the Match, and Gemini chat moderation)

### Install & Configure

```bash
npm install
cp .env.example .env
# Fill in DATABASE_URL and any optional variables in .env
```

> Startup fails fast if `DATABASE_URL` is missing (it never logs the URL or password). Schema migrations run automatically when the server starts.

### Scripts (from `package.json`)

| Command | Actual Script | Purpose |
| --- | --- | --- |
| `npm run dev` | `tsx server/index.ts` | Start Express + Vite dev middleware + WebSocket + simulator on `PORT` (default `3000`). |
| `npm run dev:watch` | `tsx watch server/index.ts` | Same as `dev`, with automatic restart on file changes. |
| `npm run build` | `esbuild server/index.ts --bundle --platform=node --format=esm --packages=external --outfile=dist-server/index.js && vite build` | Bundle the server to `dist-server/index.js` and build the frontend to `dist/`. |
| `npm start` | `node dist-server/index.js` | Run the production build serving static files from `dist/`. |
| `npm run preview` | `vite preview` | Preview the built Vite frontend bundle. |
| `npm run clean` | `rm -rf dist dist-server server.js` | Remove compiled build artifacts. |
| `npm run lint` | `tsc --noEmit` | Run TypeScript type checking with no emit. |
| `npm test` | `vitest run` | Execute the Vitest test suite. |

---

## Environment Variables

All variables below are defined in `.env.example` (no real secret values are stored in the repository):

| Variable | Default / Example | Required | Description |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | `""` (placeholder in `.env.example`) | For AI features | Server-side Gemini API key. Never sent to the browser or logged. |
| `GEMINI_MODEL` | `"gemini-2.5-flash"` | No | Gemini model used for commentary, Ask the Match, and chat moderation. |
| `COMMENTARY_MODE` | `"important"` | No | AI commentary filter: `"important"` (default) or `"all"`. |
| `APP_URL` | placeholder in `.env.example` | No | Hosted application URL injected by the runtime. |
| `PORT` | `3000` | No | HTTP and WebSocket server port. |
| `NODE_ENV` | `development` | No | Runtime mode (`development` or `production`). |
| `DEMO_BALL_INTERVAL_MS` | `3000` | No | Milliseconds between simulated deliveries on the `demo` match. |
| `MAX_BALL_HISTORY` | `300` | No | Max recent balls kept per match in memory and returned by `GET /api/matches/:id/balls` without `since`. |
| `ALLOWED_ORIGINS` | `""` | No | Comma-separated allowed CORS origins (blank allows localhost/127.0.0.1 in non-production). |
| `DATABASE_URL` | `""` | **Yes** | PostgreSQL connection string. Server exits at startup if missing. |
| `TEST_DATABASE_URL` | `""` | For DB tests | Optional PostgreSQL URL for `npm test` (creates an isolated schema per test file). |
| `JWT_SECRET` | placeholder in `.env.example` | Prod: **Yes** | Secret for signing 7-day JWTs. In dev/test without it, an ephemeral random secret is generated. |
| `ADMIN_EMAIL` | `"admin@example.com"` | No | Optional email to create/update the seeded `admin` account on startup. |
| `ADMIN_PASSWORD` | placeholder in `.env.example` | No | Optional password for the seeded `admin` account (never logged). |

---

## API Reference

All REST routes are mounted under `/api`. Protected routes expect `Authorization: Bearer <token>`.

Set helper variables for examples:

```bash
export BASE_URL="http://localhost:3000"
export TOKEN="<paste-jwt-here>"
```

### Health

#### `GET /api/health`
Minimal liveness check returning `{ "status": "ok" }`.

```bash
curl "$BASE_URL/api/health"
```

#### `GET /api/health/details`
Extended diagnostics: uptime, active match count, connected WebSocket clients, and simulator status.

```bash
curl "$BASE_URL/api/health/details"
```

### Auth

#### `POST /api/auth/signup`
Creates a `fan` user (email valid, password 8–128 chars, name 2–30 chars). Rate-limited to 10 requests/minute. Returns `201 { token, user }`.

```bash
curl -X POST "$BASE_URL/api/auth/signup" \
  -H "Content-Type: application/json" \
  -d '{"email":"fan@example.com","password":"StrongPassword123!","name":"Aarav"}'
```

#### `POST /api/auth/login`
Verifies credentials with bcrypt. Rate-limited to 15 requests/minute. Returns `200 { token, user }` or `401`.

```bash
curl -X POST "$BASE_URL/api/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"fan@example.com","password":"StrongPassword123!"}'
```

#### `GET /api/auth/me` *(Auth required)*
Returns the current signed-in user `{ user }`.

```bash
curl "$BASE_URL/api/auth/me" \
  -H "Authorization: Bearer $TOKEN"
```

### Matches & Balls

#### `GET /api/matches`
Lists active matches with summary fields.

```bash
curl "$BASE_URL/api/matches"
```

#### `GET /api/matches/:id`
Returns full live `MatchState` (score, wickets, overs, current batsmen, current bowler, run rate, target, `last12Balls`).

```bash
curl "$BASE_URL/api/matches/demo"
```

#### `GET /api/matches/:id/balls`
- Without `since`: returns the latest balls (newest first, default `limit=50`, capped at `MAX_BALL_HISTORY`).
- With `?since=<seq>`: reads PostgreSQL for all balls with `seq > since` (oldest first, capped at `5000`). Includes `ai_commentary`.

```bash
# Latest 20 balls
curl "$BASE_URL/api/matches/demo/balls?limit=20"

# Replay missed balls since seq 100
curl "$BASE_URL/api/matches/demo/balls?since=100"
```

#### `GET /api/matches/:id/history`
Paginates older balls directly from PostgreSQL (newest first, `limit` 1–200 default `100`, optional `before=<seq>` cursor).

```bash
curl "$BASE_URL/api/matches/demo/history?limit=50&before=200"
```

#### `POST /api/matches/:id/simulate` *(Admin only)*
Controls the match simulator. Body: `{ "action": "next" | "reset" }`. Returns `401` if unauthenticated, `403` for `fan`.

```bash
# Advance by one ball immediately
curl -X POST "$BASE_URL/api/matches/demo/simulate" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"action":"next"}'

# Reset to a fresh match while keeping seq increasing
curl -X POST "$BASE_URL/api/matches/demo/simulate" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"action":"reset"}'
```

### Predictions & Leaderboard

> Over numbers are **0-based** (`0` = 1st over, `19` = 20th over).

#### `POST /api/matches/:id/predictions` *(Auth required)*
Submits a prediction for the currently open upcoming over. `bucket` must be `"0-5"`, `"6-10"`, or `"11+"`. Returns `201` on success, `409` if the over has already started or was already predicted.

```bash
curl -X POST "$BASE_URL/api/matches/demo/predictions" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"innings":1,"over":1,"bucket":"6-10"}'
```

#### `GET /api/matches/:id/predictions/me` *(Auth required)*
Returns the current user's predictions for the active match instance along with `openOver` and `state` (`"open"` or `"locked"`).

```bash
curl "$BASE_URL/api/matches/demo/predictions/me" \
  -H "Authorization: Bearer $TOKEN"
```

#### `GET /api/matches/:id/leaderboard`
Public top-20 leaderboard (`?scope=match` default for current match instance, or `?scope=all` across looping matches). Never exposes emails or password hashes.

```bash
curl "$BASE_URL/api/matches/demo/leaderboard?scope=match"
curl "$BASE_URL/api/matches/demo/leaderboard?scope=all"
```

### Fan Chat

#### `GET /api/matches/:id/chat`
Public chat history ordered oldest first (`limit` 1–100, default `50`). Display names only (no emails).

```bash
curl "$BASE_URL/api/matches/demo/chat?limit=50"
```

#### `POST /api/matches/:id/chat` *(Auth required)*
Posts a message (`text`: 1–200 chars). Rate-limited to 5 messages per 10 seconds per user (`429` with `retryAfterSeconds` + `Retry-After`). Runs local blocklist + Gemini moderation (`422` if blocked). Returns `201 { message }`.

```bash
curl -X POST "$BASE_URL/api/matches/demo/chat" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"text":"What a cracking cover drive!"}'
```

### Ask the Match

#### `POST /api/matches/:id/ask` *(Auth required)*
Answers a question about the current match (`question`: 3–200 chars). Rate-limited to 5 questions per 60 seconds per user (`429` with `retryAfterSeconds` + `Retry-After`). Returns `200 { "answer": "..." }` or `503` if Gemini fails or times out (6s).

```bash
curl -X POST "$BASE_URL/api/matches/demo/ask" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"question":"Who is the top scorer?"}'
```

---

## WebSocket Protocol

Connect to:

```text
ws://localhost:3000/ws?matchId=demo
ws://localhost:3000/ws?matchId=demo&since=<seq>
```

### Client → Server Messages

| `type` | Payload | Behavior |
| --- | --- | --- |
| `subscribe` | `{ "type": "subscribe", "matchId": "demo" }` | Subscribes to match updates (sends `match:snapshot` + `chat:history`). |
| `unsubscribe` | `{ "type": "unsubscribe", "matchId": "demo" }` | Unsubscribes and clears any replay buffer for that match. |
| `ping` | `{ "type": "ping" }` | Server replies with `{ "type": "pong", "timestamp": "..." }`. |

### Server → Client Messages

| `type` | Shape | When Sent |
| --- | --- | --- |
| `match:snapshot` | `{ type, matchId, data: MatchState }` | Initial connect without `since` (includes `last12Balls`). |
| `ball` | `{ type, seq, ball: BallEvent, state: MatchState }` | Every new delivery and every replayed delivery when `since` is passed (`ball.ai_commentary` included). |
| `commentary` | `{ type, seq, text }` | Async AI commentary upgrade matching an earlier ball by `seq`. |
| `innings:change` | `{ type, matchId, data: { message, state } }` | Transition from 1st to 2nd innings. |
| `match:reset` | `{ type, matchId, data: { previousResult, state } }` | Match completion auto-restart or admin reset. |
| `prediction_result` | `{ type, userId, over, points, status }` | Over finished and predictions scored. |
| `leaderboard` | `{ type, leaderboard: LeaderboardEntry[] }` | Updated leaderboard after scoring an over. |
| `chat:history` | `{ type, messages: ChatMessage[] }` | Last 20 chat messages sent on connect/subscribe. |
| `chat` | `{ type, message: ChatMessage }` | New approved fan chat message. |
| `pong` | `{ type, timestamp }` | Response to client `ping`. |
| `error` | `{ type, message }` | Invalid query/message or unknown match. |

---

## Roles (`fan` and `admin`)

- **`fan`:** Default and only role assigned by `POST /api/auth/signup` (clients cannot self-elevate). Can read public match data, submit over predictions, view personal predictions, post fan chat, and use Ask the Match.
- **`admin`:** Seeded or updated idempotently at server startup when both `ADMIN_EMAIL` and `ADMIN_PASSWORD` are set. Has all `fan` capabilities plus access to `POST /api/matches/:id/simulate` (`"next"` and `"reset"`). Requests from a `fan` receive `403`.

---

## How Reconnect Replay Works

1. Clients record the highest ball `seq` they have processed.
2. After a drop or reconnect, the client connects to `/ws?matchId=demo&since=<lastSeq>`.
3. The server immediately subscribes the socket and enables a per-match replay buffer (`replayBuffers`) so any live balls generated during the database query are queued instead of sent out of order.
4. The server loads missed balls (`seq > since`, ascending, capped at `5000`) from PostgreSQL via `getBallsSince` and sends each as `{ type: "ball", seq, ball, state }` (including persisted `ai_commentary`).
5. Buffered live balls are sorted by `seq`, deduplicated against `highestSeq`, flushed, and `lastSentSeqByMatch` is updated before resuming direct live streaming and sending `chat:history`.
6. The same PostgreSQL cursor is available over REST via `GET /api/matches/:id/balls?since=<seq>`.

---

## How AI Stays Grounded

### AI Commentary (`server/services/commentaryService.ts`)
- Sends **only** the single delivery's fields (`over`, `bowler`, `batsman`, `runs`, `extras`, `extraRuns`, `wicketType`) — no scores, career stats, venue facts, or template text.
- Uses `temperature: 0.7`, `store: false`, plain text capped at 25 words, a **4-second timeout**, and a **max concurrency of 3**.
- Never blocks the live ball feed: the ball broadcasts immediately with template commentary, and when Gemini responds the text is saved to `balls.ai_commentary` and pushed via `{ type: "commentary", seq, text }`.
- Logs once at startup (`GEMINI_API_KEY=set|missing`, `GEMINI_MODEL`, `COMMENTARY_MODE`) and one line per attempt (`commentary ok seq=N` or `commentary failed seq=N reason=<short error>`).

### Ask the Match (`server/db/matchFactsRepo.ts`, `server/services/askService.ts`, `server/services/askGuardrail.ts`)
- Computes a `MatchFacts` JSON object strictly in PostgreSQL using parameterized SQL for the current match/innings: `score`, `wickets`, `overs`, `runRate`, `innings`, `target`, `topScorers` (runs & balls), `bestBowler` (wickets & runs conceded, excluding byes and run-outs), `fours`, `sixes`, `extras`, `last6Balls`, and `recentWickets`.
- Sends only `{ facts, question }` to Gemini with `temperature: 0` (omitted only if `GEMINI_MODEL` matches `gemini-helium` or `gemini-4-*`), `store: false`, a 6-second timeout (`503` on failure), and a strict system prompt requiring exact numbers, refusal of opinion/prediction/off-topic prompts, and `"I don't have that information in this match's data."` when facts are insufficient.
- Runs a standalone post-generation guardrail (`verifyAnswerNumbers`) that extracts every number from the generated answer and checks it against `facts` and `question`. Any unverified number replaces the entire answer with `"I can't verify that from the match data."`.

### Chat Moderation (`server/services/moderationService.ts`)
- Runs a synchronous local English/Hinglish blocklist first (with basic de-obfuscation), then Gemini structured-JSON classification (`temperature: 0`, `3s` timeout, falls back to local result on error or timeout).

---

## `COMMENTARY_MODE`

- **`"important"` (default):** Generates AI commentary only for "interesting" deliveries:
  - Wickets (`isWicket`)
  - Fours (`runs === 4`) and sixes (`runs === 6`)
  - Wides (`extras === 'wide'`) and no-balls (`extras === 'no-ball'`)
  - Last legal ball of each over (`isLegalDelivery && ballInOver === 6`)
  - Routine dots, singles, twos, threes, and mid-over byes keep the template line with no AI badge.
- **`"all"`:** Attempts AI commentary for every ball.

Additional quota safeguards:
- **60-second `429` cooldown:** After a quota error (including late SDK rejections caught after the 4s timeout), commentary skips making requests completely for 60 seconds to preserve daily quota for chat moderation and Ask the Match, then automatically retries.
- **Per-ball deduplication:** Tracks generated `(matchId, seq)` keys in memory (bounded at 2,000 entries) and skips any ball that already has `ai_commentary` persisted in PostgreSQL (including after server restarts).

---

## Testing

Run the Vitest suite:

```bash
npm test
```

Current test files in `tests/`:

- `tests/api.test.ts` — REST, auth, simulator, and WebSocket replay tests *(requires `TEST_DATABASE_URL` or `DATABASE_URL`)*
- `tests/predictions.test.ts` — Over prediction rules, locking, transactional scoring, and leaderboard tests *(requires DB)*
- `tests/chat.test.ts` — Fan chat, rate limit, two-stage moderation, and WS history tests *(requires DB)*
- `tests/seedAdmin.test.ts` — Idempotent admin seeding tests *(requires DB)*
- `tests/commentary.test.ts` — Mocked Gemini unit tests (prompt grounding, 4s timeout, max-3 concurrency, `isInterestingBall`, `COMMENTARY_MODE`, `seq` cache, `429` cooldown) plus optional PostgreSQL integration tests
- `tests/ask.test.ts` — Mocked Gemini unit/route tests (number guardrail, 5/min rate limit, `401`/`400`/`429`/`503`, grounded answers, missing data fallback) plus optional PostgreSQL SQL facts test

When `TEST_DATABASE_URL` (or `DATABASE_URL`) is configured, database-backed tests create and clean up an isolated PostgreSQL schema per test file via `tests/helpers/pgTestDb.ts`.

### Load Test (`tests/load-test.js`)

A standalone 50-client WebSocket load test. It connects N clients to `/ws?matchId=demo`, checks that every ball reaches every client with a fan-out spread under 1 second, then tests reconnect replay (`since=<seq>` returns missed balls in order, with no gaps or duplicates).

```bash
mkdir loadtest && cd loadtest
# copy tests/load-test.js here
npm install ws
node load-test.js https://krikbuzz-live-siddharth.ai.studio 50 60
```

Last recorded run against the live link: 50/50 clients connected, 19/19 balls delivered to all clients, fan-out spread median 36 ms and max 113 ms, replay ordered with no gaps and no duplicates.

---

## Known Limitations

- **Gemini Free Tier Quota:** With `GEMINI_MODEL="gemini-2.5-flash"`, requests route to a free-tier daily quota (500 requests/day observed on `gemini-3.5-flash-lite`). Even in `COMMENTARY_MODE="important"`, continuous 24/7 simulation at `DEMO_BALL_INTERVAL_MS=3000` can exhaust the free daily limit; raise `DEMO_BALL_INTERVAL_MS` or use a billing-enabled API key for sustained traffic.
- **Single-Server Architecture:** Active match state, WebSocket subscriptions, replay buffers, rate limiters, the `seq` commentary cache, and the `429` cooldown all live in a single Node.js process memory. Running multiple horizontal replicas would require shared pub/sub and distributed state.
- **Simulated Match Data:** Match scores, players, wickets, and deliveries are generated locally by `server/simulator/ballSimulator.ts`, not sourced from a real-world live cricket feed.

---

## Test logins

- Fan account (already created on the live site): email `final1@example.com`, password `Test@12345`. Or sign up with any email.
- Admin account: created automatically at server start from the `ADMIN_EMAIL` and `ADMIN_PASSWORD` environment variables. Credentials are not published in this repo; the admin-only endpoint is `POST /api/matches/:id/simulate` (a fan gets `403`).

---

## Feature status

| Feature | Status | Notes |
| --- | --- | --- |
| Auth and roles (fan, admin) | Done | JWT, bcrypt |
| Live feed with sequence numbers | Done | stored in PostgreSQL |
| WebSocket fan-out and reconnect replay (`since=<seq>`) | Done | 50-client load test passed |
| Predictions and leaderboard | Done | 10 points exact bucket, 3 adjacent |
| Fan chat, rate limit, AI moderation | Done | 5 messages per 10 s, 422 on abuse |
| AI commentary | Done (quota-safe) | `COMMENTARY_MODE=important` calls Gemini for wickets, fours, sixes, wides, no-balls and last ball of each over; `"all"` does every ball |
| Ask the match | Done | SQL facts plus number guardrail |
| Innings summary | Not built | planned |
| Redis pub/sub multi-instance | Not built | planned, described in `ARCHITECTURE.md` |
| Bonus features (push, PWA, voice) | Not built | |

---

## AI usage log

- Google AI Studio (Gemini) generated most of the code from step-by-step prompts that I wrote and tested; I ran tests and fixed bugs after each step (for example the WebSocket reconnect bug and the chat moderation bug).
- Claude was used as a planning and guidance assistant.
- At runtime the app uses Gemini (`gemini-2.5-flash`) for commentary, moderation and Ask the match.

---

## Author

**Siddharth** · Siddharth Productions

Built Krikbuzz Live as a full-stack real-time project: simulator, WebSocket hub with replay, Postgres, auth and roles, predictions, moderated chat and grounded AI.

- Website: https://siddharthproduction.vercel.app/
- GitHub: https://github.com/siddharth2580
- Instagram: https://www.instagram.com/thesiddharth.in/
- X: https://x.com/siddharth_in
- Threads: https://www.threads.com/@thesiddharth.in
- Reddit: https://www.reddit.com/user/siddharthsharma01/

<p align="center">© 2026 Siddharth Productions. All rights reserved.</p>

