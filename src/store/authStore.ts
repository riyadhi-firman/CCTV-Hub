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

// Keep tokens strictly in React/Zustand memory (never localStorage or sessionStorage)
export const useAuthStore = create<AuthState>((set) => ({
  accessToken: null,
  refreshToken: null,
  user: null,
  setSession: (auth) =>
    set({
      accessToken: auth.access_token,
      refreshToken: auth.refresh_token,
      user: auth.user,
    }),
  setUser: (user) => set({ user }),
  clearSession: () =>
    set({
      accessToken: null,
      refreshToken: null,
      user: null,
    }),
}));
