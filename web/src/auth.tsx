import type { FC, ReactNode } from 'react';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api } from './api';
import type { RegisterInput, User } from './types';

interface AuthState {
  user: User | null;
  loading: boolean;
  /** 系统读策略：true = 匿名不能读（默认 false） */
  readRequiresAuth: boolean;
  isAdmin: boolean;
  login: (u: string, p: string) => Promise<void>;
  register: (i: RegisterInput) => Promise<void>;
  logout: () => Promise<void>;
  setReadRequiresAuth: (v: boolean) => void;
}

const Ctx = createContext<AuthState | null>(null);

export const AuthProvider: FC<{ children: ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [readRequiresAuth, setReadRequiresAuth] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.allSettled([api.me(), api.getSettings()])
      .then(([me, settings]) => {
        if (me.status === 'fulfilled') setUser(me.value);
        if (settings.status === 'fulfilled') setReadRequiresAuth(settings.value.readRequiresAuth);
      })
      .finally(() => setLoading(false));
  }, []);

  const login = useCallback(async (u: string, p: string) => {
    const r = await api.login(u, p);
    setUser(r.user);
  }, []);
  const register = useCallback(async (i: RegisterInput) => {
    const r = await api.register(i);
    setUser(r.user);
  }, []);
  const logout = useCallback(async () => {
    await api.logout();
    setUser(null);
  }, []);

  const value = useMemo(() => ({
    user, loading, readRequiresAuth, isAdmin: user?.role === 'admin',
    login, register, logout, setReadRequiresAuth,
  }), [user, loading, readRequiresAuth, login, register, logout]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
};

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth 必须在 AuthProvider 内');
  return v;
}
