import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BallEvent,
  ChatMessage,
  LeaderboardEntry,
  MatchState,
  ScoredPredictionEvent,
  WsServerMessage,
} from '../types.ts';

/**
 * - "live": WebSocket is open AND data (ball, state, or pong) was received within the last 10s
 * - "reconnecting": connecting, timed out, or dropped — actively retrying with backoff
 * - "offline": browser reports no network connection (displayed as "Offline/Reconnecting")
 */
export type ConnectionState = 'live' | 'reconnecting' | 'offline';

export interface UseMatchSocketResult {
  matchState: MatchState | null;
  /** Recent deliveries ordered newest-first for the live ball-by-ball feed. */
  balls: BallEvent[];
  /** ID of the most recently arrived live ball so BallFeed can animate it in. */
  latestBallId: string | null;
  /** Temporary notice shown when an innings changes or a new match auto-starts. */
  notice: string | null;
  /** Latest live leaderboard pushed over WebSocket (null until first push). */
  liveLeaderboard: LeaderboardEntry[] | null;
  /** Increments every time a live leaderboard message arrives (triggers scope="all" refresh). */
  leaderboardVersion: number;
  /** Most recent scored prediction event pushed over WebSocket. */
  lastPredictionResult: ScoredPredictionEvent | null;
  /** Live fan chat messages ordered oldest-first (seeded on connect, appended live). */
  chatMessages: ChatMessage[];
  /** True once initial chat history has arrived over WebSocket. */
  hasChatHistory: boolean;
  connectionState: ConnectionState;
  reconnectAttempt: number;
  errorMessage: string | null;
  /** Allows the user to trigger an immediate manual reconnect. */
  reconnectNow: () => void;
}

const MAX_FEED_BALLS = 50;
const MAX_CHAT_MESSAGES = 100;

// Backoff delays for reconnect attempts: 1s -> 2s -> 4s -> 8s -> 10s (cap).
const BASE_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 10_000;

// Client-side heartbeat:
// - If no message (ball, state, or pong) arrives for 10 seconds, treat socket as dead.
// - Send a lightweight `{ type: "ping" }` every 5 seconds so quiet periods stay healthy.
const HEARTBEAT_TIMEOUT_MS = 10_000;
const CLIENT_PING_INTERVAL_MS = 5_000;

function getBallSeq(ball: BallEvent): number {
  return typeof ball.seq === 'number' ? ball.seq : ball.sequence;
}

/**
 * Inserts a newly arrived or replayed ball while preventing duplicates by `seq`,
 * keeping the live feed strictly ordered newest-first.
 */
function insertUniqueBall(existing: BallEvent[], incoming: BallEvent): BallEvent[] {
  const incomingSeq = getBallSeq(incoming);
  if (existing.some((ball) => getBallSeq(ball) === incomingSeq || ball.id === incoming.id)) {
    return existing;
  }
  const merged = [incoming, ...existing];
  merged.sort((a, b) => getBallSeq(b) - getBallSeq(a));
  return merged.slice(0, MAX_FEED_BALLS);
}

/**
 * Converts a chronological `last12Balls` array (oldest -> newest) into a
 * duplicate-free newest-first array for replacing local state on initial snapshot.
 */
function normalizeSnapshotBalls(snapshotBalls: BallEvent[]): BallEvent[] {
  const seen = new Set<number>();
  const ordered: BallEvent[] = [];

  for (let i = snapshotBalls.length - 1; i >= 0; i -= 1) {
    const ball = snapshotBalls[i];
    const seq = getBallSeq(ball);
    if (!seen.has(seq)) {
      seen.add(seq);
      ordered.push(ball);
    }
  }

  ordered.sort((a, b) => getBallSeq(b) - getBallSeq(a));
  return ordered.slice(0, MAX_FEED_BALLS);
}

/**
 * Custom React hook that owns the live WebSocket lifecycle:
 * 1. Client-side 10s liveness watchdog (never waits solely on TCP onclose).
 * 2. Browser `offline` and `online` listeners for instant WiFi-drop detection & recovery.
 * 3. Exponential backoff reconnect (1s, 2s, 4s, max 10s) with strict timer/socket cleanup.
 * 4. Full state + last-12-balls replacement on every reconnect snapshot (no duplicate balls).
 */
