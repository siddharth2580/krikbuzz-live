import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { PublicUser } from '../types.ts';

const TOKEN_STORAGE_KEY = 'krikbuzz_auth_token';
const USER_STORAGE_KEY = 'krikbuzz_auth_user';

interface AuthResponse {
  token: string;
  user: PublicUser;
}

interface AuthContextValue {
  token: string | null;
  user: PublicUser | null;
  isCheckingSession: boolean;
  login: (email: string, password: string) => Promise<PublicUser>;
  signup: (email: string, password: string, name: string) => Promise<PublicUser>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function readStoredUser(): PublicUser | null {
  try {
    const raw = window.localStorage.getItem(USER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PublicUser>;
    if (
      typeof parsed.id === 'string' &&
      typeof parsed.email === 'string' &&
      typeof parsed.name === 'string' &&
      (parsed.role === 'fan' || parsed.role === 'admin')
    ) {
      return parsed as PublicUser;
    }
    return null;
  } catch {
    return null;
  }
}

function readStoredToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

function saveSession(token: string, user: PublicUser): void {
  try {
    window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    window.localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(user));
  } catch {
    // Ignore storage quota/privacy restrictions gracefully.
  }
}

function clearSession(): void {
  try {
    window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    window.localStorage.removeItem(USER_STORAGE_KEY);
  } catch {
    // Ignore storage restrictions gracefully.
  }
}

async function parseErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown };
    if (typeof data.error === 'string' && data.error.trim().length > 0) {
      return data.error;
    }
  } catch {
    // Fall back to generic message when body is not JSON.
  }
  return fallback;
}

/**
 * Provides app-wide JWT session state backed by localStorage and verified via `/api/auth/me`.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(() => readStoredToken());
  const [user, setUser] = useState<PublicUser | null>(() => readStoredUser());
  const [isCheckingSession, setIsCheckingSession] = useState<boolean>(() => Boolean(readStoredToken()));

  // Verify any persisted token against the server on startup so expired tokens clear automatically.
  useEffect(() => {
    const existingToken = readStoredToken();
    if (!existingToken) {
      setIsCheckingSession(false);
      return;
    }

    let cancelled = false;
    fetch('/api/auth/me', {
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${existingToken}`,
      },
    })
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) {
          clearSession();
          setToken(null);
          setUser(null);
          return;
        }
        const data = (await res.json()) as { user?: PublicUser };
        if (data.user) {
          saveSession(existingToken, data.user);
          setToken(existingToken);
          setUser(data.user);
        }
      })
      .catch(() => {
        // Keep cached session on transient offline errors; next API call will re-check.
      })
      .finally(() => {
        if (!cancelled) {
          setIsCheckingSession(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(async (email: string, password: string): Promise<PublicUser> => {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ email: email.trim(), password }),
    });

    if (!res.ok) {
      throw new Error(await parseErrorMessage(res, 'Could not sign in. Please try again.'));
    }

    const data = (await res.json()) as AuthResponse;
    saveSession(data.token, data.user);
    setToken(data.token);
    setUser(data.user);
    return data.user;
  }, []);

  const signup = useCallback(
    async (email: string, password: string, name: string): Promise<PublicUser> => {
      const res = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ email: email.trim(), password, name: name.trim() }),
      });

      if (!res.ok) {
        throw new Error(await parseErrorMessage(res, 'Could not create account. Please try again.'));
      }

      const data = (await res.json()) as AuthResponse;
      saveSession(data.token, data.user);
      setToken(data.token);
      setUser(data.user);
      return data.user;
    },
    [],
  );

  const logout = useCallback(() => {
    clearSession();
    setToken(null);
    setUser(null);
  }, []);

  return (
    <AuthContext.Provider value={{ token, user, isCheckingSession, login, signup, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside an AuthProvider.');
  }
  return ctx;
}
