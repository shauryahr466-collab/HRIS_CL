import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from './api';

export interface User {
  id: number;
  username: string;
  fullName: string;
  roleName: string;
  roleId: number;
  isSuperAdmin: boolean;
  dataScope: string;
  employeeId: number | null;
  mustChangePassword: boolean;
  permissions: string[];
  modules: string[];
}

interface AuthState {
  user: User | null;
  loading: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  has: (moduleKey: string, action?: string) => boolean;
  canSeeModule: (moduleKey: string) => boolean;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const res = await api.get<{ user: User }>('/auth/me');
      setUser(res.user);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) console.error(err);
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const onExpired = () => setUser(null);
    window.addEventListener('auth:expired', onExpired);
    return () => window.removeEventListener('auth:expired', onExpired);
  }, [refresh]);

  const login = useCallback(async (username: string, password: string) => {
    const res = await api.post<{ user: User }>('/auth/login', { username, password });
    setUser(res.user);
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } finally {
      setUser(null);
    }
  }, []);

  const has = useCallback(
    (moduleKey: string, action = 'view') => {
      if (!user) return false;
      if (user.isSuperAdmin) return true;
      return user.permissions.includes(`${moduleKey}:${action}`);
    },
    [user],
  );

  const canSeeModule = useCallback(
    (moduleKey: string) => {
      if (!user) return false;
      if (user.isSuperAdmin) return true;
      return user.modules.includes(moduleKey);
    },
    [user],
  );

  const value = useMemo<AuthState>(
    () => ({ user, loading, login, logout, refresh, has, canSeeModule }),
    [user, loading, login, logout, refresh, has, canSeeModule],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