export function useMatchSocket(matchId: string): UseMatchSocketResult {
  const [matchState, setMatchState] = useState<MatchState | null>(null);
  const [balls, setBalls] = useState<BallEvent[]>([]);
  const [latestBallId, setLatestBallId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [liveLeaderboard, setLiveLeaderboard] = useState<LeaderboardEntry[] | null>(null);
  const [leaderboardVersion, setLeaderboardVersion] = useState(0);
  const [lastPredictionResult, setLastPredictionResult] = useState<ScoredPredictionEvent | null>(null);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [hasChatHistory, setHasChatHistory] = useState(false);
  const [connectionState, setConnectionState] = useState<ConnectionState>(() =>
    typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'reconnecting',
  );
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Refs prevent stale closures inside timers and WebSocket event callbacks.
  const socketRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const heartbeatTimerRef = useRef<number | null>(null);
  const pingIntervalRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const attemptRef = useRef(0);
  const lastMessageAtRef = useRef<number>(0);
  // Tracks the highest integer `seq` received so reconnects request `?since=<lastSeq>`.
  const lastSeqRef = useRef<number | null>(null);
  // Dedupe set guarantees any ball whose `seq` was already displayed is ignored.
  const seenSeqsRef = useRef<Set<number>>(new Set());
  const unmountedRef = useRef(false);

  const showTransientNotice = useCallback((message: string, durationMs = 7000) => {
    setNotice(message);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      if (!unmountedRef.current) {
        setNotice(null);
      }
    }, durationMs);
  }, []);

  /**
   * Stops the 10s dead-connection watchdog and 5s client ping loop.
   */
  const clearHeartbeatTimers = useCallback(() => {
    if (heartbeatTimerRef.current !== null) {
      window.clearTimeout(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
    if (pingIntervalRef.current !== null) {
      window.clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = null;
    }
  }, []);

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  /**
   * Detaches all listeners before closing a socket so stale `onclose` events
   * cannot accidentally trigger a duplicate reconnect timer.
   */
  const teardownSocket = useCallback(() => {
    clearHeartbeatTimers();
    const existing = socketRef.current;
    if (existing) {
      socketRef.current = null;
      existing.onopen = null;
      existing.onmessage = null;
      existing.onerror = null;
      existing.onclose = null;
      try {
        existing.close();
      } catch {
        // Closing an already-dead socket can throw in some browsers; safe to ignore.
      }
    }
  }, [clearHeartbeatTimers]);

  const connectRef = useRef<() => void>(() => {});

  /**
   * Schedules the next reconnect attempt using exponential backoff (1s, 2s, 4s, max 10s).
   */
  const scheduleReconnect = useCallback(() => {
    if (unmountedRef.current) return;
    clearReconnectTimer();

    const nextAttempt = attemptRef.current + 1;
    attemptRef.current = nextAttempt;
    const delayMs = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** (nextAttempt - 1));

    const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    setConnectionState(isOffline ? 'offline' : 'reconnecting');
    setReconnectAttempt(nextAttempt);

    reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      if (!unmountedRef.current) {
        connectRef.current();
      }
    }, delayMs);
  }, [clearReconnectTimer]);

  /**
   * Forces a dead or timed-out socket closed and kicks off exponential backoff.
   */
  const handleDeadConnection = useCallback(
    (reason: string) => {
      if (unmountedRef.current) return;
      teardownSocket();
      setErrorMessage(reason);
      scheduleReconnect();
    },
    [scheduleReconnect, teardownSocket],
  );

  /**
   * Resets the 10-second client-side watchdog whenever any message is received
   * (ball:new, match:snapshot, innings:change, match:reset, or pong).
   */
  const resetHeartbeatWatchdog = useCallback(() => {
    if (heartbeatTimerRef.current !== null) {
      window.clearTimeout(heartbeatTimerRef.current);
    }
    heartbeatTimerRef.current = window.setTimeout(() => {
      heartbeatTimerRef.current = null;
      // Treat the connection as dead if nothing arrived for 10 full seconds.
      handleDeadConnection('No live data received for 10s. Reconnecting...');
    }, HEARTBEAT_TIMEOUT_MS);
  }, [handleDeadConnection]);

  const connect = useCallback(() => {
    if (unmountedRef.current) return;

    // Always clear previous timers and close any previous socket first to prevent duplicates.
    clearReconnectTimer();
    teardownSocket();

    // Reflect browser offline state accurately while still letting retry logic recover if needed.
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setConnectionState('offline');
      setErrorMessage('You appear to be offline. Waiting for connection...');
      return;
    }

    // Stay in "reconnecting" until real data is received over the open socket.
    setConnectionState('reconnecting');

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const sinceQuery = lastSeqRef.current !== null ? `&since=${lastSeqRef.current}` : '';
    const wsUrl = `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}${sinceQuery}`;

    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl);
    } catch {
      setErrorMessage('Could not establish WebSocket connection.');
      scheduleReconnect();
      return;
    }

    socketRef.current = ws;

    // Start the 10s watchdog immediately so even a hanging handshake times out cleanly.
    resetHeartbeatWatchdog();

    ws.onopen = () => {
      if (unmountedRef.current || socketRef.current !== ws) return;

      // Reset watchdog and send lightweight pings every 5s so idle connections stay verified.
      resetHeartbeatWatchdog();
      pingIntervalRef.current = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(JSON.stringify({ type: 'ping' }));
          } catch {
            handleDeadConnection('Connection lost. Reconnecting...');
          }
        }
      }, CLIENT_PING_INTERVAL_MS);
    };

    ws.onmessage = (event) => {
      if (unmountedRef.current || socketRef.current !== ws) return;

      let message: WsServerMessage;
      try {
        message = JSON.parse(String(event.data)) as WsServerMessage;
      } catch {
        return;
      }

      // Any valid server message (ball, state snapshot, or pong) proves the socket is alive.
      lastMessageAtRef.current = Date.now();
      resetHeartbeatWatchdog();

      // Mark "Live" strictly when socket is OPEN and fresh data was just received,
      // and reset exponential backoff after a successful connection.
      if (ws.readyState === WebSocket.OPEN) {
        attemptRef.current = 0;
        setReconnectAttempt(0);
        setErrorMessage(null);
        setConnectionState('live');
      }

      if (message.type === 'pong') {
        return;
      }

      if (message.type === 'match:snapshot') {
        // Initial connect (no `since`): seed state, last 12 balls, and `lastSeqRef`.
        const snapshot = message.data;
        const normalized = normalizeSnapshotBalls(snapshot.last12Balls);
        seenSeqsRef.current.clear();
        let maxSeq = lastSeqRef.current ?? -1;
        for (const ball of normalized) {
          const seq = getBallSeq(ball);
          seenSeqsRef.current.add(seq);
          if (seq > maxSeq) maxSeq = seq;
        }
        if (maxSeq >= 0) {
          lastSeqRef.current = maxSeq;
        }
        setMatchState(snapshot);
        setBalls(normalized);
        setLatestBallId(null);
        return;
      }

      if (message.type === 'ball') {
        const incomingSeq = typeof message.seq === 'number' ? message.seq : getBallSeq(message.ball);
        // Ignore any ball whose sequence has already been displayed.
        if (seenSeqsRef.current.has(incomingSeq)) {
          return;
        }
        seenSeqsRef.current.add(incomingSeq);
        if (lastSeqRef.current === null || incomingSeq > lastSeqRef.current) {
          lastSeqRef.current = incomingSeq;
        }
        setMatchState(message.state);
        setLatestBallId(message.ball.id);
        setBalls((prev) => insertUniqueBall(prev, message.ball));
        return;
      }

      if (message.type === 'ball:new') {
        const { ball, state } = message.data;
        const incomingSeq = getBallSeq(ball);
        if (seenSeqsRef.current.has(incomingSeq)) {
          return;
        }
        seenSeqsRef.current.add(incomingSeq);
        if (lastSeqRef.current === null || incomingSeq > lastSeqRef.current) {
          lastSeqRef.current = incomingSeq;
        }
        setMatchState(state);
        setLatestBallId(ball.id);
        setBalls((prev) => insertUniqueBall(prev, ball));
        return;
      }

      if (message.type === 'innings:change') {
        setMatchState(message.data.state);
        showTransientNotice(message.data.message);
        return;
      }

      if (message.type === 'match:reset') {
        // Keep `lastSeqRef` monotonic across resets because the backend keeps `seq` increasing.
        const nextState = message.data.state;
        setMatchState(nextState);
        setBalls([]);
        setLatestBallId(null);
        setLiveLeaderboard([]);
        setLeaderboardVersion((v) => v + 1);
        showTransientNotice(
          `Match complete: ${message.data.previousResult}. Starting Match #${nextState.matchNumber}.`,
        );
        return;
      }

      if (message.type === 'leaderboard') {
        setLiveLeaderboard(message.leaderboard);
        setLeaderboardVersion((v) => v + 1);
        return;
      }

      if (message.type === 'prediction_result') {
        setLastPredictionResult({
          userId: message.userId,
          over: message.over,
          points: message.points,
          status: message.status,
          receivedAt: Date.now(),
        });
        return;
      }

      if (message.type === 'chat:history') {
        setHasChatHistory(true);
        setChatMessages((prev) => {
          // Merge initial history with any messages already shown without duplicates.
          const seen = new Set<string>();
          const merged: ChatMessage[] = [];
          for (const msg of [...message.messages, ...prev]) {
            if (!seen.has(msg.id)) {
              seen.add(msg.id);
              merged.push(msg);
            }
          }
          merged.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
          return merged.slice(-MAX_CHAT_MESSAGES);
        });
        return;
      }

      if (message.type === 'chat') {
        setChatMessages((prev) => {
          if (prev.some((m) => m.id === message.message.id)) {
            return prev;
          }
          return [...prev, message.message].slice(-MAX_CHAT_MESSAGES);
        });
        return;
      }

      if (message.type === 'commentary') {
        const targetSeq = message.seq;
        const text = message.text;
        // Replace the matching ball's commentary in place by seq (never duplicate rows).
        setBalls((prev) => {
          const idx = prev.findIndex((b) => getBallSeq(b) === targetSeq);
          if (idx === -1 || prev[idx].ai_commentary === text) {
            return prev;
          }
          const next = [...prev];
          next[idx] = { ...next[idx], ai_commentary: text };
          return next;
        });
        return;
      }

      if (message.type === 'error') {
        setErrorMessage(message.message);
      }
    };

    ws.onerror = () => {
      if (unmountedRef.current || socketRef.current !== ws) return;
      handleDeadConnection('Connection interrupted. Reconnecting...');
    };

    ws.onclose = () => {
      if (unmountedRef.current || socketRef.current !== ws) return;
      handleDeadConnection('Connection closed. Reconnecting...');
    };
  }, [
    clearReconnectTimer,
    handleDeadConnection,
    matchId,
    resetHeartbeatWatchdog,
    scheduleReconnect,
    showTransientNotice,
    teardownSocket,
  ]);

  connectRef.current = connect;

  const reconnectNow = useCallback(() => {
    attemptRef.current = 0;
    setReconnectAttempt(0);
    setErrorMessage(null);
    connectRef.current();
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    connect();

    // Immediately switch to "Offline/Reconnecting" when the browser loses network.
    const handleOffline = () => {
      if (unmountedRef.current) return;
      clearReconnectTimer();
      teardownSocket();
      setConnectionState('offline');
      setErrorMessage('Network disconnected. Waiting to reconnect...');
    };

    // Reconnect immediately (with reset backoff) when the browser comes back online.
    const handleOnline = () => {
      if (unmountedRef.current) return;
      reconnectNow();
    };

    // Double-check freshness if the user switches back to this tab after sleeping.
    const handleVisibilityChange = () => {
      if (unmountedRef.current || document.visibilityState !== 'visible') return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        handleOffline();
        return;
      }
      const ws = socketRef.current;
      const isStale = Date.now() - lastMessageAtRef.current > HEARTBEAT_TIMEOUT_MS;
      if (!ws || ws.readyState !== WebSocket.OPEN || isStale) {
        reconnectNow();
      }
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      unmountedRef.current = true;
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      clearReconnectTimer();
      teardownSocket();
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
    };
  }, [clearReconnectTimer, connect, reconnectNow, teardownSocket]);

  return {
    matchState,
    balls,
    latestBallId,
    notice,
    liveLeaderboard,
    leaderboardVersion,
    lastPredictionResult,
    chatMessages,
    hasChatHistory,
    connectionState,
    reconnectAttempt,
    errorMessage,
    reconnectNow,
  };
}
