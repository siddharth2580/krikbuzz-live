import { useCallback, useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { MessageSquare, Send, ShieldAlert } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import type { ChatHistoryResponse, ChatMessage } from '../types.ts';

interface FanChatCardProps {
  matchId: string;
  wsMessages: ChatMessage[];
  hasWsHistory: boolean;
  onNavigateLogin: (event: MouseEvent<HTMLAnchorElement>) => void;
}

const MAX_MESSAGE_CHARS = 200;

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

/**
 * Realtime Fan Chat card rendered on the Live Match page (`#chat`).
 *
 * Features:
 * - Pure black theme matching Krikbuzz Live.
 * - Auto-scrolls to newest messages ONLY if the user is already near the bottom.
 * - Live 200-char counter, Enter to send, 44px minimum button target, `aria-live="polite"`.
 * - Handles all required states: not logged in, loading, empty, sending, error,
 *   rate-limited countdown ("Slow down, try again in Ns"), and moderation block.
 */
export function FanChatCard({
  matchId,
  wsMessages,
  hasWsHistory,
  onNavigateLogin,
}: FanChatCardProps) {
  const { token, user } = useAuth();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [text, setText] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [blockedReason, setBlockedReason] = useState<string | null>(null);
  const [retryAfterSeconds, setRetryAfterSeconds] = useState(0);

  const listRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const didInitialScrollRef = useRef(false);

  // Merge incoming messages without duplicating IDs, keeping oldest-first order.
  const mergeMessages = useCallback((incoming: ChatMessage[]) => {
    setMessages((prev) => {
      const byId = new Map<string, ChatMessage>();
      for (const msg of prev) {
        byId.set(msg.id, msg);
      }
      for (const msg of incoming) {
        byId.set(msg.id, msg);
      }
      const merged = Array.from(byId.values());
      merged.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      return merged.slice(-100);
    });
  }, []);

  // Initial REST load ensures chat renders even before the WS socket finishes connecting.
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/matches/${encodeURIComponent(matchId)}/chat?limit=50`, {
      headers: { Accept: 'application/json' },
    })
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) {
          setErrorMessage('Could not load chat history.');
          return;
        }
        const json = (await res.json()) as ChatHistoryResponse;
        mergeMessages(json.messages ?? []);
      })
      .catch(() => {
        if (!cancelled) {
          setErrorMessage('Network error while loading chat.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [matchId, mergeMessages]);

  // Merge realtime messages received via WebSocket (`chat:history` and `chat`).
  useEffect(() => {
    if (hasWsHistory) {
      setIsLoading(false);
    }
    if (wsMessages.length > 0) {
      mergeMessages(wsMessages);
    }
  }, [hasWsHistory, mergeMessages, wsMessages]);

  // Live 1-second countdown timer for 429 rate-limit messages.
  useEffect(() => {
    if (retryAfterSeconds <= 0) return;
    const timer = window.setTimeout(() => {
      setRetryAfterSeconds((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [retryAfterSeconds]);

  // Track whether the user manually scrolled up so we don't yank their reading position.
  const handleScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    isNearBottomRef.current = distanceFromBottom < 64;
  };

  // Auto-scroll to newest message when already near the bottom (or on initial load).
  useEffect(() => {
    const el = listRef.current;
    if (!el || messages.length === 0) return;
    if (!didInitialScrollRef.current || isNearBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      didInitialScrollRef.current = true;
    }
  }, [messages]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!token || !user || isSending || retryAfterSeconds > 0) return;

    const trimmed = text.trim();
    if (trimmed.length === 0) {
      setErrorMessage('Please type a message before sending.');
      return;
    }
    if (trimmed.length > MAX_MESSAGE_CHARS) {
      setErrorMessage(`Message must be ${MAX_MESSAGE_CHARS} characters or fewer.`);
      return;
    }

    setIsSending(true);
    setErrorMessage(null);
    setBlockedReason(null);

    try {
      const res = await fetch(`/api/matches/${encodeURIComponent(matchId)}/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ text: trimmed }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        message?: ChatMessage;
        error?: string;
        reason?: string;
        retryAfterSeconds?: number;
      };

      if (res.status === 429) {
        const wait =
          typeof body.retryAfterSeconds === 'number' && body.retryAfterSeconds > 0
            ? Math.ceil(body.retryAfterSeconds)
            : 5;
        setRetryAfterSeconds(wait);
        return;
      }

      if (res.status === 422) {
        setBlockedReason(body.reason ?? 'Please keep chat respectful and on-topic.');
        return;
      }

      if (!res.ok) {
        setErrorMessage(body.error ?? 'Could not send message. Please try again.');
        return;
      }

      setText('');
      if (body.message) {
        isNearBottomRef.current = true;
        mergeMessages([body.message]);
      }
    } catch {
      setErrorMessage('Network error while sending message.');
    } finally {
      setIsSending(false);
    }
  };

  return (
    <section
      id="chat"
      aria-labelledby="fan-chat-heading"
      className="scroll-mt-20 bg-surface border border-line rounded-2xl p-4 sm:p-5 min-w-0 flex flex-col"
    >
      <div className="flex items-center justify-between gap-2 pb-3 border-b border-line">
        <div className="flex items-center gap-2 min-w-0">
          <MessageSquare className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
          <h2 id="fan-chat-heading" className="text-sm sm:text-base font-bold text-ink">
            Fan Chat
          </h2>
        </div>
        <span className="text-[11px] font-medium text-ink-muted whitespace-nowrap">
          Moderated live chat
        </span>
      </div>

      {/* Scrollable message feed */}
      <div
        ref={listRef}
        onScroll={handleScroll}
        role="log"
        aria-live="polite"
        aria-relevant="additions text"
        aria-label="Fan chat messages"
        className="mt-3 h-72 sm:h-80 overflow-y-auto scrollbar-dark pr-1 flex flex-col gap-2.5"
      >
        {isLoading && messages.length === 0 ? (
          <div className="space-y-2.5" aria-busy="true" aria-label="Loading chat messages">
            {[1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="h-12 rounded-xl bg-surface-subtle border border-line animate-pulse"
              />
            ))}
          </div>
        ) : messages.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center px-4 py-8 rounded-xl bg-surface-subtle border border-line">
            <MessageSquare className="w-6 h-6 text-ink-muted mb-2" aria-hidden="true" />
            <p className="text-sm font-medium text-ink-secondary">No messages yet, say hello</p>
            <p className="mt-1 text-xs text-ink-muted">
              Cheer your team and chat with other fans watching live.
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const isOwn = Boolean(user && msg.userId === user.id);
            return (
              <div
                key={msg.id}
                className={`flex flex-col ${isOwn ? 'items-end' : 'items-start'} min-w-0`}
              >
                <div
                  className={`max-w-[88%] sm:max-w-[80%] rounded-xl px-3 py-2 border min-w-0 ${
                    isOwn
                      ? 'bg-accent-soft/50 border-accent/40 text-ink'
                      : 'bg-surface-subtle border-line text-ink'
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-3 mb-0.5">
                    <span
                      className={`text-xs font-semibold truncate ${
                        isOwn ? 'text-accent-text' : 'text-ink-secondary'
                      }`}
                    >
                      {isOwn ? `${msg.name} (You)` : msg.name}
                    </span>
                    <span className="text-[10px] text-ink-muted whitespace-nowrap shrink-0">
                      {formatTime(msg.createdAt)}
                    </span>
                  </div>
                  <p className="text-sm leading-snug break-words whitespace-pre-wrap">{msg.text}</p>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Inline status banners for rate limit, moderation block, or general error */}
      {retryAfterSeconds > 0 ? (
        <div
          role="status"
          aria-live="polite"
          className="mt-3 px-3 py-2 rounded-lg bg-warn-bg border border-warn-border text-xs font-medium text-warn-text"
        >
          Slow down, try again in {retryAfterSeconds}s
        </div>
      ) : null}

      {blockedReason ? (
        <div
          role="alert"
          className="mt-3 px-3 py-2 rounded-lg bg-warn-bg border border-warn-border text-xs text-warn-text flex items-start gap-2"
        >
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-semibold">Your message was blocked by moderation</p>
            <p className="mt-0.5 text-warn-text/90 break-words">{blockedReason}</p>
          </div>
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          className="mt-3 px-3 py-2 rounded-lg bg-warn-bg border border-warn-border text-xs text-warn-text"
        >
          {errorMessage}
        </div>
      ) : null}

      {/* Composer or login CTA */}
      <div className="mt-3 pt-3 border-t border-line">
        {!user ? (
          <div className="p-3 rounded-xl bg-surface-subtle border border-line flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs sm:text-sm text-ink-secondary">
              Sign in to join the live match conversation.
            </p>
            <a
              href="/login"
              onClick={onNavigateLogin}
              className="min-h-[44px] px-4 rounded-lg inline-flex items-center justify-center text-sm font-semibold text-white bg-accent-strong hover:bg-accent-hover transition-colors duration-150 active:scale-[0.98] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              Log in to chat
            </a>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-1.5">
            <label htmlFor="fan-chat-input" className="sr-only">
              Chat message
            </label>
            <div className="flex items-stretch gap-2">
              <input
                id="fan-chat-input"
                type="text"
                value={text}
                maxLength={MAX_MESSAGE_CHARS}
                disabled={isSending}
                onChange={(e) => {
                  setText(e.target.value);
                  if (blockedReason) setBlockedReason(null);
                  if (errorMessage) setErrorMessage(null);
                }}
                placeholder="Say something about the match..."
                autoComplete="off"
                className="flex-1 min-w-0 min-h-[44px] px-3 rounded-xl bg-surface-subtle border border-line-strong text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-accent focus:ring-2 focus:ring-accent/30 disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={isSending || retryAfterSeconds > 0 || text.trim().length === 0}
                aria-label="Send chat message"
                className="min-h-[44px] min-w-[44px] px-4 rounded-xl inline-flex items-center justify-center gap-1.5 text-sm font-semibold text-white bg-accent-strong hover:bg-accent-hover transition-colors duration-150 active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <Send className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="hidden min-[400px]:inline">
                  {isSending ? 'Sending...' : 'Send'}
                </span>
              </button>
            </div>
            <div className="flex items-center justify-between text-[11px] text-ink-muted px-1">
              <span>Press Enter to send</span>
              <span
                aria-label={`${text.length} of ${MAX_MESSAGE_CHARS} characters`}
                className={`font-mono ${
                  text.length >= MAX_MESSAGE_CHARS ? 'text-warn-text' : 'text-ink-muted'
                }`}
              >
                {text.length}/{MAX_MESSAGE_CHARS}
              </span>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
