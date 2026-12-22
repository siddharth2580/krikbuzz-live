import { RefreshCw, WifiOff } from 'lucide-react';
import type { ConnectionState } from '../hooks/useMatchSocket.ts';

interface ConnectionStatusProps {
  state: ConnectionState;
  reconnectAttempt: number;
  onReconnect?: () => void;
}

/**
 * Displays accurate live WebSocket connection status:
 * - "Live" (green) only when the socket is open and data was recently received.
 * - "Offline/Reconnecting" (orange) when the browser reports no network.
 * - "Reconnecting" (orange) while connecting or retrying after a drop/timeout.
 */
export function ConnectionStatus({
  state,
  reconnectAttempt,
  onReconnect,
}: ConnectionStatusProps) {
  if (state === 'live') {
    return (
      <div
        role="status"
        aria-live="polite"
        className="inline-flex items-center gap-2 text-xs font-semibold text-status-live whitespace-nowrap shrink-0"
      >
        <span
          className="h-2 w-2 rounded-full bg-status-live-dot animate-pulse"
          aria-hidden="true"
        />
        <span>Live</span>
      </div>
    );
  }

  const label =
    state === 'offline'
      ? 'Offline/Reconnecting'
      : reconnectAttempt > 1
        ? `Reconnecting (${reconnectAttempt})`
        : 'Reconnecting';

  return (
    <div
      role="status"
      aria-live="polite"
      className="inline-flex flex-wrap items-center justify-end gap-x-2 gap-y-1 text-xs font-semibold text-status-reconnect max-w-full min-w-0"
    >
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        {state === 'offline' ? (
          <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
        )}
        <span>{label}</span>
      </span>
      {onReconnect ? (
        <button
          type="button"
          onClick={onReconnect}
          className="min-h-[44px] sm:min-h-0 px-1 -mx-1 inline-flex items-center underline underline-offset-2 text-status-reconnect-strong hover:text-ink transition-colors duration-150 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-status-reconnect rounded cursor-pointer whitespace-nowrap"
        >
          Retry
        </button>
      ) : null}
    </div>
  );
}
