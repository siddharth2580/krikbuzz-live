import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, RefreshCw } from 'lucide-react';
import { JsonViewer } from './JsonViewer.tsx';

interface EndpointDef {
  id: string;
  label: string;
  path: string;
  description: string;
}

const ENDPOINTS: EndpointDef[] = [
  {
    id: 'health',
    label: 'GET /health',
    path: '/health',
    description: 'Server uptime, active matches, and simulator state.',
  },
  {
    id: 'matches',
    label: 'GET /matches',
    path: '/matches',
    description: 'Summary list of all live matches including demo.',
  },
  {
    id: 'demo',
    label: 'GET /matches/demo',
    path: '/matches/demo',
    description: 'Full live scorecard, batsmen, bowler, and last 12 balls.',
  },
  {
    id: 'balls',
    label: 'GET /matches/demo/balls?limit=10',
    path: '/matches/demo/balls?limit=10',
    description: 'Ten most recent simulated deliveries (newest first).',
  },
  {
    id: 'history',
    label: 'GET /matches/demo/history?limit=20',
    path: '/matches/demo/history?limit=20',
    description: 'Older balls from the database (newest first, paginated).',
  },
];

type HttpMethod = 'GET' | 'POST';

interface ActiveRequest {
  method: HttpMethod;
  path: string;
  body?: unknown;
}

interface ApiResponseState {
  method: HttpMethod;
  path: string;
  status: number;
  statusText: string;
  ok: boolean;
  durationMs: number;
  fetchedAt: string;
  body: unknown;
}

interface DemoScoreSnapshot {
  title: string;
  battingCode: string;
  score: number;
  wickets: number;
  overs: string;
  innings: number;
  runRate: number;
  target: number | null;
}

function extractDemoSnapshot(data: unknown): DemoScoreSnapshot | null {
  if (!data || typeof data !== 'object') return null;
  const record = data as Record<string, unknown>;
  const battingTeam = record.battingTeam as Record<string, unknown> | undefined;
  if (
    typeof record.score !== 'number' ||
    typeof record.wickets !== 'number' ||
    typeof record.overs !== 'string' ||
    !battingTeam ||
    typeof battingTeam.code !== 'string'
  ) {
    return null;
  }

  return {
    title: typeof record.title === 'string' ? record.title : 'Demo Match',
    battingCode: battingTeam.code,
    score: record.score,
    wickets: record.wickets,
    overs: record.overs,
    innings: typeof record.innings === 'number' ? record.innings : 1,
    runRate: typeof record.runRate === 'number' ? record.runRate : 0,
    target: typeof record.target === 'number' ? record.target : null,
  };
}

function formatClockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * Debugging page kept at "/api-tester" so all REST endpoints can still be
 * inspected manually alongside the main live match centre at "/".
 */
