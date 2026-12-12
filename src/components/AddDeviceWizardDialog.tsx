import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Camera,
  CheckCircle2,
  Loader2,
  Radar,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient, ApiError } from '@/src/api/client';
import { useAuthStore } from '@/src/store/authStore';
import type {
  DeviceProtocol,
  DiscoveredDevice,
  ProbeChannelPreview,
  ProbeDeviceResponse,
} from '@/src/api/schema';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/src/components/ui/primitives';

interface AddDeviceWizardDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface EditableChannel extends ProbeChannelPreview {
  selected: boolean;
  customName: string;
}

function ProbeSnapshotThumb({
  host,
  port,
  rtspPort,
  protocol,
  username,
  password,
  channelNumber,
}: {
  host: string;
  port: number;
  rtspPort: number;
  protocol: DeviceProtocol;
  username: string;
  password: string;
  channelNumber: number;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objUrl: string | null = null;
    setFailed(false);
    apiClient
      .probeSnapshotObjectUrl({
        host,
        port,
        rtsp_port: rtspPort,
        protocol,
        username,
        password,
        channel_number: channelNumber,
      })
      .then((url) => {
        if (!active) {
          URL.revokeObjectURL(url);
          return;
        }
        objUrl = url;
        setSrc(url);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [host, port, rtspPort, protocol, username, password, channelNumber]);

  if (src && !failed) {
    return (
      <img
        src={src}
        alt={`Snapshot Channel ${channelNumber}`}
        referrerPolicy="no-referrer"
        className="h-16 w-28 rounded border border-slate-800 object-cover bg-slate-950 shrink-0"
      />
    );
  }

  return (
    <div className="h-16 w-28 rounded border border-slate-800 bg-slate-950 flex flex-col items-center justify-center text-slate-600 shrink-0">
      <Camera className="h-4 w-4 mb-1" />
      <span className="text-[10px] font-mono">CH {channelNumber}</span>
    </div>
  );
}

export function AddDeviceWizardDialog({ open, onOpenChange }: AddDeviceWizardDialogProps) {
  const queryClient = useQueryClient();
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin');
  const [step, setStep] = useState<1 | 2>(1);

  // Step 1 state: Discovery + Manual Form
  const [cidr, setCidr] = useState('192.168.1.0/24');
  const [discovered, setDiscovered] = useState<DiscoveredDevice[]>([]);
  const [scanSummary, setScanSummary] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(80);
  const [rtspPort, setRtspPort] = useState(554);
  const [protocol, setProtocol] = useState<DeviceProtocol>('auto');
  const [brand, setBrand] = useState('');
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [wizardError, setWizardError] = useState<string | null>(null);

  // Step 2 state: Probed Info + Select & Name Channels
  const [probeResult, setProbeResult] = useState<ProbeDeviceResponse | null>(null);
  const [channels, setChannels] = useState<EditableChannel[]>([]);

  useEffect(() => {
    if (open) {
      setStep(1);
      setWizardError(null);
      setProbeResult(null);
      setChannels([]);
      setScanSummary(null);
    }
  }, [open]);

  const wsDiscoveryMutation = useMutation({
    mutationFn: () => apiClient.wsDiscovery(),
    onSuccess: (res) => {
      setDiscovered(res.devices);
      setScanSummary(
        res.devices.length > 0
          ? `Ditemukan ${res.devices.length} perangkat melalui ONVIF WS-Discovery.`
          : 'Tidak ada perangkat merespons multicast WS-Discovery. Gunakan Scan Port LAN atau input manual.',
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Gagal menjalankan WS-Discovery');
    },
  });

  const portScanMutation = useMutation({
    mutationFn: () => apiClient.portScan(cidr),
    onSuccess: (res) => {
      setDiscovered(res.devices);
      setScanSummary(
        `Memindai ${res.scanned_hosts} host pada ${cidr} — ditemukan ${res.devices.length} perangkat responsif.`,
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Gagal memindai rentang IP');
    },
  });

  const probeMutation = useMutation({
    mutationFn: () =>
      apiClient.probeDevice({
        host: host.trim(),
        port,
        rtsp_port: rtspPort,
        protocol,
        username: username.trim(),
        password,
      }),
    onSuccess: (res) => {
      setWizardError(null);
      setProbeResult(res);
      if (!name.trim()) {
        setName(res.model ? `${res.brand || 'DVR'} ${res.model}` : `NVR ${host.trim()}`);
      }
      if (!brand.trim() && res.brand) {
        setBrand(res.brand);
      }
      setChannels(
        res.channels.map((ch) => ({
          ...ch,
          selected: true,
          customName: ch.name,
        })),
      );
      setStep(2);
    },
    onError: (err) => {
      const msg = err instanceof ApiError ? err.message : 'Gagal menguji koneksi ke perangkat';
      setWizardError(msg);
    },
  });

  const saveMutation = useMutation({
    mutationFn: () => {
      const selectedChannels = channels
        .filter((c) => c.selected)
        .map((c) => ({
          channel_number: c.channel_number,
          external_token: c.external_token,
          name: c.customName.trim() || c.name,
          codec: c.codec,
          resolution: c.resolution,
          fps: c.fps,
          main_stream_url: c.main_stream_preview,
          sub_stream_url: c.sub_stream_preview,
          ptz_supported: c.ptz_supported,
          is_enabled: true,
        }));

      const detectedProto = (probeResult?.protocol || protocol) as DeviceProtocol;

      return apiClient.wizardSaveDevice({
        name: name.trim() || `DVR ${host.trim()}`,
        host: host.trim(),
        port,
        rtsp_port: rtspPort,
        protocol: detectedProto,
        brand: brand.trim() || probeResult?.brand || null,
        model: probeResult?.model || null,
        serial_number: probeResult?.serial_number || null,
        firmware_version: probeResult?.firmware_version || null,
        username: username.trim(),
        password,
        channels: selectedChannels,
      });
    },
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ['devices'] });
      queryClient.invalidateQueries({ queryKey: ['audit-logs'] });
      toast.success(`Perangkat ${saved.name} (${saved.channel_count} channel) berhasil disimpan`);
      onOpenChange(false);
    },
    onError: (err) => {
      const msg = err instanceof ApiError ? err.message : 'Gagal menyimpan perangkat';
      setWizardError(msg);
    },
  });

  const whitelistMutation = useMutation({
    mutationFn: async (entry: string) => {
      const current = await apiClient.getSettings();
      const existingTokens = current.allowed_device_cidrs
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (!existingTokens.includes(entry)) {
        existingTokens.push(entry);
      }
      return apiClient.updateSettings({
        allowed_device_cidrs: existingTokens.join(','),
      });
    },
    onSuccess: (updated, entry) => {
      queryClient.setQueryData(['admin-settings'], updated);
      setWizardError(null);
      toast.success(`Rentang ${entry} ditambahkan ke whitelist jaringan. Menguji ulang koneksi...`);
      probeMutation.mutate();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Gagal memperbarui whitelist jaringan');
    },
  });

  const blockedIpMatch = wizardError?.match(/\bIP\s+([0-9a-fA-F:.]+)\s+berada di luar/i);
  const isCidrBlockedError = Boolean(
    wizardError &&
      (wizardError.includes('ALLOWED_DEVICE_CIDRS') ||
        wizardError.includes('di luar rentang jaringan CCTV')),
  );
  const suggestedCidrEntry = blockedIpMatch?.[1]
    ? blockedIpMatch[1].includes(':')
      ? `${blockedIpMatch[1]}/128`
      : `${blockedIpMatch[1]}/32`
    : null;

  const applyDiscovered = (dev: DiscoveredDevice) => {
    setHost(dev.host);
    setPort(dev.port);
    if (dev.suggested_protocol === 'onvif' || dev.suggested_protocol === 'isapi' || dev.suggested_protocol === 'dahua' || dev.suggested_protocol === 'rtsp') {
      setProtocol(dev.suggested_protocol);
    }
    if (dev.brand) setBrand(dev.brand);
    if (dev.name) setName(dev.name);
    else if (dev.model) setName(dev.model);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Wizard Tambah DVR / NVR</DialogTitle>
          <DialogDescription>
            Langkah {step} dari 2 <span aria-hidden="true">·</span>{' '}
            {step === 1
              ? 'Temukan perangkat di jaringan atau masukkan alamat LAN & kredensial'
              : 'Verifikasi perangkat, beri nama channel terdeteksi, lalu simpan'}
          </DialogDescription>
        </DialogHeader>

        {wizardError && (
          <div
            role="alert"
            className="mb-4 rounded-md border border-red-900/60 bg-red-950/40 px-3.5 py-3 text-sm text-red-300 space-y-2.5"
          >
            <div className="flex items-start gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-red-400" />
              <span>{wizardError}</span>
            </div>
            {isCidrBlockedError && (
              <div className="pt-1 border-t border-red-900/40 flex flex-wrap items-center justify-between gap-2 text-xs text-red-200/90">
                <span>
                  {isAdmin
                    ? 'Secara default hanya IP LAN privat yang diizinkan. Tambahkan IP publik/VPN ini ke whitelist:'
                    : 'Hubungi Administrator untuk mengizinkan IP/subnet ini di Pengaturan Aplikasi.'}
                </span>
                {isAdmin && (
                  <div className="flex flex-wrap items-center gap-2">
                    {suggestedCidrEntry && (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={whitelistMutation.isPending}
                        onClick={() => whitelistMutation.mutate(suggestedCidrEntry)}
                      >
                        {whitelistMutation.isPending
                          ? 'Menyimpan...'
                          : `Izinkan IP ${suggestedCidrEntry}`}
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={whitelistMutation.isPending}
                      onClick={() => whitelistMutation.mutate('0.0.0.0/0')}
                    >
                      Izinkan Semua IP Publik (0.0.0.0/0)
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {step === 1 ? (
          <div className="space-y-6">
            {/* Network Discovery Panel */}
            <div className="rounded-md border border-slate-800 bg-slate-950/70 p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-200">
                    Scan Jaringan Lokal (Opsional)
                  </h3>
                  <p className="text-xs text-slate-400">
                    ONVIF WS-Discovery multicast atau pemindaian port pada subnet LAN.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={wsDiscoveryMutation.isPending}
                  onClick={() => wsDiscoveryMutation.mutate()}
                >
                  {wsDiscoveryMutation.isPending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Radar className="h-3.5 w-3.5" />
                  )}
                  <span>WS-Discovery ONVIF</span>
                </Button>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <Input
                  value={cidr}
                  onChange={(e) => setCidr(e.target.value)}
                  placeholder="192.168.1.0/24"
                  className="font-mono text-xs h-9"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-9"
                  disabled={portScanMutation.isPending}
                  onClick={() => portScanMutation.mutate()}
                >
                  {portScanMutation.isPending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Search className="h-3.5 w-3.5" />
                  )}
                  <span>Scan Port Subnet</span>
                </Button>
              </div>

              {scanSummary && <p className="text-xs text-slate-400">{scanSummary}</p>}

              {discovered.length > 0 && (
                <div className="divide-y divide-slate-800 rounded border border-slate-800 bg-[#11161D]">
                  {discovered.map((d) => (
                    <div
                      key={`${d.host}:${d.port}`}
                      className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-mono text-slate-200">
                          {d.host}:{d.port}{' '}
                          <span className="text-slate-500">
                            · {d.suggested_protocol.toUpperCase()}
                          </span>
                        </div>
                        <div className="text-slate-400 truncate">
                          {d.brand || 'Perangkat LAN'} {d.model ? `· ${d.model}` : ''}{' '}
                          · Port terbuka: {d.open_ports.join(', ')}
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => applyDiscovered(d)}
                      >
                        Pilih
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Manual Input & Credentials */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="wiz-name">Nama Perangkat / Lokasi</Label>
                <Input
                  id="wiz-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="NVR Gedung Utama (otomatis terisi jika kosong)"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="wiz-host">IP Address / Host DVR/NVR</Label>
                <Input
                  id="wiz-host"
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  placeholder="192.168.1.64 atau IP Publik / DDNS"
                  className="font-mono"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="wiz-port">Port HTTP/ONVIF</Label>
                  <Input
                    id="wiz-port"
                    type="number"
                    value={port}
                    onChange={(e) => setPort(Number(e.target.value) || 80)}
                    className="font-mono"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="wiz-rtsp">Port RTSP</Label>
                  <Input
                    id="wiz-rtsp"
                    type="number"
                    value={rtspPort}
                    onChange={(e) => setRtspPort(Number(e.target.value) || 554)}
                    className="font-mono"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label>Protokol</Label>
                <Select value={protocol} onValueChange={(v) => setProtocol(v as DeviceProtocol)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">Otomatis (ONVIF → ISAPI → Dahua → RTSP)</SelectItem>
                    <SelectItem value="onvif">ONVIF</SelectItem>
                    <SelectItem value="isapi">Hikvision ISAPI</SelectItem>
                    <SelectItem value="dahua">Dahua HTTP API</SelectItem>
                    <SelectItem value="rtsp">RTSP Generik</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="wiz-brand">Merek (Opsional)</Label>
                <Input
                  id="wiz-brand"
                  value={brand}
                  onChange={(e) => setBrand(e.target.value)}
                  placeholder="Hikvision / Dahua / Uniview"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="wiz-user">Username DVR/NVR</Label>
                <Input
                  id="wiz-user"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="wiz-pass">Password DVR/NVR</Label>
                <Input
                  id="wiz-pass"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                />
              </div>
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Batal
              </Button>
              <Button
                type="button"
                disabled={!host.trim() || !username.trim() || !password || probeMutation.isPending}
                onClick={() => probeMutation.mutate()}
              >
                {probeMutation.isPending ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Menguji & Mendeteksi Channel...</span>
                  </>
                ) : (
                  <>
                    <RefreshCw className="h-4 w-4" />
                    <span>Uji Koneksi & Deteksi Channel</span>
                  </>
                )}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            {/* Probed Device Info Summary */}
            <div className="rounded-md border border-slate-800 bg-slate-950/70 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <Server className="h-5 w-5 text-emerald-400 mt-0.5 shrink-0" />
                <div>
                  <div className="text-sm font-semibold text-slate-100">
                    Koneksi Terverifikasi ({probeResult?.protocol.toUpperCase()})
                  </div>
                  <div className="text-xs text-slate-400 mt-0.5">
                    {probeResult?.brand || 'Unknown Brand'} · {probeResult?.model || 'NVR/DVR'}{' '}
                    {probeResult?.serial_number ? `· SN ${probeResult.serial_number}` : ''}{' '}
                    {probeResult?.firmware_version ? `· FW ${probeResult.firmware_version}` : ''}
                  </div>
                </div>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={() => setStep(1)}>
                Ubah Koneksi
              </Button>
            </div>

            {/* Device Display Name */}
            <div className="space-y-1.5">
              <Label htmlFor="wiz-final-name">Nama Perangkat di CCTV Hub</Label>
              <Input
                id="wiz-final-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            {/* Detected Channels with Snapshot Thumbnails */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-200">
                  Channel Kamera Terdeteksi ({channels.length})
                </h3>
                <span className="text-xs text-slate-400">
                  Centang dan beri nama kamera yang ingin dipantau
                </span>
              </div>

              {channels.length === 0 ? (
                <div className="rounded border border-slate-800 p-6 text-center text-sm text-slate-400">
                  Tidak ada channel video aktif yang dilaporkan perangkat.
                </div>
              ) : (
                <div className="divide-y divide-slate-800 rounded-md border border-slate-800 bg-slate-950/50">
                  {channels.map((ch, index) => (
                    <div key={ch.channel_number} className="p-3 flex items-center gap-3">
                      <input
                        type="checkbox"
                        checked={ch.selected}
                        aria-label={`Pilih channel ${ch.channel_number}`}
                        onChange={(e) => {
                          const next = [...channels];
                          next[index] = { ...ch, selected: e.target.checked };
                          setChannels(next);
                        }}
                        className="h-4 w-4 rounded border-slate-700 bg-slate-900 text-blue-600 shrink-0"
                      />

                      <ProbeSnapshotThumb
                        host={host.trim()}
                        port={port}
                        rtspPort={rtspPort}
                        protocol={(probeResult?.protocol || protocol) as DeviceProtocol}
                        username={username.trim()}
                        password={password}
                        channelNumber={ch.channel_number}
                      />

                      <div className="flex-1 min-w-0 space-y-1.5">
                        <Input
                          value={ch.customName}
                          onChange={(e) => {
                            const next = [...channels];
                            next[index] = { ...ch, customName: e.target.value };
                            setChannels(next);
                          }}
                          className="h-8 text-sm"
                          placeholder={`Nama Kamera ${ch.channel_number}`}
                        />
                        <div className="text-xs text-slate-400 font-mono truncate">
                          CH {ch.channel_number} · {ch.codec}
                          {ch.resolution ? ` · ${ch.resolution}` : ''}
                          {ch.fps ? ` · ${ch.fps} fps` : ''}
                          {ch.ptz_supported ? ' · PTZ' : ''}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <Button type="button" variant="outline" onClick={() => setStep(1)}>
                Kembali
              </Button>
              <Button
                type="button"
                disabled={saveMutation.isPending}
                onClick={() => saveMutation.mutate()}
              >
                <CheckCircle2 className="h-4 w-4" />
                <span>
                  {saveMutation.isPending ? 'Menyimpan...' : 'Simpan Perangkat & Channel'}
                </span>
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
