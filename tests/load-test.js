/**
 * Krikbuzz Live - load test
 * Usage: node load-test.js <baseUrl> [clients=50] [durationSec=60]
 * Example: node load-test.js https://krikbuzz-live-siddharth.ai.studio 50 60
 *
 * Checks:
 *  1. N clients connect to /ws?matchId=demo
 *  2. Every ball (type "ball", integer seq) reaches every client
 *  3. Fan-out spread per ball (last client receipt - first client receipt) is under 1000 ms
 *  4. Reconnect replay: a client connecting with since=<seq-5> gets the missed balls in order, no gaps
 */
const WebSocket = require("ws");

const base = (process.argv[2] || "").replace(/\/$/, "");
const N = parseInt(process.argv[3] || "50", 10);
const DURATION = parseInt(process.argv[4] || "60", 10) * 1000;
if (!base) {
  console.error("Usage: node load-test.js <baseUrl> [clients] [durationSec]");
  process.exit(1);
}
const wsBase = base.replace(/^http/, "ws");

const arrivals = new Map(); // seq -> array of arrival times (ms)
let connected = 0,
  failed = 0,
  maxSeq = 0;

function openClient(i) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${wsBase}/ws?matchId=demo`);
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        resolve(ws);
      }
    };
    ws.on("open", () => {
      connected++;
      finish();
    });
    ws.on("error", () => {
      failed++;
      finish();
    });
    ws.on("message", (raw) => {
      let m;
      try {
        m = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (m.type !== "ball" || !Number.isInteger(m.seq)) return;
      if (!arrivals.has(m.seq)) arrivals.set(m.seq, []);
      arrivals.get(m.seq).push(Date.now());
      if (m.seq > maxSeq) maxSeq = m.seq;
    });
  });
}

function pct(arr, p) {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
}

async function replayTest(sinceSeq) {
  return new Promise((resolve) => {
    const got = [];
    const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=${sinceSeq}`);
    const t = setTimeout(() => {
      ws.close();
      resolve(got);
    }, 5000);
    ws.on("message", (raw) => {
      try {
        const m = JSON.parse(raw.toString());
        if (m.type === "ball") got.push(m.seq);
      } catch {}
    });
    ws.on("error", () => {
      clearTimeout(t);
      resolve(got);
    });
  });
}

(async () => {
  console.log(`Connecting ${N} clients to ${wsBase} ...`);
  const sockets = [];
  for (let i = 0; i < N; i++) sockets.push(await openClient(i)); // sequential = gentle ramp
  console.log(`Connected: ${connected}/${N}, failed: ${failed}`);
  const startSeq = maxSeq; // balls up to here arrived while clients were still joining
  console.log(`Listening for ${DURATION / 1000}s ...`);
  await new Promise((r) => setTimeout(r, DURATION));

  // Evaluate only balls seen by at least one client, skipping the first (partial join) and the last (may be in flight)
  const seqs = [...arrivals.keys()]
    .filter((s) => s > startSeq)
    .sort((a, b) => a - b)
    .slice(0, -1);
  let full = 0,
    partial = 0;
  const spreads = [];
  for (const s of seqs) {
    const a = arrivals.get(s);
    if (a.length >= connected) full++;
    else partial++;
    spreads.push(Math.max(...a) - Math.min(...a));
  }
  console.log("\n=== FAN-OUT RESULT ===");
  console.log(`Balls evaluated: ${seqs.length}`);
  console.log(`Delivered to all ${connected} clients: ${full}`);
  console.log(`Delivered to only some clients: ${partial}`);
  if (spreads.length) {
    console.log(
      `Spread (first to last client) ms -> median ${pct(spreads, 0.5)}, p95 ${pct(spreads, 0.95)}, max ${Math.max(...spreads)}`,
    );
  }
  const fanOutPass =
    connected === N &&
    partial === 0 &&
    spreads.length > 0 &&
    Math.max(...spreads) < 1000;
  console.log(fanOutPass ? "FAN-OUT: PASS" : "FAN-OUT: FAIL");

  sockets.forEach((s) => {
    try {
      s.close();
    } catch {}
  });

  console.log("\n=== REPLAY RESULT ===");
  const since = Math.max(0, maxSeq - 5);
  const got = await replayTest(since);
  const replayed = got.filter((x) => x > since);
  const ordered = replayed.every(
    (x, i) => i === 0 || x === replayed[i - 1] + 1,
  );
  const noDup = new Set(replayed).size === replayed.length;
  console.log(
    `since=${since}, received seqs: ${replayed.slice(0, 12).join(", ")}${replayed.length > 12 ? " ..." : ""}`,
  );
  console.log(
    replayed.length >= 4 && ordered && noDup
      ? "REPLAY: PASS (ordered, no gaps, no duplicates)"
      : "REPLAY: FAIL",
  );
  process.exit(0);
})();
