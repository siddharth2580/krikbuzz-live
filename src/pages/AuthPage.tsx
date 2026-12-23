import { useEffect, useState, type FormEvent } from 'react';
import { AlertCircle, ArrowRight, Eye, EyeOff, Loader2, LogOut } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import type { AppRoute } from '../components/Footer.tsx';

interface AuthPageProps {
  initialMode: 'login' | 'signup';
  onNavigatePath: (path: AppRoute) => void;
}

/**
 * Combined dark-themed Login & Signup page served at `/login` and `/signup`.
 * Includes tab switching, loading state, inline error messages, and an empty/helper state.
 */
export function AuthPage({ initialMode, onNavigatePath }: AuthPageProps) {
  const { user, login, signup, logout } = useAuth();
  const [mode, setMode] = useState<'login' | 'signup'>(initialMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Sync tab when navigating between /login and /signup directly.
  useEffect(() => {
    setMode(initialMode);
    setShowPassword(false);
    setError(null);
  }, [initialMode]);

  const switchMode = (nextMode: 'login' | 'signup') => {
    setMode(nextMode);
    setShowPassword(false);
    setError(null);
    onNavigatePath(nextMode === 'login' ? '/login' : '/signup');
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    const trimmedEmail = email.trim();
    const trimmedName = name.trim();

    if (!trimmedEmail || !password) {
      setError('Please enter your email and password.');
      return;
    }

    if (mode === 'signup') {
      if (trimmedName.length < 2 || trimmedName.length > 30) {
        setError('Name must be between 2 and 30 characters.');
        return;
      }
      if (password.length < 8) {
        setError('Password must be at least 8 characters long.');
        return;
      }
    }

    setIsSubmitting(true);
    try {
      if (mode === 'login') {
        await login(trimmedEmail, password);
      } else {
        await signup(trimmedEmail, password, trimmedName);
      }
      onNavigatePath('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (user) {
    return (
      <main className="w-full flex-1 px-4 sm:px-6 lg:px-8 py-8 sm:py-14 flex items-center justify-center">
        <section className="w-full max-w-md bg-surface border border-line rounded-2xl p-6 sm:p-8 text-center">
          <p className="text-xs font-semibold uppercase tracking-wider text-status-live">
            Signed in
          </p>
          <h1 className="mt-2 text-2xl font-bold text-ink tracking-tight break-words">
            {user.name}
          </h1>
          <p className="mt-1 text-sm text-ink-muted break-all">{user.email}</p>
          <p className="mt-2 inline-flex items-center px-2.5 py-0.5 rounded bg-surface-raised border border-line text-xs font-mono text-ink-secondary">
            Role: {user.role}
          </p>

          <div className="mt-6 flex flex-col sm:flex-row gap-3 justify-center">
            <button
              type="button"
              onClick={() => onNavigatePath('/')}
              className="min-h-[44px] px-4 py-2 text-sm font-medium text-white bg-accent-strong hover:bg-accent-hover rounded-lg inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <span>Go to Live Match</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={logout}
              className="min-h-[44px] px-4 py-2 text-sm font-medium text-ink bg-surface-raised hover:bg-line-strong border border-line-strong rounded-lg inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4" aria-hidden="true" />
              <span>Log out</span>
            </button>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="w-full flex-1 px-4 sm:px-6 lg:px-8 py-8 sm:py-14 flex items-center justify-center">
      <section className="w-full max-w-md bg-surface border border-line rounded-2xl p-5 sm:p-7">
        <div className="text-center">
          <h1 className="text-2xl font-bold tracking-tight text-ink">
            {mode === 'login' ? 'Welcome back' : 'Create your account'}
          </h1>
          <p className="mt-1.5 text-sm text-ink-muted leading-relaxed">
            {mode === 'login'
              ? 'Sign in to your Krikbuzz Live account to continue.'
              : 'Join Krikbuzz Live as a fan in seconds.'}
          </p>
        </div>

        {/* Tab switcher */}
        <div
          role="tablist"
          aria-label="Authentication mode"
          className="mt-6 grid grid-cols-2 p-1 rounded-xl bg-surface-subtle border border-line gap-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            onClick={() => switchMode('login')}
            className={`min-h-[40px] rounded-lg text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              mode === 'login'
                ? 'bg-surface-raised text-ink border border-line-strong'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            Log in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signup'}
            onClick={() => switchMode('signup')}
            className={`min-h-[40px] rounded-lg text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              mode === 'signup'
                ? 'bg-surface-raised text-ink border border-line-strong'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            Sign up
          </button>
        </div>

        {error ? (
          <div
            role="alert"
            className="mt-5 px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs font-medium text-rose-300 flex items-start gap-2.5"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" aria-hidden="true" />
            <span className="min-w-0 break-words">{error}</span>
          </div>
        ) : !email && !password && !name ? (
          <div className="mt-5 px-3.5 py-2.5 rounded-xl bg-surface-subtle border border-line text-xs text-ink-muted">
            {mode === 'login'
              ? 'Enter the email and password you signed up with.'
              : 'No account yet? Fill in your name, email, and an 8+ character password.'}
          </div>
        ) : null}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4" noValidate>
          {mode === 'signup' ? (
            <div className="space-y-1.5">
              <label htmlFor="auth-name" className="block text-xs font-medium text-ink-secondary">
                Name
              </label>
              <input
                id="auth-name"
                type="text"
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your name (2–30 characters)"
                disabled={isSubmitting}
                className="w-full min-h-[44px] px-3.5 py-2 text-sm bg-surface-subtle border border-line rounded-lg text-ink placeholder:text-ink-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:border-accent disabled:opacity-60"
              />
            </div>
          ) : null}

          <div className="space-y-1.5">
            <label htmlFor="auth-email" className="block text-xs font-medium text-ink-secondary">
              Email
            </label>
            <input
              id="auth-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              disabled={isSubmitting}
              className="w-full min-h-[44px] px-3.5 py-2 text-sm bg-surface-subtle border border-line rounded-lg text-ink placeholder:text-ink-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:border-accent disabled:opacity-60"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="auth-password" className="block text-xs font-medium text-ink-secondary">
              Password
            </label>
            <div className="relative">
              <input
                id="auth-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'signup' ? 'At least 8 characters' : 'Enter your password'}
                disabled={isSubmitting}
                className="w-full min-h-[44px] pl-3.5 pr-12 py-2 text-sm bg-surface-subtle border border-line rounded-lg text-ink placeholder:text-ink-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:border-accent disabled:opacity-60"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                aria-pressed={showPassword}
                disabled={isSubmitting}
                className="absolute inset-y-0 right-0 min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-r-lg text-ink-muted hover:text-ink transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset disabled:opacity-60 cursor-pointer"
              >
                {showPassword ? (
                  <EyeOff className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Eye className="w-4 h-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full min-h-[44px] mt-2 px-4 py-2.5 text-sm font-semibold text-white bg-accent-strong hover:bg-accent-hover disabled:opacity-60 disabled:cursor-not-allowed rounded-lg inline-flex items-center justify-center gap-2 transition-all duration-150 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>{mode === 'login' ? 'Signing in...' : 'Creating account...'}</span>
              </>
            ) : (
              <span>{mode === 'login' ? 'Log in' : 'Create account'}</span>
            )}
          </button>
        </form>
      </section>
    </main>
  );
}
