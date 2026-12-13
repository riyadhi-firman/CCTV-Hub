import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Info,
  RefreshCw,
  ShieldAlert,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '@/src/api/client';
import type { DeviceEventPublic, DeviceStatus } from '@/src/api/schema';
import { cn, formatDateTime } from '@/src/lib/utils';
import { useAuthStore } from '@/src/store/authStore';

const EVENT_TYPE_LABELS: Record<string, string> = {
  device_online: 'Perangkat Online',
  device_offline: 'Perangkat Offline',
  video_loss: 'Video Loss',
  motion: 'Deteksi Gerakan',
  hdd_error: 'Gangguan HDD',
};

function renderDeviceStatus(status: DeviceStatus) {
  switch (status) {
    case 'online':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400">
          <Wifi className="h-3.5 w-3.5 shrink-0" />
          Online
        </span>
      );
    case 'offline':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-400">
          <WifiOff className="h-3.5 w-3.5 shrink-0" />
          Offline
        </span>
      );
    case 'auth_error':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-400">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
          Gagal Autentikasi
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400">
          <Clock className="h-3.5 w-3.5 shrink-0" />
          Menunggu Uji
        </span>
      );
  }
}

function renderEventSeverity(severity: DeviceEventPublic['severity']) {
  if (severity === 'critical') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-400">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        Kritis
      </span>
    );
  }
  if (severity === 'warning') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-400">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        Peringatan
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-400">
      <Info className="h-3.5 w-3.5 shrink-0" />
      Info
    </span>
  );
}

