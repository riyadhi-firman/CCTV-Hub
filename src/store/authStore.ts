import { create } from 'zustand';
import type { AuthTokenResponse, UserPublic } from '@/src/api/schema';

interface AuthState {
  accessToken: string | null;
  refreshToken: string | null;
  user: UserPublic | null;
  setSession: (auth: AuthTokenResponse) => void;
  setUser: (user: UserPublic) => void;
  clearSession: () => void;
}

const AUTH_STORAGE_KEY = 'cctvhub_auth_session';

function loadSession(): Pick<AuthState, 'accessToken' | 'refreshToken' | 'user'> {
  try {
    const saved = JSON.parse(window.localStorage.getItem(AUTH_STORAGE_KEY) ?? 'null');
    return {
      accessToken: saved?.accessToken ?? null,
      refreshToken: saved?.refreshToken ?? null,
      user: saved?.user ?? null,
    };
  } catch {
    return { accessToken: null, refreshToken: null, user: null };
  }
}

function saveSession(session: Pick<AuthState, 'accessToken' | 'refreshToken' | 'user'>): void {
  try { window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session)); } catch { /* storage unavailable */ }
}

const initialSession = typeof window === 'undefined'
  ? { accessToken: null, refreshToken: null, user: null }
  : loadSession();

export const useAuthStore = create<AuthState>((set) => ({
  ...initialSession,
  setSession: (auth) => {
    const session = { accessToken: auth.access_token, refreshToken: auth.refresh_token, user: auth.user };
    saveSession(session);
    set(session);
  },
  setUser: (user) => {
    const session = { ...useAuthStore.getState(), user };
    saveSession(session);
    set({ user });
  },
  clearSession: () => {
    try { window.localStorage.removeItem(AUTH_STORAGE_KEY); } catch { /* storage unavailable */ }
    set({ accessToken: null, refreshToken: null, user: null });
  },
}));
