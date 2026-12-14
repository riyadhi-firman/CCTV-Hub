import React, { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  Camera,
  Cpu,
  FileText,
  Film,
  HardDrive,
  Download,
  LogOut,
  MemoryStick,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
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
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);

  const unackEventsQuery = useQuery({
    queryKey: ['events', 'unread-count'],
    queryFn: () => apiClient.listEvents(100, false),
    enabled: Boolean(accessToken),
    staleTime: 15_000,
  });

  const systemMetricsQuery = useQuery({
    queryKey: ['system-metrics'],
    queryFn: apiClient.getSystemMetrics,
    enabled: Boolean(accessToken),
    refetchInterval: 5_000,
    staleTime: 4_000,
  });

  const brandingQuery = useQuery({
    queryKey: ['public-settings'],
    queryFn: apiClient.getPublicSettings,
    staleTime: 60_000,
  });
  const appName = brandingQuery.data?.app_name || 'CCTV Hub';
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
        setWsConnected(true);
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
        setWsConnected(false);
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
  const sysMetrics = systemMetricsQuery.data;
  const formatGb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  const metricTone = (pct: number) =>
    pct >= 90 ? 'text-rose-400' : pct >= 75 ? 'text-amber-300' : 'text-slate-200';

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

  const opsItems = [
    { to: '/live', label: 'Live View', icon: Camera },
    { to: '/playback', label: 'Playback', icon: Film },
    { to: '/devices', label: 'Perangkat DVR/NVR', icon: HardDrive },
    { to: '/monitoring', label: 'Monitoring & Event', icon: Activity, count: unackCount },
  ];
  const adminItems =
    user?.role === 'admin'
      ? [
          { to: '/users', label: 'Manajemen User', icon: Users },
          { to: '/audit', label: 'Audit Log', icon: FileText },
          { to: '/settings', label: 'Pengaturan', icon: Settings },
        ]
      : [];
  const navItems = [...opsItems, ...adminItems];

  const activeTitle =
    navItems.find((item) => location.pathname.startsWith(item.to))?.label ?? appName;

  const renderNavLink = (
    item: { to: string; label: string; icon: React.ComponentType<{ className?: string }>; count?: number },
    compact: boolean,
  ) => {
    const Icon = item.icon;
    return (
      <NavLink
        key={item.to}
        to={item.to}
        title={compact ? item.label : undefined}
        onClick={() => setMobileNavOpen(false)}
        className={({ isActive }) =>
          cn(
            'group relative flex items-center justify-between gap-2 px-3 py-2 text-[13px] font-medium transition-colors duration-150 whitespace-nowrap border-l-2',
            compact && 'justify-center px-0',
            isActive
              ? 'border-sky-400 bg-white/[0.05] text-white'
              : 'border-transparent text-slate-400 hover:bg-white/[0.03] hover:text-slate-100',
          )
        }
      >
        <span className={cn('flex items-center gap-2.5 min-w-0', compact && 'justify-center')}>
          <Icon className="h-4 w-4 shrink-0" />
          {!compact && <span className="truncate">{item.label}</span>}
        </span>
        {!compact && typeof item.count === 'number' && item.count > 0 && (
          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-mono tabular-nums text-amber-300 shrink-0">
            {item.count}
          </span>
        )}
      </NavLink>
    );
  };

  const sidebarContent = (compact: boolean) => (
    <div className="flex h-full flex-col bg-[#0E1218] border-r border-white/[0.08]">
      <div
        className={cn(
          'relative flex h-14 items-center justify-center border-b border-white/[0.08]',
          compact ? 'px-2' : 'px-4',
        )}
      >
        <div className="flex items-center justify-center gap-2.5 min-w-0">
          <AppLogo
            logoDataUrl={logoDataUrl}
            appName={appName}
            accentColor={accentColor}
            className={
              compact
                ? 'h-7 w-7'
                : logoDataUrl
                  ? 'h-9 w-auto max-w-[168px]'
                  : 'h-7 w-7'
            }
          />
          {!compact && !logoDataUrl && (
            <span className="text-sm font-bold tracking-tight text-slate-100 truncate">
              {appName}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          className="lg:hidden absolute right-3 rounded p-1 text-slate-400 hover:bg-white/[0.06] hover:text-white"
          aria-label="Tutup navigasi"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto py-3 space-y-4" aria-label="Navigasi Utama">
        <div className="space-y-0.5">
          {!compact && (
            <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500">
              Operasional
            </p>
          )}
          {opsItems.map((item) => renderNavLink(item, compact))}
        </div>

        {adminItems.length > 0 && (
          <div className="space-y-0.5">
            {!compact && (
              <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500">
                Sistem
              </p>
            )}
            {adminItems.map((item) => renderNavLink(item, compact))}
          </div>
        )}

        <div className="pt-2 border-t border-white/[0.06]">
          <a
            href="/downloads/CCTV-Hub-flutter.apk?v=14"
            download="CCTV-Hub-flutter.apk"
            title={compact ? 'Download APK Android' : undefined}
            className={cn(
              'flex items-center gap-2.5 px-3 py-2 text-[13px] font-medium text-slate-400 hover:bg-white/[0.03] hover:text-slate-100 transition-colors border-l-2 border-transparent',
              compact && 'justify-center px-0',
            )}
          >
            <Download className="h-4 w-4 shrink-0" />
            {!compact && <span className="truncate">APK Android</span>}
          </a>
          <a
            href="/downloads/CCTV-Hub-Setup.exe"
            download="CCTV-Hub-Setup.exe"
            title={compact ? 'Download Windows' : undefined}
            className={cn(
              'flex items-center gap-2.5 px-3 py-2 text-[13px] font-medium text-slate-400 hover:bg-white/[0.03] hover:text-slate-100 transition-colors border-l-2 border-transparent',
              compact && 'justify-center px-0',
            )}
          >
            <Download className="h-4 w-4 shrink-0" />
            {!compact && <span className="truncate">Aplikasi Windows</span>}
          </a>
        </div>
      </nav>

      <div className="border-t border-white/[0.08] p-3">
        {!compact && (
          <div className="mb-2.5 px-1">
            <p className="text-xs font-semibold text-slate-100 truncate">
              {user?.display_name ?? 'Pengguna'}
            </p>
            <p className="text-[11px] font-mono text-slate-500 truncate">
              {user?.username} · {ROLE_LABELS[user?.role ?? 'viewer'] ?? user?.role}
            </p>
          </div>
        )}
        <button
          type="button"
          onClick={handleLogout}
          title={compact ? 'Keluar' : undefined}
          className={cn(
            'flex w-full items-center gap-2 rounded border border-white/10 bg-[#090C11] px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-white/[0.06] hover:text-white transition-colors cursor-pointer',
            compact && 'justify-center px-0',
          )}
        >
          <LogOut className="h-3.5 w-3.5 shrink-0" />
          {!compact && <span>Keluar</span>}
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#07090D] text-slate-100 flex">
      {/* Desktop Rail */}
      <aside
        className={cn(
          'hidden lg:block shrink-0 sticky top-0 h-screen transition-[width] duration-150',
          railCollapsed ? 'w-14' : 'w-56',
        )}
      >
        {sidebarContent(railCollapsed)}
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/75"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-60 h-full">{sidebarContent(false)}</aside>
        </div>
      )}

      {/* Main Content Viewport */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-12 border-b border-white/[0.08] bg-[#0B0E14]/95 backdrop-blur-sm px-3 sm:px-5 flex items-center justify-between gap-3 sticky top-0 z-30">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden rounded p-1.5 text-slate-400 hover:bg-white/[0.06] hover:text-white"
              aria-label="Buka navigasi"
            >
              <Menu className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setRailCollapsed((v) => !v)}
              className="hidden lg:inline-flex rounded p-1.5 text-slate-400 hover:bg-white/[0.06] hover:text-white cursor-pointer"
              aria-label={railCollapsed ? 'Perluas sidebar' : 'Perkecil sidebar'}
            >
              {railCollapsed ? (
                <PanelLeftOpen className="h-4 w-4" />
              ) : (
                <PanelLeftClose className="h-4 w-4" />
              )}
            </button>
            <div className="flex items-center gap-2 text-xs sm:text-sm min-w-0">
              {!logoDataUrl && (
                <>
                  <span className="text-slate-500 hidden sm:inline truncate max-w-[140px]">
                    {appName}
                  </span>
                  <span className="text-slate-700 hidden sm:inline" aria-hidden="true">
                    /
                  </span>
                </>
              )}
              <h1 className="font-semibold text-slate-100 truncate">{activeTitle}</h1>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {sysMetrics && (
              <div
                className="inline-flex items-center gap-2.5 rounded border border-white/[0.08] bg-[#0E1218] px-2.5 py-1 text-[11px] font-mono tabular-nums"
                title={`CPU: ${sysMetrics.cpu.percent}% (${sysMetrics.cpu.cores} core) | RAM: ${formatGb(sysMetrics.ram.used_bytes)} / ${formatGb(sysMetrics.ram.total_bytes)} (${sysMetrics.ram.percent}%) | Disk: ${formatGb(sysMetrics.disk.used_bytes)} / ${formatGb(sysMetrics.disk.total_bytes)} (${sysMetrics.disk.percent}%)`}
              >
                <span className="inline-flex items-center gap-1">
                  <Cpu className="h-3 w-3 text-sky-400 shrink-0" />
                  <span className="text-slate-500 hidden md:inline">CPU</span>
                  <span className={metricTone(sysMetrics.cpu.percent)}>
                    {Math.round(sysMetrics.cpu.percent)}%
                  </span>
                </span>
                <span className="text-white/10" aria-hidden="true">|</span>
                <span className="inline-flex items-center gap-1">
                  <MemoryStick className="h-3 w-3 text-violet-400 shrink-0" />
                  <span className="text-slate-500 hidden md:inline">RAM</span>
                  <span className={metricTone(sysMetrics.ram.percent)}>
                    {Math.round(sysMetrics.ram.percent)}%
                  </span>
                </span>
                <span className="text-white/10" aria-hidden="true">|</span>
                <span className="inline-flex items-center gap-1">
                  <HardDrive className="h-3 w-3 text-emerald-400 shrink-0" />
                  <span className="text-slate-500 hidden md:inline">DISK</span>
                  <span className={metricTone(sysMetrics.disk.percent)}>
                    {Math.round(sysMetrics.disk.percent)}%
                  </span>
                </span>
              </div>
            )}
            <div className="inline-flex items-center gap-1.5 rounded border border-white/[0.08] bg-[#0E1218] px-2 py-1 text-[11px] font-mono">
              <span
                className={cn(
                  'h-1.5 w-1.5 rounded-full',
                  wsConnected ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500',
                )}
              />
              <span className={wsConnected ? 'text-emerald-400' : 'text-slate-400'}>
                {wsConnected ? 'WS LIVE' : 'OFFLINE'}
              </span>
            </div>
            {unackCount > 0 && (
              <NavLink
                to="/monitoring"
                className="inline-flex items-center gap-1.5 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] font-mono text-amber-300 hover:bg-amber-500/20"
              >
                <Activity className="h-3 w-3" />
                <span>{unackCount}</span>
              </NavLink>
            )}
          </div>
        </header>

        <main className="flex-1 p-3 sm:p-5 max-w-[1680px] w-full mx-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