export function MonitoringPage() {
  const queryClient = useQueryClient();
  const userRole = useAuthStore((s) => s.user?.role ?? 'viewer');
  const canOperate = userRole === 'admin' || userRole === 'operator';

  const devicesQuery = useQuery({
    queryKey: ['devices'],
    queryFn: () => apiClient.listDevices(),
  });

  const eventsQuery = useQuery({
    queryKey: ['events'],
    queryFn: () => apiClient.listEvents(100),
  });

  const checkNowMutation = useMutation({
    mutationFn: () => apiClient.triggerHealthCheckNow(),
    onSuccess: (summary) => {
      void queryClient.invalidateQueries({ queryKey: ['devices'] });
      void queryClient.invalidateQueries({ queryKey: ['events'] });
      void queryClient.invalidateQueries({ queryKey: ['live-channels'] });
      toast.success(
        `Pemeriksaan selesai: ${summary.online_count} online, ${summary.offline_count} offline (${summary.checked_devices} perangkat)`,
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Gagal menjalankan pemeriksaan kesehatan');
    },
  });

  const ackMutation = useMutation({
    mutationFn: (id: string) => apiClient.acknowledgeEvent(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['events'] });
      toast.success('Event ditandai selesai');
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Gagal menandai event');
    },
  });

  const devices = devicesQuery.data ?? [];
  const events = eventsQuery.data ?? [];

  const onlineCount = devices.filter((d) => d.status === 'online').length;
  const issueCount = devices.filter(
    (d) => d.status === 'offline' || d.status === 'auth_error',
  ).length;
  const unackCount = events.filter((e) => !e.acknowledged).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-100 tracking-tight">
            Monitoring &amp; Event Realtime
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Pantau kesehatan berkala DVR/NVR, status konektivitas, serta peringatan video loss,
            motion, dan HDD secara langsung.
          </p>
        </div>

        {canOperate && (
          <button
            type="button"
            disabled={checkNowMutation.isPending}
            onClick={() => checkNowMutation.mutate()}
            className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-60 transition-colors cursor-pointer shrink-0"
          >
            <RefreshCw
              className={cn('h-4 w-4', checkNowMutation.isPending && 'animate-spin')}
            />
            <span>
              {checkNowMutation.isPending ? 'Memeriksa...' : 'Jalankan Health Check Sekarang'}
            </span>
          </button>
        )}
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded border border-white/[0.08] bg-[#0E1218] p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Perangkat Online</span>
            <Wifi className="h-4 w-4 text-emerald-400" />
          </div>
          <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-emerald-400">
            {onlineCount}
            <span className="text-sm font-normal text-slate-500 ml-1.5">/ {devices.length}</span>
          </p>
        </div>

        <div className="rounded border border-white/[0.08] bg-[#0E1218] p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Offline / Auth Error</span>
            <WifiOff className="h-4 w-4 text-red-400" />
          </div>
          <p
            className={cn(
              'mt-2 text-2xl font-semibold font-mono tabular-nums',
              issueCount > 0 ? 'text-red-400' : 'text-slate-200',
            )}
          >
            {issueCount}
          </p>
        </div>

        <div className="rounded border border-white/[0.08] bg-[#0E1218] p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Event Belum Diakui</span>
            <Activity className="h-4 w-4 text-amber-400" />
          </div>
          <p
            className={cn(
              'mt-2 text-2xl font-semibold font-mono tabular-nums',
              unackCount > 0 ? 'text-amber-400' : 'text-slate-200',
            )}
          >
            {unackCount}
          </p>
        </div>
      </div>

      {/* Device Health Status Table */}
      <section className="rounded border border-white/[0.08] bg-[#0E1218] overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/[0.08] bg-[#0B0E14]">
          <h3 className="text-sm font-semibold text-slate-200">Status Kesehatan DVR/NVR</h3>
          <span className="text-xs font-mono tabular-nums text-slate-400">
            {devices.length} perangkat
          </span>
        </div>

        {devicesQuery.isLoading ? (
          <div className="p-6 text-sm text-slate-400">Memuat status perangkat...</div>
        ) : devices.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">
            Belum ada perangkat DVR/NVR terdaftar untuk dipantau.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-xs font-medium text-slate-400 bg-[#0E1319]/60">
                  <th className="py-2.5 px-4">Perangkat</th>
                  <th className="py-2.5 px-4">Alamat</th>
                  <th className="py-2.5 px-4">Protokol</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">Terakhir Terlihat</th>
                  <th className="py-2.5 px-4">Catatan Gangguan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-sm">
                {devices.map((dev) => (
                  <tr key={dev.id} className="hover:bg-slate-800/30 transition-colors">
                    <td className="py-3 px-4 font-medium text-slate-100 whitespace-nowrap">
                      {dev.name}
                    </td>
                    <td className="py-3 px-4 text-xs font-mono tabular-nums text-slate-300 whitespace-nowrap">
                      {dev.host}:{dev.port}
                    </td>
                    <td className="py-3 px-4 text-xs font-mono uppercase text-slate-400 whitespace-nowrap">
                      {dev.protocol}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">{renderDeviceStatus(dev.status)}</td>
                    <td className="py-3 px-4 text-xs font-mono tabular-nums text-slate-400 whitespace-nowrap">
                      {dev.last_seen_at ? formatDateTime(dev.last_seen_at) : '-'}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-400 max-w-md truncate">
                      {dev.last_error || '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Realtime Events Table */}
      <section className="rounded border border-white/[0.08] bg-[#0E1218] overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/[0.08] bg-[#0B0E14]">
          <h3 className="text-sm font-semibold text-slate-200">Log Event &amp; Peringatan</h3>
          <span className="text-xs font-mono tabular-nums text-slate-400">
            {events.length} event terbaru
          </span>
        </div>

        {eventsQuery.isLoading ? (
          <div className="p-6 text-sm text-slate-400">Memuat event monitoring...</div>
        ) : events.length === 0 ? (
          <div className="p-10 text-center">
            <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-500/70 mb-2" />
            <p className="text-sm text-slate-300">Tidak ada event gangguan tercatat</p>
            <p className="text-xs text-slate-500 mt-1">
              Peringatan offline, video loss, motion, atau HDD error akan muncul otomatis di sini.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-xs font-medium text-slate-400 bg-[#0E1319]/60">
                  <th className="py-2.5 px-4">Waktu</th>
                  <th className="py-2.5 px-4">Perangkat</th>
                  <th className="py-2.5 px-4">Jenis Event</th>
                  <th className="py-2.5 px-4">Tingkat</th>
                  <th className="py-2.5 px-4">Pesan</th>
                  <th className="py-2.5 px-4 text-right">Tindakan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-sm">
                {events.map((evt) => (
                  <tr
                    key={evt.id}
                    className={cn(
                      'transition-colors',
                      evt.acknowledged ? 'opacity-65' : 'hover:bg-slate-800/30',
                    )}
                  >
                    <td className="py-3 px-4 text-xs font-mono tabular-nums text-slate-400 whitespace-nowrap">
                      {formatDateTime(evt.occurred_at)}
                    </td>
                    <td className="py-3 px-4 font-medium text-slate-200 whitespace-nowrap">
                      {evt.device_name}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-300 whitespace-nowrap">
                      {EVENT_TYPE_LABELS[evt.event_type] ?? evt.event_type}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      {renderEventSeverity(evt.severity)}
                    </td>
                    <td className="py-3 px-4 text-sm text-slate-300">{evt.message}</td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      {evt.acknowledged ? (
                        <span className="inline-flex items-center gap-1 text-xs text-emerald-400">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Selesai
                        </span>
                      ) : canOperate ? (
                        <button
                          type="button"
                          disabled={ackMutation.isPending}
                          onClick={() => ackMutation.mutate(evt.id)}
                          className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-800 cursor-pointer disabled:opacity-60"
                        >
                          Tandai Selesai
                        </button>
                      ) : (
                        <span className="text-xs text-slate-500">Menunggu</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
