import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Clock,
  HardDrive,
  ShieldCheck,
  WifiOff,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '@/src/api/client';
import type { DevicePublic, DeviceStatus } from '@/src/api/schema';
import { AddDeviceWizardDialog } from '@/src/components/AddDeviceWizardDialog';
import { DeviceChannelsDialog } from '@/src/components/DeviceChannelsDialog';
import { DeviceFormDialog } from '@/src/components/DeviceFormDialog';
import { ResyncDeviceDialog } from '@/src/components/ResyncDeviceDialog';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
} from '@/src/components/ui/primitives';
import { useAuthStore } from '@/src/store/authStore';
import { formatDateTime } from '@/src/lib/utils';

const PROTOCOL_LABELS: Record<string, string> = {
  auto: 'Auto',
  onvif: 'ONVIF',
  isapi: 'Hikvision ISAPI',
  dahua: 'Dahua API',
  rtsp: 'RTSP Generik',
};

function DeviceStatusText({ status }: { status: DeviceStatus }) {
  switch (status) {
    case 'online':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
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
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          Auth Error
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400">
          <Clock className="h-3.5 w-3.5 shrink-0" />
          Belum Diuji
        </span>
      );
  }
}

export function DevicesPage() {
  const user = useAuthStore((s) => s.user);
  const canManage = user?.role === 'admin' || user?.role === 'operator';
  const queryClient = useQueryClient();

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | DeviceStatus>('all');
  const [wizardOpen, setWizardOpen] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [editingDevice, setEditingDevice] = useState<DevicePublic | null>(null);
  const [deletingDevice, setDeletingDevice] = useState<DevicePublic | null>(null);
  const [channelsDevice, setChannelsDevice] = useState<DevicePublic | null>(null);
  const [resyncDevice, setResyncDevice] = useState<DevicePublic | null>(null);

  const devicesQuery = useQuery({
    queryKey: ['devices'],
    queryFn: () => apiClient.listDevices(),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiClient.deleteDevice(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['devices'] });
      queryClient.invalidateQueries({ queryKey: ['audit-logs'] });
      toast.success('Perangkat DVR/NVR dihapus');
      setDeletingDevice(null);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Gagal menghapus perangkat');
    },
  });

  const filteredDevices = useMemo(() => {
    const list = devicesQuery.data ?? [];
    const q = search.trim().toLowerCase();
    return list.filter((d) => {
      if (statusFilter !== 'all' && d.status !== statusFilter) return false;
      if (!q) return true;
      return (
        d.name.toLowerCase().includes(q) ||
        d.host.toLowerCase().includes(q) ||
        (d.brand ?? '').toLowerCase().includes(q)
      );
    });
  }, [devicesQuery.data, search, statusFilter]);

  const counts = useMemo(() => {
    const list = devicesQuery.data ?? [];
    return {
      total: list.length,
      online: list.filter((d) => d.status === 'online').length,
      channels: list.reduce((sum, d) => sum + d.channel_count, 0),
    };
  }, [devicesQuery.data]);

  return (
    <div className="space-y-6">
      {/* Header & Primary Action */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-100 tracking-tight">
            Inventaris DVR / NVR
          </h2>
          <p className="mt-1 text-sm text-slate-400 tabular-nums">
            {counts.total} perangkat terdaftar <span aria-hidden="true">·</span> {counts.online}{' '}
            online <span aria-hidden="true">·</span> {counts.channels} channel kamera
          </p>
        </div>

        {canManage && (
          <Button onClick={() => setWizardOpen(true)}>
            <Plus className="h-4 w-4" />
            <span>Tambah DVR / NVR</span>
          </Button>
        )}
      </div>

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Ringkasan dashboard">
        <div className="rounded border border-white/[0.08] bg-[#0E1218] p-4 sm:p-5">
          <div className="flex items-center justify-between text-slate-400"><span className="text-xs font-medium">Total DVR/NVR</span><HardDrive className="h-4 w-4" /></div>
          <div className="mt-3 text-2xl font-bold font-mono text-slate-100 tabular-nums">{counts.total}</div>
          <div className="mt-1 text-xs text-slate-500">Perangkat terdaftar</div>
        </div>
        <div className="rounded border border-emerald-500/25 bg-emerald-950/20 p-4 sm:p-5">
          <div className="flex items-center justify-between text-emerald-400"><span className="text-xs font-medium">Online</span><CheckCircle2 className="h-4 w-4" /></div>
          <div className="mt-3 text-2xl font-bold font-mono text-emerald-300 tabular-nums">{counts.online}</div>
          <div className="mt-1 text-xs text-slate-500">Koneksi aktif</div>
        </div>
        <div className="rounded border border-white/[0.08] bg-[#0E1218] p-4 sm:p-5">
          <div className="flex items-center justify-between text-sky-400"><span className="text-xs font-medium">Channel Kamera</span><Camera className="h-4 w-4" /></div>
          <div className="mt-3 text-2xl font-bold font-mono text-slate-100 tabular-nums">{counts.channels}</div>
          <div className="mt-1 text-xs text-slate-500">Channel terdeteksi</div>
        </div>
        <div className="rounded border border-white/[0.08] bg-[#0E1218] p-4 sm:p-5">
          <div className="flex items-center justify-between text-slate-400"><span className="text-xs font-medium">Perlu Perhatian</span><ShieldCheck className="h-4 w-4" /></div>
          <div className="mt-3 text-2xl font-bold font-mono text-amber-300 tabular-nums">{Math.max(0, counts.total - counts.online)}</div>
          <div className="mt-1 text-xs text-slate-500">Offline atau belum diuji</div>
        </div>
      </section>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari nama perangkat, IP host, atau merek..."
            className="pl-9 bg-[#0E1218]"
          />
        </div>

        <div className="flex items-center gap-1 rounded border border-white/[0.08] bg-[#0E1218] p-1">
          {(
            [
              { id: 'all', label: 'Semua' },
              { id: 'online', label: 'Online' },
              { id: 'pending', label: 'Belum Diuji' },
              { id: 'offline', label: 'Offline' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                statusFilter === tab.id
                  ? 'bg-slate-800 text-slate-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Devices Table */}
      <div className="rounded border border-white/[0.08] bg-[#0E1218] overflow-hidden">
        {devicesQuery.isLoading ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3].map((row) => (
              <div key={row} className="h-11 rounded bg-slate-800/50 animate-pulse" />
            ))}
          </div>
        ) : devicesQuery.isError ? (
          <div className="p-8 text-center">
            <p className="text-sm text-red-400">
              Gagal memuat daftar perangkat. Silakan coba lagi.
            </p>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => devicesQuery.refetch()}
            >
              Muat Ulang
            </Button>
          </div>
        ) : filteredDevices.length === 0 ? (
          <div className="p-12 text-center">
            <HardDrive className="mx-auto h-9 w-9 text-slate-600 mb-3" />
            <h3 className="text-sm font-semibold text-slate-200">
              {search || statusFilter !== 'all'
                ? 'Tidak ada perangkat yang cocok dengan filter'
                : 'Belum ada perangkat DVR/NVR terdaftar'}
            </h3>
            <p className="mt-1 text-sm text-slate-400 max-w-md mx-auto">
              Gunakan Wizard Tambah DVR/NVR untuk memindai jaringan ONVIF, menguji koneksi, dan
              mendeteksi seluruh channel kamera secara otomatis.
            </p>
            {canManage && !search && statusFilter === 'all' && (
              <Button className="mt-5" onClick={() => setWizardOpen(true)}>
                <Plus className="h-4 w-4" />
                <span>Tambah DVR / NVR Pertama</span>
              </Button>
            )}
          </div>
        ) : (
          <>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-xs font-medium text-slate-400 bg-[#0E1319]">
                  <th className="py-3 px-4">Perangkat</th>
                  <th className="py-3 px-4">Host & Port</th>
                  <th className="py-3 px-4">Protokol</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Channel</th>
                  <th className="py-3 px-4">Diperbarui</th>
                  <th className="py-3 px-4 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-sm">
                {filteredDevices.map((device) => (
                  <tr key={device.id} className="hover:bg-slate-800/30 transition-colors">
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-100">{device.name}</div>
                      <div className="text-xs text-slate-400">
                        {device.brand || 'Merek belum terdeteksi'}{' '}
                        {device.model ? `· ${device.model}` : ''} <span aria-hidden="true">·</span>{' '}
                        User: {device.username}
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-300 tabular-nums whitespace-nowrap">
                      {device.host}:{device.port}
                      <div className="text-[11px] text-slate-500">RTSP {device.rtsp_port}</div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-300 whitespace-nowrap">
                      {PROTOCOL_LABELS[device.protocol] ?? device.protocol}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <DeviceStatusText status={device.status} />
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs text-slate-300 tabular-nums">
                      {device.channel_count}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-400 tabular-nums whitespace-nowrap">
                      {formatDateTime(device.updated_at)}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setChannelsDevice(device)}
                        >
                          <Camera className="h-3.5 w-3.5 text-slate-300" />
                          <span>Channel</span>
                        </Button>
                        {canManage && (
                          <>
                            <Button
                              variant="ghost"
                              size="icon"
                              title="Sinkronisasi Ulang Channel"
                              aria-label={`Sinkronisasi ${device.name}`}
                              onClick={() => setResyncDevice(device)}
                            >
                              <RefreshCw className="h-4 w-4 text-blue-400" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={`Edit ${device.name}`}
                              onClick={() => {
                                setEditingDevice(device);
                                setEditDialogOpen(true);
                              }}
                            >
                              <Pencil className="h-4 w-4 text-slate-400" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={`Hapus ${device.name}`}
                              onClick={() => setDeletingDevice(device)}
                            >
                              <Trash2 className="h-4 w-4 text-red-400" />
                            </Button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="space-y-3 p-3 md:hidden">
            {filteredDevices.map((device) => (
              <article key={device.id} className="rounded-lg border border-slate-800 bg-[#0E1319] p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="truncate font-semibold text-slate-100">{device.name}</h3>
                    <p className="mt-1 truncate text-xs text-slate-400">{device.brand || 'Merek belum terdeteksi'}{device.model ? ` · ${device.model}` : ''}</p>
                  </div>
                  <DeviceStatusText status={device.status} />
                </div>
                <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
                  <div><span className="text-slate-500">Host</span><div className="mt-1 font-mono text-slate-300">{device.host}:{device.port}</div></div>
                  <div><span className="text-slate-500">Channel</span><div className="mt-1 font-mono text-slate-300">{device.channel_count}</div></div>
                  <div><span className="text-slate-500">Protokol</span><div className="mt-1 text-slate-300">{PROTOCOL_LABELS[device.protocol] ?? device.protocol}</div></div>
                  <div><span className="text-slate-500">Diperbarui</span><div className="mt-1 text-slate-300">{formatDateTime(device.updated_at)}</div></div>
                </div>
                <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-800 pt-3">
                  <Button variant="outline" size="sm" onClick={() => setChannelsDevice(device)}><Camera className="h-3.5 w-3.5" />Channel</Button>
                  {canManage && <>
                    <Button variant="ghost" size="icon" title="Sinkronisasi Ulang Channel" aria-label={`Sinkronisasi ${device.name}`} onClick={() => setResyncDevice(device)}><RefreshCw className="h-4 w-4 text-blue-400" /></Button>
                    <Button variant="ghost" size="icon" aria-label={`Edit ${device.name}`} onClick={() => { setEditingDevice(device); setEditDialogOpen(true); }}><Pencil className="h-4 w-4 text-slate-400" /></Button>
                    <Button variant="ghost" size="icon" aria-label={`Hapus ${device.name}`} onClick={() => setDeletingDevice(device)}><Trash2 className="h-4 w-4 text-red-400" /></Button>
                  </>}
                </div>
              </article>
            ))}
          </div>
          </>
        )}
      </div>

      <AddDeviceWizardDialog open={wizardOpen} onOpenChange={setWizardOpen} />

      <DeviceFormDialog
        open={editDialogOpen}
        onOpenChange={setEditDialogOpen}
        editingDevice={editingDevice}
      />

      <DeviceChannelsDialog
        device={channelsDevice}
        onOpenChange={(o) => {
          if (!o) setChannelsDevice(null);
        }}
        onRequestResync={(dev) => setResyncDevice(dev)}
        canManage={canManage}
      />

      <ResyncDeviceDialog
        device={resyncDevice}
        onOpenChange={(o) => {
          if (!o) setResyncDevice(null);
        }}
      />

      <Dialog
        open={Boolean(deletingDevice)}
        onOpenChange={(open) => {
          if (!open) setDeletingDevice(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Hapus Perangkat DVR/NVR</DialogTitle>
            <DialogDescription>
              Anda akan menghapus <strong className="text-slate-200">{deletingDevice?.name}</strong>{' '}
              ({deletingDevice?.host}:{deletingDevice?.port}) dari CCTV Hub. Rekaman video di DVR
              asli tidak terpengaruh.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-3 pt-2">
            <Button variant="outline" onClick={() => setDeletingDevice(null)}>
              Batal
            </Button>
            <Button
              variant="destructive"
              disabled={deleteMutation.isPending}
              onClick={() => deletingDevice && deleteMutation.mutate(deletingDevice.id)}
            >
              {deleteMutation.isPending ? 'Menghapus...' : 'Hapus Perangkat'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
