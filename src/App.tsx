import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Play, RefreshCw } from 'lucide-react';
import { JsonViewer } from './components/JsonViewer.tsx';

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
];

interface ApiResponseState {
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
  battingName: string;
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
    battingName: typeof battingTeam.name === 'string' ? battingTeam.name : battingTeam.code,
    score: record.score,
    wickets: record.wickets,
    overs: record.overs,
    innings: typeof record.innings === 'number' ? record.innings : 1,
    runRate: typeof record.runRate === 'number' ? record.runRate : 0,
    target: typeof record.target === 'number' ? record.target : null,
  };
}

function formatClockTime(iso: string): string {
  const date = new Date(iso);
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export default function App() {
  const [activePath, setActivePath] = useState<string | null>(null);
  const [response, setResponse] = useState<ApiResponseState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [autoRefreshDemo, setAutoRefreshDemo] = useState(false);
  const [copied, setCopied] = useState(false);
  const [demoSnapshot, setDemoSnapshot] = useState<DemoScoreSnapshot | null>(null);

  const requestCounter = useRef(0);
  const copyTimeoutRef = useRef<number | null>(null);

  const fetchEndpoint = useCallback(async (path: string, quiet = false) => {
    const requestId = ++requestCounter.current;
    setActivePath(path);
    if (!quiet) {
      setIsLoading(true);
    }
    setError(null);

    const started = performance.now();
    try {
      const res = await fetch(path, {
        headers: { Accept: 'application/json' },
      });
      const durationMs = Math.round(performance.now() - started);

      let parsedBody: unknown;
      const text = await res.text();
      try {
        parsedBody = JSON.parse(text);
      } catch {
        parsedBody = { raw: text };
      }

      if (requestId !== requestCounter.current) return;

      const nextState: ApiResponseState = {
        path,
        status: res.status,
        statusText: res.statusText || (res.ok ? 'OK' : 'Error'),
        ok: res.ok,
        durationMs,
        fetchedAt: new Date().toISOString(),
        body: parsedBody,
      };
      setResponse(nextState);

      if (path === '/matches/demo' && res.ok) {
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
  }, []);

  // Poll /matches/demo every 3 seconds when auto-refresh is enabled.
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

  // Clean up copy feedback timeout on unmount.
  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current !== null) {
        window.clearTimeout(copyTimeoutRef.current);
      }
    };
  }, []);

  const handleEndpointClick = (path: string) => {
    // Switching away from /matches/demo pauses auto-refresh so it doesn't overwrite the view.
    if (autoRefreshDemo && path !== '/matches/demo') {
      setAutoRefreshDemo(false);
    }
    void fetchEndpoint(path, false);
  };

  const handleToggleAutoRefresh = () => {
    setAutoRefreshDemo((prev) => !prev);
  };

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
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Top Bar Contract: single-line wordmark, clean navigation/context, one primary action */}
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="/"
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 rounded"
          >
            Krikbuzz Live
          </a>

          <nav className="hidden sm:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a
              href="/health"
              target="_blank"
              rel="noreferrer"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Health
            </a>
            <a
              href="/matches"
              target="_blank"
              rel="noreferrer"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Matches
            </a>
            <a
              href="/matches/demo"
              target="_blank"
              rel="noreferrer"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Live Demo
            </a>
          </nav>

          <button
            type="button"
            onClick={() => handleEndpointClick('/matches/demo')}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-emerald-700 hover:bg-emerald-800 active:scale-[0.99] rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 focus-visible:ring-offset-2 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Load Demo</span>
          </button>
        </div>
      </header>

      <main className="flex-1 w-full max-w-6xl mx-auto px-6 py-8 md:py-10">
        <div className="mb-8">
          <h1 className="text-3xl font-bold tracking-tight text-slate-900 text-balance">
            API Tester
          </h1>
          <p className="mt-2 text-[15px] leading-relaxed text-slate-600 max-w-2xl">
            Call each Krikbuzz Live backend endpoint directly and inspect the live JSON response.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[360px_1fr] gap-6 items-start">
          {/* Left panel: Endpoint triggers & live auto-refresh toggle */}
          <section
            aria-label="Endpoints"
            className="bg-white border border-slate-200 rounded-xl p-5"
          >
            <div className="pb-3 border-b border-slate-200">
              <h2 className="text-sm font-semibold text-slate-900">Endpoints</h2>
              <p className="mt-1 text-xs text-slate-500">
                Select a route to send a live GET request.
              </p>
            </div>

            <div className="mt-4 flex flex-col gap-2">
              {ENDPOINTS.map((endpoint) => {
                const isSelected = activePath === endpoint.path;
                return (
                  <button
                    key={endpoint.id}
                    type="button"
                    onClick={() => handleEndpointClick(endpoint.path)}
                    aria-pressed={isSelected}
                    className={`w-full text-left px-4 py-3 rounded-lg border transition-colors min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 cursor-pointer ${
                      isSelected
                        ? 'bg-emerald-50 border-emerald-700 text-slate-900'
                        : 'bg-white border-slate-200 text-slate-800 hover:bg-slate-50 hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-mono text-[13px] font-medium whitespace-nowrap truncate">
                        {endpoint.label}
                      </span>
                      {isSelected && isLoading ? (
                        <RefreshCw
                          className="w-3.5 h-3.5 text-emerald-700 animate-spin shrink-0"
                          aria-hidden="true"
                        />
                      ) : null}
                    </div>
                    <p className="mt-1 text-xs text-slate-500 leading-snug">
                      {endpoint.description}
                    </p>
                  </button>
                );
              })}
            </div>

            {/* Auto-refresh control for /matches/demo */}
            <div className="mt-6 pt-5 border-t border-slate-200">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <span id="auto-refresh-label" className="block text-sm font-medium text-slate-900">
                    Auto-refresh demo
                  </span>
                  <span className="block text-xs text-slate-500 mt-0.5 tabular-nums">
                    Polls /matches/demo every 3s
                  </span>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={autoRefreshDemo}
                  aria-labelledby="auto-refresh-label"
                  onClick={handleToggleAutoRefresh}
                  className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 focus-visible:ring-offset-2 cursor-pointer ${
                    autoRefreshDemo ? 'bg-emerald-700' : 'bg-slate-300'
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
                <div className="mt-3 flex items-center gap-2 text-xs font-medium text-emerald-800">
                  <span
                    className="h-2 w-2 rounded-full bg-emerald-600 animate-pulse"
                    aria-hidden="true"
                  />
                  <span>Live polling active · updates every 3 seconds</span>
                </div>
              ) : null}
            </div>

            {/* Unboxed live score readout once /matches/demo has been fetched */}
            {demoSnapshot ? (
              <div className="mt-6 pt-5 border-t border-slate-200">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span className="font-medium text-slate-700">{demoSnapshot.title}</span>
                  <span>Innings {demoSnapshot.innings}</span>
                </div>
                <div className="mt-2 flex items-baseline gap-2 font-mono tabular-nums">
                  <span className="text-sm font-medium text-slate-600">
                    {demoSnapshot.battingCode}
                  </span>
                  <span className="text-2xl font-semibold text-slate-900 tracking-tight">
                    {demoSnapshot.score}/{demoSnapshot.wickets}
                  </span>
                  <span className="text-sm text-slate-500">
                    ({demoSnapshot.overs} ov)
                  </span>
                </div>
                <div className="mt-1.5 flex items-center gap-2 text-xs text-slate-600 font-mono tabular-nums">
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

          {/* Right panel: JSON response output */}
          <section
            aria-label="JSON response"
            className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden flex flex-col min-h-[460px]"
          >
            <div className="px-5 py-3.5 bg-slate-950 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono tabular-nums">
                <span className="text-slate-100 font-medium truncate">
                  {activePath ? `GET ${activePath}` : 'Response'}
                </span>
                {response ? (
                  <>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className={response.ok ? 'text-emerald-400' : 'text-rose-400'}>
                      {response.status} {response.statusText}
                    </span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className="text-slate-400">{response.durationMs} ms</span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className="text-slate-400">{formatClockTime(response.fetchedAt)}</span>
                  </>
                ) : null}
              </div>

              <button
                type="button"
                onClick={handleCopyJson}
                disabled={!response}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 cursor-pointer"
              >
                {copied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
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

            <div className="flex-1 p-5 overflow-auto max-h-[640px]">
              {error ? (
                <div className="py-10 text-center">
                  <p className="text-sm font-medium text-rose-400">Request failed</p>
                  <p className="mt-1.5 text-xs text-slate-400 font-mono">{error}</p>
                  {activePath ? (
                    <button
                      type="button"
                      onClick={() => void fetchEndpoint(activePath, false)}
                      className="mt-4 px-4 py-2 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors cursor-pointer"
                    >
                      Retry request
                    </button>
                  ) : null}
                </div>
              ) : isLoading && !response ? (
                <div className="space-y-2.5 animate-pulse" aria-live="polite">
                  <div className="h-4 w-1/3 bg-slate-800 rounded" />
                  <div className="h-4 w-2/3 bg-slate-800 rounded" />
                  <div className="h-4 w-1/2 bg-slate-800 rounded" />
                  <div className="h-4 w-3/4 bg-slate-800 rounded" />
                </div>
              ) : response ? (
                <JsonViewer data={response.body} />
              ) : (
                <div className="h-full min-h-[340px] flex flex-col items-center justify-center text-center px-4">
                  <p className="text-sm font-medium text-slate-200">No response yet</p>
                  <p className="mt-1.5 text-xs text-slate-400 max-w-sm leading-relaxed">
                    Click any endpoint button on the left to inspect its JSON output, or enable
                    auto-refresh to watch the demo match score update live.
                  </p>
                  <button
                    type="button"
                    onClick={() => handleEndpointClick('/matches/demo')}
                    className="mt-5 px-4 py-2 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                  >
                    Call GET /matches/demo
                  </button>
                </div>
              )}
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
