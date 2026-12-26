import { useCallback, useEffect, useState, type MouseEvent } from 'react';
import { LogOut, Menu, User, X } from 'lucide-react';
import { ApiTesterPage } from './components/ApiTesterPage.tsx';
import { AskTheMatchCard } from './components/AskTheMatchCard.tsx';
import { BallFeed } from './components/BallFeed.tsx';
import { ConnectionStatus } from './components/ConnectionStatus.tsx';
import { FanChatCard } from './components/FanChatCard.tsx';
import { Footer, type AppRoute } from './components/Footer.tsx';
import { LeaderboardCard } from './components/LeaderboardCard.tsx';
import { PredictCard } from './components/PredictCard.tsx';
import { Scoreboard } from './components/Scoreboard.tsx';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { useMatchSocket } from './hooks/useMatchSocket.ts';
import { AboutPage } from './pages/AboutPage.tsx';
import { AuthPage } from './pages/AuthPage.tsx';
import { FaqPage } from './pages/FaqPage.tsx';
import { PrivacyPage } from './pages/PrivacyPage.tsx';
import { TermsPage } from './pages/TermsPage.tsx';

const DEMO_MATCH_ID = 'demo';

/**
 * Live Match Centre view rendered at "/".
 * Subscribes to /ws?matchId=demo via `useMatchSocket` so score, batsmen, bowler,
 * and ball-by-ball commentary update instantaneously without page refreshes.
 */
