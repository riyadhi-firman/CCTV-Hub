import React, { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  Camera,
  FileText,
  Film,
  HardDrive,
  Download,
  LogOut,
  Menu,
  Settings,
  Users,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient, resolveWsUrl } from '@/src/api/client';
import type { DeviceEventPublic } from '@/src/api/schema';
import { AppLogo } from '@/src/components/AppLogo';
import { useAuthStore } from '@/src/store/authStore';
import { cn } from '@/src/lib/utils';

const ROLE_LABELS: Record<string, string> = {
  admin: 'Administrator',
  operator: 'Operator',
  viewer: 'Viewer',
};

export function AppShell() {
  const user = useAuthStore((s) => s.user);
  const accessToken = useAuthStore((s) => s.accessToken);
  const clearSession = useAuthStore((s) => s.clearSession);
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const unackEventsQuery = useQuery({
    queryKey: ['events', 'unread-count'],
    queryFn: () => apiClient.listEvents(100, false),
    enabled: Boolean(accessToken),
    staleTime: 15_000,
  });

  const brandingQuery = useQuery({
    queryKey: ['public-settings'],
    queryFn: apiClient.getPublicSettings,
    staleTime: 60_000,
  });
  const appName = brandingQuery.data?.app_name || 'CCTV Hub';
  const appSubtitle =
    brandingQuery.data?.app_subtitle || 'Arsitektur Viewer-Only · Rekaman tersimpan di DVR/NVR';
  const logoDataUrl = brandingQuery.data?.logo_data_url ?? null;
  const accentColor = brandingQuery.data?.accent_color || '#3B82F6';

  useEffect(() => {
    if (!accessToken) return;
    let cancelled = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const connect = () => {
      if (cancelled) return;
      const url = resolveWsUrl(`/api/v1/events/ws?token=${encodeURIComponent(accessToken)}`);
      try {
        ws = new WebSocket(url);
      } catch {
        return;
      }

      ws.onopen = () => {
        attempt = 0;
      };

      ws.onmessage = (msg) => {
        try {
          const evt = JSON.parse(String(msg.data)) as DeviceEventPublic;
          void queryClient.invalidateQueries({ queryKey: ['events'] });
          void queryClient.invalidateQueries({ queryKey: ['devices'] });
          void queryClient.invalidateQueries({ queryKey: ['live-channels'] });

          const title = `${evt.device_name}: ${evt.message}`;
          if (evt.severity === 'critical') toast.error(title);
          else if (evt.severity === 'warning') toast.warning(title);
          else toast.info(title);
        } catch {
          // ignore malformed event frames
        }
      };

      ws.onclose = () => {
        if (cancelled) return;
        const delayMs = Math.min(30_000, 1500 * Math.pow(2, attempt));
        attempt = Math.min(attempt + 1, 4);
        reconnectTimer = setTimeout(connect, delayMs);
      };
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
    };
  }, [accessToken, queryClient]);

  const unackCount = unackEventsQuery.data?.length ?? 0;

  const handleLogout = async () => {
    try {
      await apiClient.logout();
    } catch {
      // Clear local session regardless of network outcome
    } finally {
      clearSession();
      navigate('/login', { replace: true });
    }
  };

  const navItems = [
    { to: '/devices', label: 'Perangkat DVR/NVR', icon: HardDrive },
    { to: '/live', label: 'Live View', icon: Camera },
    { to: '/playback', label: 'Playback Rekaman', icon: Film },
    { to: '/monitoring', label: 'Monitoring & Event', icon: Activity, count: unackCount },
    ...(user?.role === 'admin'
      ? [
          { to: '/users', label: 'Manajemen User', icon: Users },
          { to: '/audit', label: 'Audit Log', icon: FileText },
          { to: '/settings', label: 'Pengaturan Aplikasi', icon: Settings },
        ]
      : []),
  ];

  const activeTitle =
    navItems.find((item) => location.pathname.startsWith(item.to))?.label ?? appName;

  const sidebarContent = (
    <div className="flex h-full flex-col bg-[#11161D] border-r border-slate-800/80">
      <div className="flex h-16 items-center justify-between px-5 border-b border-slate-800/80">
        <div className="flex items-center gap-2.5 min-w-0">
          <AppLogo logoDataUrl={logoDataUrl} appName={appName} accentColor={accentColor} />
          <span className="text-base font-bold tracking-tight text-slate-100 truncate">
            {appName}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          className="lg:hidden rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          aria-label="Tutup navigasi"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <nav className="flex-1 space-y-1 px-3 py-4" aria-label="Navigasi Utama">
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              onClick={() => setMobileNavOpen(false)}
              className={({ isActive }) =>
                cn(
                  'flex items-center justify-between gap-2 rounded-md px-3 py-2.5 text-sm font-medium transition-colors duration-150 whitespace-nowrap',
                  isActive
                    ? 'bg-blue-600/15 text-blue-400'
                    : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-100',
                )
              }
            >
              <span className="flex items-center gap-3 min-w-0">
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </span>
              {typeof item.count === 'number' && item.count > 0 && (
                <span className="text-xs font-mono tabular-nums text-amber-400 shrink-0">
                  {item.count}
                </span>
              )}
            </NavLink>
          );
        })}
        <a
          href="/downloads/CCTV-Hub-flutter.apk"
          download
          className="flex items-center gap-3 rounded-md px-3 py-2.5 text-sm font-medium text-slate-400 hover:bg-slate-800/60 hover:text-slate-100 transition-colors"
        >
          <Download className="h-4 w-4 shrink-0" />
          <span>Download APK Android</span>
        </a>
      </nav>

      <div className="border-t border-slate-800/80 p-4">
        <div className="mb-3">
          <p className="text-sm font-medium text-slate-100 truncate">
            {user?.display_name ?? 'Pengguna'}
          </p>
          <p className="text-xs text-slate-400 truncate">
            {user?.username} <span aria-hidden="true">·</span>{' '}
            {ROLE_LABELS[user?.role ?? 'viewer'] ?? user?.role}
          </p>
        </div>
        <button
          type="button"
          onClick={handleLogout}
          className="flex w-full items-center gap-2 rounded-md border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition-colors cursor-pointer"
        >
          <LogOut className="h-3.5 w-3.5 shrink-0" />
          <span>Keluar</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#0B0F14] text-slate-100 flex">
      {/* Desktop Sidebar (240px) */}
      <aside className="hidden lg:block w-60 shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/70"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-64 h-full">{sidebarContent}</aside>
        </div>
      )}

      {/* Main Content Viewport */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 border-b border-slate-800/80 bg-[#0B0F14]/95 px-4 sm:px-8 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden rounded-md p-2 text-slate-400 hover:bg-slate-800 hover:text-white"
              aria-label="Buka navigasi"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-500 hidden sm:inline truncate max-w-[160px]">
                {appName}
              </span>
              <span className="text-slate-600 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <h1 className="font-semibold text-slate-100 truncate">{activeTitle}</h1>
            </div>
          </div>

          <div className="text-xs text-slate-400 hidden md:block truncate max-w-md">
            {appSubtitle}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-[1440px] w-full mx-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
