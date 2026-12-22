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
        className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-700 whitespace-nowrap shrink-0"
      >
        <span
          className="h-2 w-2 rounded-full bg-emerald-600 animate-pulse"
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
      className="inline-flex items-center gap-2 text-xs font-semibold text-orange-600 whitespace-nowrap shrink-0"
    >
      {state === 'offline' ? (
        <WifiOff className="w-3.5 h-3.5" aria-hidden="true" />
      ) : (
        <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
      )}
      <span>{label}</span>
      {onReconnect ? (
        <button
          type="button"
          onClick={onReconnect}
          className="underline underline-offset-2 text-orange-700 hover:text-orange-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 rounded cursor-pointer"
        >
          Retry
        </button>
      ) : null}
    </div>
  );
}
