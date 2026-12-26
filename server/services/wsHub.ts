import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { config } from '../config.ts';
import { getBallsSince } from '../db/ballsRepo.ts';
import { getRecentChatMessages } from '../db/chatRepo.ts';
import { matchStore, type MatchEventListener } from './matchStore.ts';
import type { BallEvent, MatchState, WsClientMessage, WsServerMessage } from '../types.ts';

interface PendingLiveBall {
  seq: number;
  ball: BallEvent;
  state: MatchState;
}

interface TrackedSocket extends WebSocket {
  isAlive: boolean;
  subscriptions: Set<string>;
  /**
   * Tracks matches currently replaying missed balls from PostgreSQL.
   * Any live ball arriving during replay is buffered per matchId so clients
   * receive missed DB balls first, then live balls, with zero gaps and zero duplicates.
   */
  replayingMatches: Set<string>;
  replayBuffers: Map<string, PendingLiveBall[]>;
  /** Highest sequence sent to this socket per matchId to dedupe overlap cleanly. */
  lastSentSeqByMatch: Map<string, number>;
}

const MATCH_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * Parses an optional non-negative integer `since` query parameter.
 * Returns `null` when omitted, or `undefined` when invalid.
 */
function parseSinceParam(raw: string | null): number | null | undefined {
  if (raw === null || raw === '') return null;
  if (!/^\d+$/.test(raw)) return undefined;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return undefined;
  return parsed;
}

/**
 * Manages real-time WebSocket connections using the `ws` library on `/ws`.
 *
 * Connection modes:
 * - `/ws?matchId=demo` (no `since`): sends `match:snapshot` with current state + last 12 balls.
 * - `/ws?matchId=demo&since=<seq>`: replays every missed ball (`seq > since`) from PostgreSQL
 *   in ascending order as `{ type: "ball", seq, ball, state }`, buffering any live balls
 *   generated during replay and flushing them afterwards with no gaps and no duplicates.
 */
class WsHub {
  private wss: WebSocketServer | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private unsubscribeStore: (() => void) | null = null;

  public attach(server: HttpServer): void {
    if (this.wss) return;

    this.wss = new WebSocketServer({ server, path: config.wsPath });

    this.wss.on('connection', (rawSocket, request) => {
      const socket = rawSocket as TrackedSocket;
      socket.isAlive = true;
      socket.subscriptions = new Set<string>();
      socket.replayingMatches = new Set<string>();
      socket.replayBuffers = new Map<string, PendingLiveBall[]>();
      socket.lastSentSeqByMatch = new Map<string, number>();

      socket.on('pong', () => {
        socket.isAlive = true;
      });

      // Auto-subscribe via /ws?matchId=demo (with optional &since=<seq> for replay).
      try {
        const parsedUrl = new URL(request.url ?? '/', 'http://localhost');
        const initialMatchId = parsedUrl.searchParams.get('matchId');
        const sinceParam = parseSinceParam(parsedUrl.searchParams.get('since'));

        if (sinceParam === undefined) {
          this.send(socket, {
            type: 'error',
            message: 'Query parameter "since" must be a non-negative integer.',
          });
        } else if (initialMatchId && MATCH_ID_PATTERN.test(initialMatchId)) {
          void this.subscribeSocket(socket, initialMatchId, sinceParam);
        }
      } catch {
        // Ignore malformed URLs safely and leave client unsubscribed.
      }

      socket.on('message', (data) => {
        this.handleClientMessage(socket, data.toString());
      });

      const cleanup = () => {
        socket.subscriptions.clear();
        socket.replayingMatches.clear();
        socket.replayBuffers.clear();
        socket.lastSentSeqByMatch.clear();
      };

      socket.on('close', cleanup);
      socket.on('error', cleanup);
    });

    // Forward all live match store events to subscribed WebSocket clients.
    this.unsubscribeStore = matchStore.subscribe((event) => {
      this.broadcastMatchEvent(event);
    });

    // Periodically ping clients so dropped connections do not leak memory.
    this.heartbeatTimer = setInterval(() => {
      if (!this.wss) return;
      for (const client of this.wss.clients) {
        const tracked = client as TrackedSocket;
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

  public close(): void {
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
        client.close(1001, 'Server shutting down');
      }
      this.wss.close();
      this.wss = null;
    }
  }

  public getClientCount(): number {
    return this.wss ? this.wss.clients.size : 0;
  }

  private handleClientMessage(socket: TrackedSocket, raw: string): void {
    let message: WsClientMessage;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || !('type' in parsed)) {
        this.send(socket, { type: 'error', message: 'Invalid message format.' });
        return;
      }
      message = parsed as WsClientMessage;
    } catch {
      this.send(socket, { type: 'error', message: 'Message must be valid JSON.' });
      return;
    }

    if (message.type === 'ping') {
      this.send(socket, { type: 'pong', timestamp: new Date().toISOString() });
      return;
    }

    if (message.type === 'subscribe') {
      if (!message.matchId || !MATCH_ID_PATTERN.test(message.matchId)) {
        this.send(socket, { type: 'error', message: 'Provide a valid matchId to subscribe.' });
        return;
      }
      void this.subscribeSocket(socket, message.matchId, null);
      return;
    }

    if (message.type === 'unsubscribe' && message.matchId) {
      socket.subscriptions.delete(message.matchId);
      socket.replayingMatches.delete(message.matchId);
      socket.replayBuffers.delete(message.matchId);
    }
  }

