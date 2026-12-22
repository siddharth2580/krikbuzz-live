import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { config } from '../config.ts';
import { matchStore, type MatchEventListener } from './matchStore.ts';
import type { WsClientMessage, WsServerMessage } from '../types.ts';

interface TrackedSocket extends WebSocket {
  isAlive: boolean;
  subscriptions: Set<string>;
}

const MATCH_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * Manages real-time WebSocket connections using the `ws` library.
 * Attached to the same HTTP server (port 3000) under `/ws`.
 * Clients subscribe to a matchId (via query param or JSON message) and receive:
 *  - `match:snapshot` immediately on subscribe
 *  - `ball:new`, `innings:change`, and `match:reset` as events occur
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

      socket.on('pong', () => {
        socket.isAlive = true;
      });

      // Allow convenient auto-subscription via /ws?matchId=demo
      try {
        const parsedUrl = new URL(request.url ?? '/', 'http://localhost');
        const initialMatchId = parsedUrl.searchParams.get('matchId');
        if (initialMatchId && MATCH_ID_PATTERN.test(initialMatchId)) {
          this.subscribeSocket(socket, initialMatchId);
        }
      } catch {
        // Ignore malformed URLs safely and leave client unsubscribed.
      }

      socket.on('message', (data) => {
        this.handleClientMessage(socket, data.toString());
      });

      socket.on('close', () => {
        socket.subscriptions.clear();
      });

      socket.on('error', () => {
        socket.subscriptions.clear();
      });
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
      this.subscribeSocket(socket, message.matchId);
      return;
    }

    if (message.type === 'unsubscribe' && message.matchId) {
      socket.subscriptions.delete(message.matchId);
    }
  }

  private subscribeSocket(socket: TrackedSocket, matchId: string): void {
    const snapshot = matchStore.getMatchState(matchId);
    if (!snapshot) {
      this.send(socket, { type: 'error', message: `Match "${matchId}" not found.` });
      return;
    }

    socket.subscriptions.add(matchId);
    this.send(socket, { type: 'match:snapshot', matchId, data: snapshot });
  }

  private broadcastMatchEvent(event: MatchEventListener): void {
    if (!this.wss) return;

    let payload: WsServerMessage;
    if (event.type === 'ball:new') {
      payload = {
        type: 'ball:new',
        matchId: event.matchId,
        data: { ball: event.ball, state: event.state },
      };
    } else if (event.type === 'innings:change') {
      payload = {
        type: 'innings:change',
        matchId: event.matchId,
        data: { message: event.message, state: event.state },
      };
    } else {
      payload = {
        type: 'match:reset',
        matchId: event.matchId,
        data: { previousResult: event.previousResult, state: event.state },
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
