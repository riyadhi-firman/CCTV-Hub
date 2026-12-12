import React, { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { apiClient } from '@/src/api/client';
import { AppShell } from '@/src/components/AppShell';
import { AuditPage } from '@/src/pages/AuditPage';
import { DevicesPage } from '@/src/pages/DevicesPage';
import { LiveViewPage } from '@/src/pages/LiveViewPage';
import { LoginPage } from '@/src/pages/LoginPage';
import { MonitoringPage } from '@/src/pages/MonitoringPage';
import { PlaybackPage } from '@/src/pages/PlaybackPage';
import { SettingsPage } from '@/src/pages/SettingsPage';
import { UsersPage } from '@/src/pages/UsersPage';
import { useAuthStore } from '@/src/store/authStore';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function BrandingTitleSync() {
  const brandingQuery = useQuery({
    queryKey: ['public-settings'],
    queryFn: apiClient.getPublicSettings,
    staleTime: 60_000,
  });

  useEffect(() => {
    const appName = brandingQuery.data?.app_name?.trim();
    if (appName) {
      document.title = `${appName} — Monitoring & Manajemen DVR/NVR`;
    }
  }, [brandingQuery.data?.app_name]);

  useEffect(() => {
    const logoUrl = brandingQuery.data?.logo_data_url?.trim() || null;
    const existing = document.getElementById('app-dynamic-favicon') as HTMLLinkElement | null;

    if (!logoUrl) {
      existing?.remove();
      return;
    }

    const isSafeLogo =
      /^https?:\/\//i.test(logoUrl) ||
      /^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);base64,/i.test(logoUrl);
    if (!isSafeLogo) return;

    if (existing) {
      existing.href = logoUrl;
    } else {
      const link = document.createElement('link');
      link.id = 'app-dynamic-favicon';
      link.rel = 'icon';
      link.href = logoUrl;
      document.head.appendChild(link);
    }
  }, [brandingQuery.data?.logo_data_url]);

  return null;
}

function RequireAuth({ children }: { children: React.ReactNode }) {
  const accessToken = useAuthStore((s) => s.accessToken);
  if (!accessToken) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

function RequireAdmin({ children }: { children: React.ReactNode }) {
  const user = useAuthStore((s) => s.user);
  if (user?.role !== 'admin') {
    return <Navigate to="/devices" replace />;
  }
  return <>{children}</>;
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrandingTitleSync />
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/"
            element={
              <RequireAuth>
                <AppShell />
              </RequireAuth>
            }
          >
            <Route index element={<Navigate to="/devices" replace />} />
            <Route path="devices" element={<DevicesPage />} />
            <Route path="live" element={<LiveViewPage />} />
            <Route path="playback" element={<PlaybackPage />} />
            <Route path="monitoring" element={<MonitoringPage />} />
            <Route
              path="users"
              element={
                <RequireAdmin>
                  <UsersPage />
                </RequireAdmin>
              }
            />
            <Route
              path="audit"
              element={
                <RequireAdmin>
                  <AuditPage />
                </RequireAdmin>
              }
            />
            <Route
              path="settings"
              element={
                <RequireAdmin>
                  <SettingsPage />
                </RequireAdmin>
              }
            />
          </Route>
          <Route path="*" element={<Navigate to="/devices" replace />} />
        </Routes>
      </BrowserRouter>
      <Toaster theme="dark" position="bottom-right" richColors />
    </QueryClientProvider>
  );
}
