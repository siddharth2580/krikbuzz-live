import { useEffect, useState, type MouseEvent } from 'react';
import { ApiTesterPage } from './components/ApiTesterPage.tsx';
import { BallFeed } from './components/BallFeed.tsx';
import { ConnectionStatus } from './components/ConnectionStatus.tsx';
import { Scoreboard } from './components/Scoreboard.tsx';
import { useMatchSocket } from './hooks/useMatchSocket.ts';

const DEMO_MATCH_ID = 'demo';

/**
 * Live Match Centre view rendered at "/".
 * Subscribes to /ws?matchId=demo via `useMatchSocket` so score, batsmen, bowler,
 * and ball-by-ball commentary update instantaneously without page refreshes.
 */
function MatchCentrePage() {
  const {
    matchState,
    balls,
    latestBallId,
    notice,
    connectionState,
    reconnectAttempt,
    errorMessage,
    reconnectNow,
  } = useMatchSocket(DEMO_MATCH_ID);

  return (
    <main className="w-full max-w-5xl mx-auto px-4 sm:px-6 py-5 md:py-8 space-y-5 md:space-y-6">
      {/* Subtle row pairing match heading with live WebSocket telemetry */}
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 truncate">
            Live Match Centre
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            Real-time ball-by-ball updates streamed over WebSocket
          </p>
        </div>

        <ConnectionStatus
          state={connectionState}
          reconnectAttempt={reconnectAttempt}
          onReconnect={reconnectNow}
        />
      </div>

      {/* Inline non-blocking error banner if connection drops */}
      {errorMessage && connectionState !== 'live' ? (
        <div
          role="alert"
          className="px-4 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs font-medium text-amber-900 flex items-center justify-between gap-3"
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={reconnectNow}
            className="text-amber-950 underline underline-offset-2 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Reconnect now
          </button>
        </div>
      ) : null}

      {/* Top live scoreboard */}
      <Scoreboard match={matchState} notice={notice} />

      {/* Ball-by-ball commentary feed below */}
      <BallFeed
        balls={balls}
        latestBallId={latestBallId}
        isInitialLoading={!matchState && balls.length === 0}
      />
    </main>
  );
}

/**
 * Normalizes pathname to one of our two client routes: "/" or "/api-tester".
 */
function resolveRoute(pathname: string): '/' | '/api-tester' {
  const cleaned = pathname.replace(/\/+$/, '') || '/';
  return cleaned === '/api-tester' ? '/api-tester' : '/';
}

export default function App() {
  const [route, setRoute] = useState<'/' | '/api-tester'>(() =>
    resolveRoute(window.location.pathname),
  );

  // Sync component route when user uses browser back/forward buttons.
  useEffect(() => {
    const handlePopState = () => {
      setRoute(resolveRoute(window.location.pathname));
    };
    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  const navigate = (target: '/' | '/api-tester') => (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (target === route) return;
    window.history.pushState({}, '', target);
    setRoute(target);
    window.scrollTo({ top: 0 });
  };

  return (
    <div className="min-h-screen bg-[#f4f6f8] text-slate-900 flex flex-col">
      {/* Compact sticky top bar respecting mobile height cap and 3-zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-8">
          <a
            href="/"
            onClick={navigate('/')}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 rounded"
          >
            Krikbuzz Live
          </a>

          <nav aria-label="Primary" className="flex items-center gap-5 sm:gap-7 text-sm font-medium">
            <a
              href="/"
              onClick={navigate('/')}
              aria-current={route === '/' ? 'page' : undefined}
              className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors ${
                route === '/'
                  ? 'border-emerald-700 text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-900'
              }`}
            >
              Live Match
            </a>
            <a
              href="/api-tester"
              onClick={navigate('/api-tester')}
              aria-current={route === '/api-tester' ? 'page' : undefined}
              className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors ${
                route === '/api-tester'
                  ? 'border-emerald-700 text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-900'
              }`}
            >
              API Tester
            </a>
          </nav>

          <a
            href={route === '/' ? '/api-tester' : '/'}
            onClick={navigate(route === '/' ? '/api-tester' : '/')}
            className="hidden sm:inline-flex items-center px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
          >
            {route === '/' ? 'Open API Tester' : 'Back to Match'}
          </a>
        </div>
      </header>

      <div className="flex-1">
        {route === '/api-tester' ? <ApiTesterPage /> : <MatchCentrePage />}
      </div>
    </div>
  );
}