function MatchCentrePage({
  onNavigateLogin,
}: {
  onNavigateLogin: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const {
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
  } = useMatchSocket(DEMO_MATCH_ID);

  return (
    <main className="w-full min-w-0 flex-1 px-4 sm:px-6 lg:px-8 py-4 sm:py-5 lg:py-6 flex flex-col gap-4 lg:gap-5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 shrink-0">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-ink">
            Live Match Centre
          </h1>
          <p className="text-xs sm:text-sm text-ink-muted mt-0.5 break-words">
            Real-time ball-by-ball updates streamed over WebSocket
          </p>
        </div>

        <ConnectionStatus
          state={connectionState}
          reconnectAttempt={reconnectAttempt}
          onReconnect={reconnectNow}
        />
      </div>

      {errorMessage && connectionState !== 'live' ? (
        <div
          role="alert"
          className="px-4 py-2.5 rounded-xl bg-warn-bg border border-warn-border text-xs font-medium text-warn-text flex flex-wrap items-center justify-between gap-x-3 gap-y-1 shrink-0 min-w-0"
        >
          <span className="min-w-0 break-words">{errorMessage}</span>
          <button
            type="button"
            onClick={reconnectNow}
            className="min-h-[44px] sm:min-h-0 inline-flex items-center text-ink underline underline-offset-2 whitespace-nowrap shrink-0 cursor-pointer hover:text-warn-text transition-colors duration-150 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-status-reconnect rounded"
          >
            Reconnect now
          </button>
        </div>
      ) : null}

      <div className="grid grid-cols-1 lg:grid-cols-[2fr_3fr] gap-5 lg:gap-6 items-start">
        <div className="min-w-0 flex flex-col gap-5 lg:sticky lg:top-20">
          <Scoreboard match={matchState} notice={notice} />
          <PredictCard
            matchId={DEMO_MATCH_ID}
            match={matchState}
            latestBall={balls[0] ?? null}
            lastPredictionResult={lastPredictionResult}
            onNavigateLogin={onNavigateLogin}
          />
        </div>

        <div className="min-w-0 flex flex-col gap-5">
          <BallFeed
            balls={balls}
            latestBallId={latestBallId}
            isInitialLoading={!matchState && balls.length === 0}
          />
          <LeaderboardCard
            matchId={DEMO_MATCH_ID}
            matchNumber={matchState?.matchNumber ?? null}
            liveLeaderboard={liveLeaderboard}
            leaderboardVersion={leaderboardVersion}
          />
          <FanChatCard
            matchId={DEMO_MATCH_ID}
            wsMessages={chatMessages}
            hasWsHistory={hasChatHistory}
            onNavigateLogin={onNavigateLogin}
          />
          <AskTheMatchCard
            matchId={DEMO_MATCH_ID}
            onNavigateLogin={onNavigateLogin}
          />
        </div>
      </div>
    </main>
  );
}

/**
 * Normalizes window.location.pathname to one of our supported client-side routes.
 */
function resolveRoute(pathname: string): AppRoute {
  const cleaned = pathname.replace(/\/+$/, '') || '/';
  if (cleaned === '/api-tester') return '/api-tester';
  if (cleaned === '/about') return '/about';
  if (cleaned === '/faq') return '/faq';
  if (cleaned === '/terms') return '/terms';
  if (cleaned === '/privacy') return '/privacy';
  if (cleaned === '/login') return '/login';
  if (cleaned === '/signup') return '/signup';
  return '/';
}

function renderRouteView(
  route: AppRoute,
  navigateToPath: (target: AppRoute) => void,
  onNavigateLogin: (event: MouseEvent<HTMLAnchorElement>) => void,
) {
  switch (route) {
    case '/api-tester':
      return <ApiTesterPage />;
    case '/about':
      return <AboutPage />;
    case '/faq':
      return <FaqPage />;
    case '/terms':
      return <TermsPage />;
    case '/privacy':
      return <PrivacyPage />;
    case '/login':
      return <AuthPage initialMode="login" onNavigatePath={navigateToPath} />;
    case '/signup':
      return <AuthPage initialMode="signup" onNavigatePath={navigateToPath} />;
    default:
      return <MatchCentrePage onNavigateLogin={onNavigateLogin} />;
  }
}

function AppShell() {
  const { user, logout } = useAuth();
  const [route, setRoute] = useState<AppRoute>(() => resolveRoute(window.location.pathname));
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    const handlePopState = () => {
      setRoute(resolveRoute(window.location.pathname));
      setMobileMenuOpen(false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };
    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  const navigateToPath = useCallback(
    (target: AppRoute) => {
      setMobileMenuOpen(false);
      if (target === route) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      window.history.pushState({}, '', target);
      setRoute(target);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [route],
  );

  const scrollToHash = useCallback((hash: string) => {
    const targetId = hash.replace(/^#/, '');
    if (!targetId) return;
    window.setTimeout(() => {
      const el = document.getElementById(targetId);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 60);
  }, []);

  // Scroll to anchor on initial page load if user opened /#predict or /#leaderboard directly.
  useEffect(() => {
    if (route === '/' && window.location.hash) {
      scrollToHash(window.location.hash);
    }
  }, [route, scrollToHash]);

  const navigate =
    (target: AppRoute | '/#predict' | '/#leaderboard' | '/#chat' | '/#ask') =>
    (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      setMobileMenuOpen(false);

      if (target.startsWith('/#')) {
        const hash = target.slice(1);
        window.history.pushState({}, '', target);
        if (route !== '/') {
          setRoute('/');
        }
        scrollToHash(hash);
        return;
      }

      navigateToPath(target as AppRoute);
    };

  const handleLogout = () => {
    logout();
    setMobileMenuOpen(false);
  };

  const navLinks: { label: string; href: AppRoute }[] = [
    { label: 'Live Match', href: '/' },
    { label: 'API Tester', href: '/api-tester' },
  ];

  const mobileNavLinks: { label: string; href: AppRoute }[] = [
    { label: 'Live Match', href: '/' },
    { label: 'About', href: '/about' },
    { label: 'API Tester', href: '/api-tester' },
  ];

  return (
    <div className="min-h-screen w-full overflow-x-clip bg-canvas text-ink flex flex-col">
      <header className="sticky top-0 z-30 w-full bg-header/90 backdrop-blur-md border-b border-line shrink-0">
        <div className="w-full px-4 sm:px-6 lg:px-8 h-14 flex items-center justify-between gap-4">
          <a
            href="/"
            onClick={navigate('/')}
            className="min-h-[44px] inline-flex items-center text-lg font-bold tracking-tight text-ink whitespace-nowrap shrink-0 transition-opacity duration-150 hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
          >
            Krikbuzz Live
          </a>

          <nav
            aria-label="Primary"
            className="hidden md:flex items-center gap-7 text-sm font-medium"
          >
            {navLinks.map((link) => {
              const isActive = route === link.href;
              return (
                <a
                  key={link.href}
                  href={link.href}
                  onClick={navigate(link.href)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`nav-link-underline whitespace-nowrap shrink-0 py-1.5 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded ${
                    isActive ? 'text-ink' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {link.label}
                </a>
              );
            })}
          </nav>

          {/* Desktop right-side auth controls */}
          <div className="hidden md:flex items-center gap-2.5 shrink-0">
            {user ? (
              <>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-ink-secondary bg-surface border border-line rounded-lg max-w-[180px]">
                  <User className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                  <span className="truncate">{user.name}</span>
                </span>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink bg-surface-raised hover:bg-line-strong border border-line rounded-lg transition-all duration-150 active:scale-[0.98] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Logout</span>
                </button>
              </>
            ) : (
              <>
                <a
                  href="/login"
                  onClick={navigate('/login')}
                  className="inline-flex items-center px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink bg-surface-raised hover:bg-line-strong border border-line rounded-lg transition-all duration-150 active:scale-[0.98] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  Log in
                </a>
                <a
                  href="/signup"
                  onClick={navigate('/signup')}
                  className="inline-flex items-center px-3 py-1.5 text-xs font-medium text-white bg-accent-strong hover:bg-accent-hover rounded-lg transition-all duration-150 active:scale-[0.98] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  Sign up
                </a>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-expanded={mobileMenuOpen}
            aria-controls="mobile-nav-menu"
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            className="md:hidden inline-flex items-center justify-center w-11 h-11 -mr-2 rounded-lg text-ink-secondary hover:text-ink hover:bg-surface-raised transition-colors duration-150 active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer shrink-0"
          >
            {mobileMenuOpen ? (
              <X className="w-5 h-5" aria-hidden="true" />
            ) : (
              <Menu className="w-5 h-5" aria-hidden="true" />
            )}
          </button>
        </div>

        {mobileMenuOpen ? (
          <nav
            id="mobile-nav-menu"
            aria-label="Mobile navigation"
            className="md:hidden border-t border-line bg-header px-4 py-2 animate-menu-drop"
          >
            <ul className="flex flex-col gap-1">
              {mobileNavLinks.map((link) => {
                const isActive = route === link.href;
                return (
                  <li key={link.href}>
                    <a
                      href={link.href}
                      onClick={navigate(link.href)}
                      aria-current={isActive ? 'page' : undefined}
                      className={`min-h-[44px] px-3 rounded-lg flex items-center text-sm font-medium transition-colors duration-150 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                        isActive
                          ? 'bg-surface-raised text-ink'
                          : 'text-ink-muted hover:text-ink hover:bg-surface'
                      }`}
                    >
                      {link.label}
                    </a>
                  </li>
                );
              })}

              <li className="mt-1 pt-2 border-t border-line">
                {user ? (
                  <div className="flex items-center justify-between gap-3 px-3 py-1.5">
                    <span className="inline-flex items-center gap-2 text-sm font-medium text-ink min-w-0">
                      <User className="w-4 h-4 text-ink-muted shrink-0" aria-hidden="true" />
                      <span className="truncate">{user.name}</span>
                    </span>
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="min-h-[40px] px-3 rounded-lg inline-flex items-center gap-1.5 text-xs font-medium text-ink-secondary hover:text-ink bg-surface-raised border border-line cursor-pointer shrink-0"
                    >
                      <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Logout</span>
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2 py-1">
                    <a
                      href="/login"
                      onClick={navigate('/login')}
                      className="min-h-[44px] px-3 rounded-lg flex items-center justify-center text-sm font-medium text-ink bg-surface-raised border border-line"
                    >
                      Log in
                    </a>
                    <a
                      href="/signup"
                      onClick={navigate('/signup')}
                      className="min-h-[44px] px-3 rounded-lg flex items-center justify-center text-sm font-medium text-white bg-accent-strong"
                    >
                      Sign up
                    </a>
                  </div>
                )}
              </li>
            </ul>
          </nav>
        ) : null}
      </header>

      <div key={route} className="flex-1 min-w-0 flex flex-col animate-page-enter">
        {renderRouteView(route, navigateToPath, navigate('/login'))}
      </div>

      <Footer onNavigate={navigate} />
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppShell />
    </AuthProvider>
  );
}