  private async subscribeSocket(
    socket: TrackedSocket,
    matchId: string,
    sinceSeq: number | null,
  ): Promise<void> {
    const snapshot = matchStore.getMatchState(matchId);
    if (!snapshot) {
      this.send(socket, { type: 'error', message: `Match "${matchId}" not found.` });
      return;
    }

    // Standard connect (no `since`): send current state + last 12 balls immediately.
    if (sinceSeq === null) {
      socket.subscriptions.add(matchId);
      const maxSnapshotSeq = snapshot.last12Balls.reduce(
        (max, b) => Math.max(max, b.seq ?? b.sequence),
        0,
      );
      if (maxSnapshotSeq > 0) {
        socket.lastSentSeqByMatch.set(matchId, maxSnapshotSeq);
      }
      this.send(socket, { type: 'match:snapshot', matchId, data: snapshot });
      await this.sendInitialChatHistory(socket, matchId);
      return;
    }

    // Replay mode (`since` provided):
    // 1. Subscribe immediately and buffer live balls during replay so none are lost.
    socket.subscriptions.add(matchId);
    socket.replayingMatches.add(matchId);
    socket.replayBuffers.set(matchId, []);
    socket.lastSentSeqByMatch.set(matchId, sinceSeq);

    try {
      // 2. Fetch every missed ball (seq > sinceSeq) from PostgreSQL in ascending order.
      const missedBalls = await getBallsSince(matchId, sinceSeq, config.maxBallsSinceLimit);
      let highestSeq = sinceSeq;

      for (const ball of missedBalls) {
        const seq = ball.seq ?? ball.sequence;
        if (seq <= highestSeq) continue;
        highestSeq = seq;
        this.send(socket, {
          type: 'ball',
          seq,
          ball,
          state: snapshot,
        });
      }

      // 3. Flush any live balls buffered while PostgreSQL replay ran, deduped by `seq`.
      const buffered = socket.replayBuffers.get(matchId) ?? [];
      buffered.sort((a, b) => a.seq - b.seq);
      for (const item of buffered) {
        if (item.seq <= highestSeq) continue;
        highestSeq = item.seq;
        this.send(socket, {
          type: 'ball',
          seq: item.seq,
          ball: item.ball,
          state: item.state,
        });
      }

      socket.lastSentSeqByMatch.set(matchId, highestSeq);
      await this.sendInitialChatHistory(socket, matchId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[ws] Replay failed for match "${matchId}" since ${sinceSeq}:`, message);
      this.send(socket, { type: 'error', message: 'Failed to replay missed balls.' });
    } finally {
      socket.replayingMatches.delete(matchId);
      socket.replayBuffers.delete(matchId);
    }
  }

  /**
   * Sends the last 20 chat messages once when a socket connects/subscribes to a match.
   * Wrapped in try/catch so a chat query issue never interferes with live ball streaming.
   */
  private async sendInitialChatHistory(socket: TrackedSocket, matchId: string): Promise<void> {
    try {
      const messages = await getRecentChatMessages(matchId, 20);
      this.send(socket, { type: 'chat:history', messages });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[ws] Failed to load initial chat history for "${matchId}":`, message);
    }
  }

  private broadcastMatchEvent(event: MatchEventListener): void {
    if (!this.wss) return;

    if (event.type === 'ball:new') {
      const seq = event.ball.seq ?? event.ball.sequence;
      const ballMessage: WsServerMessage = {
        type: 'ball',
        seq,
        ball: event.ball,
        state: event.state,
      };
      const serialized = JSON.stringify(ballMessage);

      for (const client of this.wss.clients) {
        const tracked = client as TrackedSocket;
        if (
          tracked.readyState !== WebSocket.OPEN ||
          !tracked.subscriptions.has(event.matchId)
        ) {
          continue;
        }

        // If this socket is currently replaying from SQLite, buffer the live ball
        // instead of sending it out of order.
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
        tracked.send(serialized);
      }
      return;
    }

    let payload: WsServerMessage;
    if (event.type === 'innings:change') {
      payload = {
        type: 'innings:change',
        matchId: event.matchId,
        data: { message: event.message, state: event.state },
      };
    } else if (event.type === 'match:reset') {
      payload = {
        type: 'match:reset',
        matchId: event.matchId,
        data: { previousResult: event.previousResult, state: event.state },
      };
    } else if (event.type === 'leaderboard:update') {
      payload = {
        type: 'leaderboard',
        leaderboard: event.leaderboard,
      };
    } else if (event.type === 'chat:message') {
      payload = {
        type: 'chat',
        message: event.message,
      };
    } else if (event.type === 'commentary') {
      payload = {
        type: 'commentary',
        seq: event.seq,
        text: event.text,
      };
    } else {
      payload = {
        type: 'prediction_result',
        userId: event.result.userId,
        over: event.result.over,
        points: event.result.points,
        status: event.result.status,
      };
    }

    const serialized = JSON.stringify(payload);
    for (const client of this.wss.clients) {
      const tracked = client as TrackedSocket;
      if (
        tracked.readyState === WebSocket.OPEN &&
        tracked.subscriptions.has(event.matchId)
      ) {
        tracked.send(serialized);
      }
    }
  }

  private send(socket: WebSocket, message: WsServerMessage): void {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }
}

export const wsHub = new WsHub();