export function ApiTesterPage() {
  const [activeRequest, setActiveRequest] = useState<ActiveRequest | null>(null);
  const [response, setResponse] = useState<ApiResponseState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [autoRefreshDemo, setAutoRefreshDemo] = useState(false);
  const [copied, setCopied] = useState(false);
  const [demoSnapshot, setDemoSnapshot] = useState<DemoScoreSnapshot | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [userIdInput, setUserIdInput] = useState('');

  const requestCounter = useRef(0);
  const copyTimeoutRef = useRef<number | null>(null);

  const sendRequest = useCallback(
    async (method: HttpMethod, path: string, body?: unknown, quiet = false) => {
      const requestId = ++requestCounter.current;
      setActiveRequest({ method, path, body });
      if (!quiet) {
        setIsLoading(true);
      }
      setError(null);

      const started = performance.now();
      try {
        const headers: Record<string, string> = { Accept: 'application/json' };
        const init: RequestInit = { method, headers };
        if (method === 'POST' && body !== undefined) {
          headers['Content-Type'] = 'application/json';
          init.body = JSON.stringify(body);
        }

        const res = await fetch(path, init);
        const durationMs = Math.round(performance.now() - started);

        let parsedBody: unknown;
        const text = await res.text();
        try {
          parsedBody = JSON.parse(text);
        } catch {
          parsedBody = { raw: text };
        }

        if (requestId !== requestCounter.current) return;

        setResponse({
          method,
          path,
          status: res.status,
          statusText: res.statusText || (res.ok ? 'OK' : 'Error'),
          ok: res.ok,
          durationMs,
          fetchedAt: new Date().toISOString(),
          body: parsedBody,
        });

        if (method === 'GET' && path === '/matches/demo' && res.ok) {
          const snapshot = extractDemoSnapshot(parsedBody);
          if (snapshot) setDemoSnapshot(snapshot);
        }
      } catch (err) {
        if (requestId !== requestCounter.current) return;
        setError(err instanceof Error ? err.message : 'Request failed.');
      } finally {
        if (requestId === requestCounter.current) {
          setIsLoading(false);
        }
      }
    },
    [],
  );

  const fetchEndpoint = useCallback(
    (path: string, quiet = false) => sendRequest('GET', path, undefined, quiet),
    [sendRequest],
  );

  useEffect(() => {
    if (!autoRefreshDemo) return;

    void fetchEndpoint('/matches/demo', true);
    const intervalId = window.setInterval(() => {
      void fetchEndpoint('/matches/demo', true);
    }, 3000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [autoRefreshDemo, fetchEndpoint]);

  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current !== null) {
        window.clearTimeout(copyTimeoutRef.current);
      }
    };
  }, []);

  const handleEndpointClick = (path: string) => {
    if (autoRefreshDemo && path !== '/matches/demo') {
      setAutoRefreshDemo(false);
    }
    void fetchEndpoint(path, false);
  };

  const handleCreateUserSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (autoRefreshDemo) {
      setAutoRefreshDemo(false);
    }
    void sendRequest('POST', '/users', { displayName }, false);
  };

  const handleGetUserSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedId = userIdInput.trim();
    if (!trimmedId) return;
    if (autoRefreshDemo) {
      setAutoRefreshDemo(false);
    }
    void sendRequest('GET', `/users/${encodeURIComponent(trimmedId)}`, undefined, false);
  };

  const activePath = activeRequest?.path ?? null;
  const activeMethod = activeRequest?.method ?? 'GET';

  const handleCopyJson = async () => {
    if (!response) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(response.body, null, 2));
      setCopied(true);
      if (copyTimeoutRef.current !== null) {
        window.clearTimeout(copyTimeoutRef.current);
      }
      copyTimeoutRef.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  };

  return (
    <div className="w-full min-w-0 px-4 sm:px-6 lg:px-8 py-5 sm:py-6 lg:py-8">
      <div className="mb-5 sm:mb-7">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-ink text-balance">
          API Tester
        </h1>
        <p className="mt-1.5 text-sm sm:text-[15px] leading-relaxed text-ink-secondary break-words">
          Call each Krikbuzz Live backend endpoint directly and inspect the live JSON response.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[360px_1fr] gap-5 sm:gap-6 items-start">
        <section
          aria-label="Endpoints"
          className="min-w-0 w-full bg-surface border border-line rounded-2xl p-4 sm:p-5"
        >
          <div className="pb-3 border-b border-line">
            <h2 className="text-sm font-semibold text-ink">Endpoints</h2>
            <p className="mt-1 text-xs text-ink-muted">
              Select a route to send a live GET request.
            </p>
          </div>

          <div className="mt-4 flex flex-col gap-2">
            {ENDPOINTS.map((endpoint) => {
              const isSelected = activeMethod === 'GET' && activePath === endpoint.path;
              return (
                <button
                  key={endpoint.id}
                  type="button"
                  onClick={() => handleEndpointClick(endpoint.path)}
                  aria-pressed={isSelected}
                  className={`w-full text-left px-4 py-3 rounded-lg border transition-all duration-150 active:scale-[0.99] min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer ${
                    isSelected
                      ? 'bg-accent-soft/50 border-accent text-ink'
                      : 'bg-surface-subtle border-line text-ink hover:bg-surface-raised hover:border-line-strong'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-mono text-[13px] font-medium whitespace-nowrap truncate">
                      {endpoint.label}
                    </span>
                    {isSelected && isLoading ? (
                      <RefreshCw
                        className="w-3.5 h-3.5 text-status-live animate-spin shrink-0"
                        aria-hidden="true"
                      />
                    ) : null}
                  </div>
                  <p className="mt-1 text-xs text-ink-muted leading-snug">
                    {endpoint.description}
                  </p>
                </button>
              );
            })}
          </div>

          <div className="mt-6 pt-5 border-t border-line space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-ink">Users</h3>
              <p className="mt-0.5 text-xs text-ink-muted">
                Test user creation and lookup endpoints.
              </p>
            </div>

            <form onSubmit={handleCreateUserSubmit} className="space-y-2">
              <label
                htmlFor="api-tester-display-name"
                className="block font-mono text-xs font-medium text-ink-secondary"
              >
                POST /users
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  id="api-tester-display-name"
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="displayName"
                  autoComplete="off"
                  className="min-w-0 flex-1 min-h-[44px] sm:min-h-[38px] px-3 py-2 text-sm bg-surface-subtle border border-line rounded-lg text-ink placeholder:text-ink-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:border-accent"
                />
                <button
                  type="submit"
                  disabled={isLoading || !displayName.trim()}
                  className="min-h-[44px] sm:min-h-[38px] px-3.5 py-2 text-xs font-medium text-white bg-accent-strong hover:bg-accent-hover disabled:opacity-45 disabled:cursor-not-allowed rounded-lg transition-all duration-150 active:scale-[0.98] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer"
                >
                  Create user
                </button>
              </div>
            </form>

            <form onSubmit={handleGetUserSubmit} className="space-y-2">
              <label
                htmlFor="api-tester-user-id"
                className="block font-mono text-xs font-medium text-ink-secondary"
              >
                GET /users/:id
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  id="api-tester-user-id"
                  type="text"
                  value={userIdInput}
                  onChange={(e) => setUserIdInput(e.target.value)}
                  placeholder="Paste user id"
                  autoComplete="off"
                  className="min-w-0 flex-1 min-h-[44px] sm:min-h-[38px] px-3 py-2 text-sm font-mono bg-surface-subtle border border-line rounded-lg text-ink placeholder:text-ink-muted placeholder:font-sans focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:border-accent"
                />
                <button
                  type="submit"
                  disabled={isLoading || !userIdInput.trim()}
                  className="min-h-[44px] sm:min-h-[38px] px-3.5 py-2 text-xs font-medium text-ink bg-surface-raised hover:bg-line-strong border border-line-strong disabled:opacity-45 disabled:cursor-not-allowed rounded-lg transition-all duration-150 active:scale-[0.98] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer"
                >
                  Get user
                </button>
              </div>
            </form>
          </div>

          <div className="mt-6 pt-5 border-t border-line">
            <div className="flex items-center justify-between gap-4">
              <div>
                <span id="auto-refresh-label" className="block text-sm font-medium text-ink">
                  Auto-refresh demo
                </span>
                <span className="block text-xs text-ink-muted mt-0.5 tabular-nums">
                  Polls /matches/demo every 3s
                </span>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={autoRefreshDemo}
                aria-labelledby="auto-refresh-label"
                onClick={() => setAutoRefreshDemo((prev) => !prev)}
                className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface cursor-pointer ${
                  autoRefreshDemo ? 'bg-accent-hover' : 'bg-line-strong'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${
                    autoRefreshDemo ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            {autoRefreshDemo ? (
              <div className="mt-3 flex items-center gap-2 text-xs font-medium text-status-live">
                <span
                  className="h-2 w-2 rounded-full bg-status-live-dot animate-pulse"
                  aria-hidden="true"
                />
                <span>Live polling active · updates every 3 seconds</span>
              </div>
            ) : null}
          </div>

          {demoSnapshot ? (
            <div className="mt-6 pt-5 border-t border-line">
              <div className="flex items-center justify-between text-xs text-ink-muted">
                <span className="font-medium text-ink-secondary">{demoSnapshot.title}</span>
                <span>Innings {demoSnapshot.innings}</span>
              </div>
              <div className="mt-2 flex items-baseline gap-2 font-mono tabular-nums">
                <span className="text-sm font-medium text-ink-secondary">
                  {demoSnapshot.battingCode}
                </span>
                <span className="text-2xl font-semibold text-ink tracking-tight">
                  {demoSnapshot.score}/{demoSnapshot.wickets}
                </span>
                <span className="text-sm text-ink-muted">({demoSnapshot.overs} ov)</span>
              </div>
              <div className="mt-1.5 flex items-center gap-2 text-xs text-ink-secondary font-mono tabular-nums">
                <span>RR {demoSnapshot.runRate.toFixed(2)}</span>
                {demoSnapshot.target !== null ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Target {demoSnapshot.target}</span>
                  </>
                ) : null}
              </div>
            </div>
          ) : null}
        </section>

        <section
          aria-label="JSON response"
          className="min-w-0 w-full bg-code-surface border border-line rounded-2xl overflow-hidden flex flex-col min-h-[340px] lg:min-h-[460px]"
        >
          <div className="px-4 sm:px-5 py-3 bg-header border-b border-line flex flex-wrap items-center justify-between gap-2.5">
            <div className="min-w-0 flex-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono tabular-nums">
              <span className="text-ink font-medium break-all sm:truncate">
                {activeRequest ? `${activeRequest.method} ${activeRequest.path}` : 'Response'}
              </span>
              {response ? (
                <>
                  <span className="text-line-strong" aria-hidden="true">·</span>
                  <span className={response.ok ? 'text-status-live' : 'text-rose-400'}>
                    {response.status} {response.statusText}
                  </span>
                  <span className="text-line-strong" aria-hidden="true">·</span>
                  <span className="text-ink-muted">{response.durationMs} ms</span>
                  <span className="text-line-strong" aria-hidden="true">·</span>
                  <span className="text-ink-muted">{formatClockTime(response.fetchedAt)}</span>
                </>
              ) : null}
            </div>

            <button
              type="button"
              onClick={handleCopyJson}
              disabled={!response}
              className="min-h-[44px] sm:min-h-0 inline-flex items-center gap-1.5 px-3.5 sm:px-3 py-1.5 text-xs font-medium text-ink bg-surface-raised hover:bg-line-strong border border-line-strong disabled:opacity-40 disabled:cursor-not-allowed rounded-md transition-all duration-150 active:scale-[0.97] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-status-live" aria-hidden="true" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Copy JSON</span>
                </>
              )}
            </button>
          </div>

          <div className="flex-1 min-w-0 w-full p-4 sm:p-5 overflow-x-auto overflow-y-auto scrollbar-dark max-h-[60vh] lg:max-h-[640px]">
            {error ? (
              <div className="py-10 text-center">
                <p className="text-sm font-medium text-rose-400">Request failed</p>
                <p className="mt-1.5 text-xs text-ink-muted font-mono break-words">{error}</p>
                {activeRequest ? (
                  <button
                    type="button"
                    onClick={() =>
                      void sendRequest(activeRequest.method, activeRequest.path, activeRequest.body, false)
                    }
                    className="mt-4 min-h-[44px] px-4 py-2 text-xs font-medium text-white bg-accent-strong hover:bg-accent-hover rounded-lg transition-all duration-150 active:scale-[0.98] cursor-pointer"
                  >
                    Retry request
                  </button>
                ) : null}
              </div>
            ) : isLoading && !response ? (
              <div className="space-y-2.5 animate-pulse" aria-live="polite">
                <div className="h-4 w-1/3 bg-surface-raised rounded" />
                <div className="h-4 w-2/3 bg-surface-raised rounded" />
                <div className="h-4 w-1/2 bg-surface-raised rounded" />
                <div className="h-4 w-3/4 bg-surface-raised rounded" />
              </div>
            ) : response ? (
              <JsonViewer data={response.body} />
            ) : (
              <div className="h-full min-h-[260px] lg:min-h-[340px] flex flex-col items-center justify-center text-center px-3">
                <p className="text-sm font-medium text-ink">No response yet</p>
                <p className="mt-1.5 text-xs text-ink-muted max-w-sm leading-relaxed">
                  Click any endpoint button to inspect its JSON output, or enable auto-refresh to
                  watch the demo match score update live.
                </p>
                <button
                  type="button"
                  onClick={() => handleEndpointClick('/matches/demo')}
                  className="mt-5 min-h-[44px] px-4 py-2 text-xs font-medium text-white bg-accent-strong hover:bg-accent-hover rounded-lg transition-all duration-150 active:scale-[0.98] whitespace-nowrap cursor-pointer"
                >
                  Call GET /matches/demo
                </button>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
