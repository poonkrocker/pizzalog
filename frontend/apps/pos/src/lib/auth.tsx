import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { ApiError, createApi, type User } from '@pizzalog/shared';
import { config } from './config';
import {
  CapacitorTokenStorage,
  clearCachedUser,
  getCachedUser,
  saveCachedUser,
} from './storage';

const storage = new CapacitorTokenStorage();

let unauthorizedHandler: (() => void) | null = null;

const api = createApi({
  baseUrl: config.getApiUrl,
  getToken: () => storage.get(),
  onUnauthorized: () => {
    void storage.clear();
    void clearCachedUser();
    unauthorizedHandler?.();
  },
});

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  sessionExpired: boolean;
  login: (email: string, password: string) => Promise<void>;
  switchOperatorSession: (token: string, nextUser: User) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);

  useEffect(() => {
    unauthorizedHandler = () => {
      setUser(null);
      setSessionExpired(true);
    };
    return () => {
      unauthorizedHandler = null;
    };
  }, []);

  useEffect(() => {
    let active = true;
    void storage.get().then(async (token) => {
      if (!token) {
        if (active) setLoading(false);
        return;
      }
      try {
        const r = await api.auth.me();
        await saveCachedUser(r.user);
        if (active) {
          setUser(r.user);
          setSessionExpired(false);
        }
      } catch (err) {
        const isAuthFailure = err instanceof ApiError && (err.status === 401 || err.status === 403);
        if (isAuthFailure) {
          await storage.clear();
          await clearCachedUser();
          if (active) {
            setUser(null);
            setSessionExpired(true);
          }
        } else {
          // Error de red / modo offline o falla transitoria del servidor: conservar sesión local
          const cached = await getCachedUser();
          if (active) {
            if (cached) {
              setUser(cached);
            } else {
              setUser(null);
            }
          }
        }
      } finally {
        if (active) setLoading(false);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  async function login(email: string, password: string) {
    const r = await api.auth.login(email, password, 'pos');
    await storage.set(r.token);
    await saveCachedUser(r.user);
    setSessionExpired(false);
    setUser(r.user);
  }

  async function switchOperatorSession(token: string, nextUser: User) {
    await storage.set(token);
    await saveCachedUser(nextUser);
    setSessionExpired(false);
    setUser(nextUser);
  }

  async function logout() {
    await storage.clear();
    await clearCachedUser();
    setSessionExpired(false);
    setUser(null);
  }

  const value = useMemo<AuthContextValue>(
    () => ({ user, loading, sessionExpired, login, switchOperatorSession, logout }),
    [user, loading, sessionExpired],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth debe usarse dentro de AuthProvider');
  }
  return ctx;
}

export function useApi() {
  return api;
}
