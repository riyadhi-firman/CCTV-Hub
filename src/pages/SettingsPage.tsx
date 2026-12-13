import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  Bell,
  Camera,
  CheckCircle2,
  Eye,
  FileImage,
  Globe,
  HardDrive,
  Image as ImageIcon,
  Lock,
  Palette,
  Plus,
  RotateCcw,
  Save,
  Send,
  Settings,
  Shield,
  Trash2,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '@/src/api/client';
import { AppLogo } from '@/src/components/AppLogo';
import {
  Button,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/src/components/ui/primitives';
import { cn } from '@/src/lib/utils';

const ACCENT_PRESETS = [
  { label: 'Biru Standar', hex: '#3B82F6' },
  { label: 'Emerald', hex: '#10B981' },
  { label: 'Cyan', hex: '#06B6D4' },
  { label: 'Amber', hex: '#F59E0B' },
  { label: 'Rose', hex: '#F43F5E' },
  { label: 'Indigo', hex: '#6366F1' },
];

const EVENT_OPTIONS = [
  { id: 'device_offline', label: 'Perangkat Offline (Kritis)' },
  { id: 'device_online', label: 'Perangkat Kembali Online' },
  { id: 'video_loss', label: 'Video Loss / Kamera Terputus' },
  { id: 'hdd_error', label: 'Gangguan Penyimpanan HDD' },
  { id: 'motion', label: 'Deteksi Gerakan (Motion)' },
];

const ALLOWED_LOGO_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/svg+xml',
]);

const MAX_LOGO_BYTES = 480 * 1024;

interface LogoFileMeta {
  name: string;
  sizeBytes: number;
  dimensions: string | null;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function readImageDimensions(dataUrl: string): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new window.Image();
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        resolve(`${img.naturalWidth}×${img.naturalHeight} px`);
      } else {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

export function SettingsPage() {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const settingsQuery = useQuery({
    queryKey: ['admin-settings'],
    queryFn: apiClient.getSettings,
  });

  const [appName, setAppName] = useState('CCTV Hub');
  const [appSubtitle, setAppSubtitle] = useState(
    'Arsitektur Viewer-Only · Rekaman tersimpan di DVR/NVR',
  );
  const [logoDataUrl, setLogoDataUrl] = useState<string | null>(null);
  const [logoUrlInput, setLogoUrlInput] = useState('');
  const [clearLogo, setClearLogo] = useState(false);
  const [logoMeta, setLogoMeta] = useState<LogoFileMeta | null>(null);
  const [isDraggingLogo, setIsDraggingLogo] = useState(false);
  const [previewSurface, setPreviewSurface] = useState<'all' | 'console' | 'login'>('all');

  const [accentColor, setAccentColor] = useState('#3B82F6');
  const [defaultGrid, setDefaultGrid] = useState<1 | 4 | 9 | 16>(4);
  const [allowedCidrs, setAllowedCidrs] = useState(
    '10.0.0.0/8,172.16.0.0/12,192.168.0.0/16',
  );
  const [newCidrToken, setNewCidrToken] = useState('');

  const [telegramEnabled, setTelegramEnabled] = useState(false);
  const [telegramBotToken, setTelegramBotToken] = useState('');
  const [clearBotToken, setClearBotToken] = useState(false);
  const [telegramChatId, setTelegramChatId] = useState('');
  const [notifyEvents, setNotifyEvents] = useState<string[]>([
    'device_offline',
    'device_online',
    'video_loss',
    'hdd_error',
  ]);

  useEffect(() => {
    const s = settingsQuery.data;
    if (!s) return;
    setAppName(s.app_name);
    setAppSubtitle(s.app_subtitle);
    setLogoDataUrl(s.logo_data_url);
    setLogoUrlInput(
      s.logo_data_url && s.logo_data_url.startsWith('http') ? s.logo_data_url : '',
    );
    setClearLogo(false);
    setLogoMeta(null);
    setAccentColor(s.accent_color || '#3B82F6');
    setDefaultGrid(s.default_grid_layout || 4);
    setAllowedCidrs(
      s.allowed_device_cidrs || '10.0.0.0/8,172.16.0.0/12,192.168.0.0/16',
    );
    setTelegramEnabled(s.telegram_enabled);
    setTelegramBotToken('');
    setClearBotToken(false);
    setTelegramChatId(s.telegram_chat_id || '');
    setNotifyEvents(s.telegram_notify_events);
  }, [settingsQuery.data]);

  const effectiveLogo = clearLogo ? null : logoDataUrl;
  const effectiveAppName = appName.trim() || 'CCTV Hub';
  const effectiveSubtitle =
    appSubtitle.trim() || 'Arsitektur Viewer-Only · Rekaman tersimpan di DVR/NVR';
  const validAccent = /^#[0-9a-fA-F]{6}$/.test(accentColor.trim())
    ? accentColor.trim()
    : '#3B82F6';

  const hasPendingBrandingChanges = useMemo(() => {
    const s = settingsQuery.data;
    if (!s) return false;
    const savedLogo = s.logo_data_url ?? null;
    const currentLogo = effectiveLogo ?? null;
    return (
      effectiveAppName !== s.app_name ||
      effectiveSubtitle !== s.app_subtitle ||
      currentLogo !== savedLogo ||
      validAccent.toLowerCase() !== (s.accent_color || '#3B82F6').toLowerCase() ||
      defaultGrid !== (s.default_grid_layout || 4)
    );
  }, [settingsQuery.data, effectiveAppName, effectiveSubtitle, effectiveLogo, validAccent, defaultGrid]);

  const saveMutation = useMutation({
    mutationFn: () =>
      apiClient.updateSettings({
        app_name: effectiveAppName,
        app_subtitle: effectiveSubtitle,
        ...(clearLogo
          ? { clear_logo: true }
          : logoDataUrl
            ? { logo_data_url: logoDataUrl }
            : {}),
        accent_color: validAccent,
        default_grid_layout: defaultGrid,
        allowed_device_cidrs: allowedCidrs.trim(),
        telegram_enabled: telegramEnabled,
        ...(clearBotToken
          ? { clear_telegram_bot_token: true }
          : telegramBotToken.trim()
            ? { telegram_bot_token: telegramBotToken.trim() }
            : {}),
        telegram_chat_id: telegramChatId.trim() || null,
        telegram_notify_events: notifyEvents,
      }),
    onSuccess: (updated) => {
      queryClient.setQueryData(['admin-settings'], updated);
      void queryClient.invalidateQueries({ queryKey: ['public-settings'] });
      void queryClient.invalidateQueries({ queryKey: ['audit-logs'] });
      setTelegramBotToken('');
      setClearBotToken(false);
      toast.success('Pengaturan aplikasi dan notifikasi berhasil disimpan');
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Gagal menyimpan pengaturan');
    },
  });

  const testTelegramMutation = useMutation({
    mutationFn: () =>
      apiClient.testTelegramBot({
        ...(telegramBotToken.trim() ? { bot_token: telegramBotToken.trim() } : {}),
        ...(telegramChatId.trim() ? { chat_id: telegramChatId.trim() } : {}),
      }),
    onSuccess: (res) => {
      toast.success(res.message);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Gagal mengirim pesan uji Telegram');
    },
  });

  const processLogoFile = async (file: File) => {
    const normalizedType = file.type.toLowerCase();
    if (!ALLOWED_LOGO_MIME_TYPES.has(normalizedType)) {
      toast.error('Format logo harus PNG, JPG, WEBP, GIF, atau SVG');
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      toast.error('Ukuran file logo maksimal 480 KB');
      return;
    }

    if (normalizedType === 'image/svg+xml') {
      const svgText = await file.text();
      const lowerSvg = svgText.toLowerCase();
      if (
        lowerSvg.includes('<script') ||
        lowerSvg.includes('onload=') ||
        lowerSvg.includes('onerror=') ||
        lowerSvg.includes('javascript:')
      ) {
        toast.error('File SVG mengandung skrip aktif dan ditolak demi keamanan');
        return;
      }
    }

    const reader = new FileReader();
    reader.onload = async () => {
      if (typeof reader.result !== 'string') return;
      const dataUrl = reader.result;
      const dimensions = await readImageDimensions(dataUrl);
      setLogoDataUrl(dataUrl);
      setLogoUrlInput('');
      setClearLogo(false);
      setLogoMeta({
        name: file.name,
        sizeBytes: file.size,
        dimensions,
      });
      toast.success(`Logo "${file.name}" siap diterapkan (lihat pratinjau langsung)`);
    };
    reader.readAsDataURL(file);
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    void processLogoFile(file);
  };

  const handleDropLogo = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingLogo(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    void processLogoFile(file);
  };

  const handleResetLogoToDefault = () => {
    setLogoDataUrl(null);
    setLogoUrlInput('');
    setLogoMeta(null);
    setClearLogo(true);
  };

  const handleRevertBrandingDraft = () => {
    const s = settingsQuery.data;
    if (!s) return;
    setAppName(s.app_name);
    setAppSubtitle(s.app_subtitle);
    setLogoDataUrl(s.logo_data_url);
    setLogoUrlInput(
      s.logo_data_url && s.logo_data_url.startsWith('http') ? s.logo_data_url : '',
    );
    setClearLogo(false);
    setLogoMeta(null);
    setAccentColor(s.accent_color || '#3B82F6');
    setDefaultGrid(s.default_grid_layout || 4);
    toast.info('Perubahan branding dikembalikan ke konfigurasi tersimpan');
  };

  const toggleEvent = (id: string) => {
    setNotifyEvents((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const appendCidrToken = (token: string) => {
    const clean = token.trim();
    if (!clean) return;
    const list = allowedCidrs
      .split(/[,\n;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!list.includes(clean)) {
      list.push(clean);
      setAllowedCidrs(list.join(','));
    }
    setNewCidrToken('');
  };

  const currentSettings = settingsQuery.data;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-100 tracking-tight flex items-center gap-2">
            <Settings className="h-5 w-5 text-blue-400" />
            Pengaturan Aplikasi &amp; Notifikasi
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Ubah nama aplikasi, unggah logo kustom dengan pratinjau langsung, atur tata letak default,
            dan hubungkan Bot Telegram untuk notifikasi DVR/NVR realtime.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {hasPendingBrandingChanges && (
            <Button
              type="button"
              variant="secondary"
              onClick={handleRevertBrandingDraft}
              className="whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-3.5 w-3.5 mr-1.5" />
              Batalkan Draft
            </Button>
          )}
          <Button
            type="button"
            disabled={saveMutation.isPending || settingsQuery.isLoading}
            onClick={() => saveMutation.mutate()}
            className="whitespace-nowrap shrink-0"
          >
            <Save className="h-4 w-4 mr-2" />
            {saveMutation.isPending ? 'Menyimpan...' : 'Simpan Pengaturan'}
          </Button>
        </div>
      </div>

      {settingsQuery.isLoading ? (
        <div className="rounded border border-white/[0.08] bg-[#0E1218] p-8 text-sm text-slate-400">
          Memuat konfigurasi aplikasi...
        </div>
      ) : (
        <div className="space-y-5">
          {/* Row 1: Identitas & Upload Logo Kustom (left) + Pratinjau Langsung Multi-Surface (right) */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
            {/* Panel 1: Editor Identitas & Upload Logo Kustom */}
            <section className="xl:col-span-7 rounded border border-white/[0.08] bg-[#0E1218] p-5 space-y-5 flex flex-col justify-between">
              <div className="space-y-5">
                <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] pb-3">
                  <div className="flex items-center gap-2">
                    <Palette className="h-4 w-4 text-blue-400" />
                    <h3 className="text-sm font-semibold text-slate-100">
                      Identitas Aplikasi &amp; Upload Logo Kustom
                    </h3>
                  </div>
                  <span className="text-xs text-slate-400">
                    {effectiveLogo ? 'Logo Kustom' : 'Ikon Bawaan'}
                  </span>
                </div>

                {/* App Name & Subtitle */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <Label htmlFor="app-name-input">Nama Aplikasi</Label>
                      <span className="text-[11px] font-mono tabular-nums text-slate-500">
                        {appName.length}/80
                      </span>
                    </div>
                    <Input
                      id="app-name-input"
                      value={appName}
                      maxLength={80}
                      onChange={(e) => setAppName(e.target.value)}
                      placeholder="Contoh: Command Center CCTV"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <Label htmlFor="app-subtitle-input">Subjudul / Tagline Header</Label>
                      <span className="text-[11px] font-mono tabular-nums text-slate-500">
                        {appSubtitle.length}/160
                      </span>
                    </div>
                    <Input
                      id="app-subtitle-input"
                      value={appSubtitle}
                      maxLength={160}
                      onChange={(e) => setAppSubtitle(e.target.value)}
                      placeholder="Arsitektur Viewer-Only · Rekaman tersimpan di DVR/NVR"
                    />
                  </div>
                </div>

                {/* Dedicated Custom Logo Upload Panel */}
                <div className="space-y-3">
                  <Label>Upload Logo Kustom</Label>

                  <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-stretch">
                    {/* Current 64x64 Logo Preview Box */}
                    <div className="md:col-span-5 rounded-md border border-slate-800 bg-[#0B0F14] p-4 flex flex-col justify-between gap-3">
                      <div className="flex items-center gap-3.5">
                        <div className="h-16 w-16 rounded-md border border-slate-800 bg-[#11161D] flex items-center justify-center shrink-0 overflow-hidden p-1.5">
                          <AppLogo
                            logoDataUrl={effectiveLogo}
                            appName={effectiveAppName}
                            accentColor={validAccent}
                            className={effectiveLogo ? 'h-full w-full bg-transparent' : 'h-8 w-8'}
                          />
                        </div>

                        <div className="min-w-0 space-y-1">
                          <p className="text-xs font-semibold text-slate-100 truncate">
                            {logoMeta?.name
                              ? logoMeta.name
                              : effectiveLogo
                                ? 'Logo Aktif Tersimpan'
                                : 'Ikon Standar Perisai'}
                          </p>
                          <p className="text-[11px] font-mono tabular-nums text-slate-400">
                            {logoMeta
                              ? `${formatBytes(logoMeta.sizeBytes)}${logoMeta.dimensions ? ` · ${logoMeta.dimensions}` : ''}`
                              : effectiveLogo
                                ? logoUrlInput
                                  ? 'Sumber: URL Eksternal'
                                  : 'Sumber: Berkas terunggah'
                                : 'Rekomendasi: rasio 1:1'}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 pt-1 border-t border-slate-800/80">
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <Upload className="h-3.5 w-3.5" />
                          <span>Pilih File</span>
                        </button>

                        {effectiveLogo && (
                          <button
                            type="button"
                            onClick={handleResetLogoToDefault}
                            className="inline-flex items-center justify-center gap-1.5 rounded-md border border-red-900/60 bg-red-950/30 px-2.5 py-1.5 text-xs font-medium text-red-300 hover:bg-red-950/60 transition-colors cursor-pointer whitespace-nowrap"
                            title="Hapus logo kustom dan kembali ke ikon default"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>Reset</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Drag & Drop Dropzone */}
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => fileInputRef.current?.click()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          fileInputRef.current?.click();
                        }
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setIsDraggingLogo(true);
                      }}
                      onDragLeave={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setIsDraggingLogo(false);
                      }}
                      onDrop={handleDropLogo}
                      className={cn(
                        'md:col-span-7 rounded-md border border-dashed p-4 flex flex-col items-center justify-center text-center transition-colors cursor-pointer min-h-[132px]',
                        isDraggingLogo
                          ? 'bg-blue-950/25 border-blue-400 text-slate-100'
                          : 'bg-[#0B0F14] border-slate-700 hover:border-slate-500 text-slate-300',
                      )}
                      style={
                        isDraggingLogo
                          ? { borderColor: validAccent, backgroundColor: `${validAccent}18` }
                          : undefined
                      }
                    >
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
                        onChange={handleFileInputChange}
                        className="sr-only"
                        aria-label="Unggah file logo kustom"
                      />
                      <FileImage className="h-6 w-6 text-slate-400 mb-2" />
                      <p className="text-xs font-medium text-slate-200">
                        Tarik &amp; lepas file logo di sini, atau klik untuk memilih
                      </p>
                      <p className="mt-1 text-[11px] text-slate-500">
                        PNG, JPG, WEBP, GIF, atau SVG bersih <span aria-hidden="true">·</span>{' '}
                        <span className="font-mono tabular-nums">Maks. 480 KB</span>
                      </p>
                    </div>
                  </div>

                  {/* External HTTPS Logo URL */}
                  <div className="flex items-center gap-2">
                    <ImageIcon className="h-4 w-4 text-slate-500 shrink-0" />
                    <Input
                      value={logoUrlInput}
                      onChange={(e) => {
                        const val = e.target.value;
                        setLogoUrlInput(val);
                        setLogoMeta(null);
                        if (val.trim()) {
                          setLogoDataUrl(val.trim());
                          setClearLogo(false);
                        } else if (!logoDataUrl || logoDataUrl.startsWith('http')) {
                          setLogoDataUrl(null);
                          setClearLogo(true);
                        }
                      }}
                      placeholder="Atau tempel URL logo eksternal (https://...)"
                      className="text-xs font-mono"
                    />
                  </div>
                </div>
              </div>

              {/* Accent Color & Default Grid Layout */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-slate-800">
                <div className="space-y-2">
                  <Label>Warna Aksen Utama</Label>
                  <div className="flex flex-wrap items-center gap-2">
                    {ACCENT_PRESETS.map((preset) => (
                      <button
                        key={preset.hex}
                        type="button"
                        title={preset.label}
                        onClick={() => setAccentColor(preset.hex)}
                        className={cn(
                          'h-7 w-7 rounded-md border transition-transform cursor-pointer',
                          validAccent.toLowerCase() === preset.hex.toLowerCase()
                            ? 'border-white scale-110'
                            : 'border-slate-700 hover:scale-105',
                        )}
                        style={{ backgroundColor: preset.hex }}
                      />
                    ))}
                    <label
                      className="h-7 w-7 rounded-md border border-slate-700 overflow-hidden cursor-pointer shrink-0"
                      title="Pilih warna kustom"
                    >
                      <input
                        type="color"
                        value={validAccent}
                        onChange={(e) => setAccentColor(e.target.value.toUpperCase())}
                        className="h-9 w-9 -m-1 cursor-pointer bg-transparent border-0"
                        aria-label="Pemilih warna aksen"
                      />
                    </label>
                    <Input
                      value={accentColor}
                      onChange={(e) => setAccentColor(e.target.value)}
                      maxLength={7}
                      className="w-24 text-xs font-mono uppercase"
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <Label>Grid Default Live View</Label>
                  <Select
                    value={String(defaultGrid)}
                    onValueChange={(v) => setDefaultGrid(Number(v) as 1 | 4 | 9 | 16)}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="1">1 Kamera (Tunggal)</SelectItem>
                      <SelectItem value="4">4 Kamera (2x2)</SelectItem>
                      <SelectItem value="9">9 Kamera (3x3)</SelectItem>
                      <SelectItem value="16">16 Kamera (4x4)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </section>

            {/* Panel 2: Pratinjau Langsung Multi-Surface */}
            <section className="xl:col-span-5 rounded border border-white/[0.08] bg-[#0E1218] p-5 flex flex-col justify-between gap-4">
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-3">
                  <div className="flex items-center gap-2">
                    <Eye className="h-4 w-4 text-blue-400" />
                    <h3 className="text-sm font-semibold text-slate-100">
                      Pratinjau Langsung
                    </h3>
                  </div>

                  {/* Interactive surface switch */}
                  <div className="flex items-center gap-1 rounded-md bg-[#0B0F14] p-0.5 border border-slate-800">
                    {(
                      [
                        { id: 'all', label: 'Semua' },
                        { id: 'console', label: 'Konsol' },
                        { id: 'login', label: 'Login' },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setPreviewSurface(tab.id)}
                        className={cn(
                          'px-2.5 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap',
                          previewSurface === tab.id
                            ? 'bg-slate-800 text-slate-100'
                            : 'text-slate-400 hover:text-slate-200',
                        )}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Surface 1: Browser Tab Mockup */}
                <div className="space-y-1.5">
                  <p className="text-[11px] font-medium text-slate-400">
                    Tab Browser &amp; Favicon
                  </p>
                  <div className="rounded-md border border-slate-800 bg-[#0B0F14] pt-2 px-2">
                    <div className="flex items-center gap-2 rounded-t-md border border-b-0 border-slate-800 bg-[#11161D] px-3 py-2 max-w-[300px]">
                      <AppLogo
                        logoDataUrl={effectiveLogo}
                        appName={effectiveAppName}
                        accentColor={validAccent}
                        className={effectiveLogo ? 'h-4 w-4 bg-transparent' : 'h-4 w-4'}
                      />
                      <span className="text-xs font-medium text-slate-200 truncate">
                        {effectiveAppName} — Monitoring &amp; Manajemen DVR/NVR
                      </span>
                    </div>
                  </div>
                </div>

                {/* Surface 2: Sidebar & Topbar Mockup */}
                {previewSurface !== 'login' && (
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-medium text-slate-400">
                      Sidebar &amp; Header Konsol
                    </p>
                    <div className="rounded-md border border-slate-800 bg-[#0B0F14] overflow-hidden grid grid-cols-12 min-h-[168px]">
                      {/* Mini Sidebar */}
                      <div className="col-span-5 bg-[#11161D] border-r border-slate-800/80 flex flex-col">
                        <div className="h-11 px-3 border-b border-slate-800/80 flex items-center justify-center gap-2 min-w-0">
                          <AppLogo
                            logoDataUrl={effectiveLogo}
                            appName={effectiveAppName}
                            accentColor={validAccent}
                            className={effectiveLogo ? 'h-7 w-auto max-w-[110px]' : 'h-5 w-5'}
                          />
                          {!effectiveLogo && (
                            <span className="text-xs font-bold text-slate-100 truncate">
                              {effectiveAppName}
                            </span>
                          )}
                        </div>
                        <div className="p-2 space-y-1 text-[11px]">
                          <div className="flex items-center gap-2 px-2 py-1.5 rounded text-slate-400">
                            <HardDrive className="h-3 w-3 shrink-0" />
                            <span className="truncate">Perangkat DVR/NVR</span>
                          </div>
                          <div
                            className="flex items-center gap-2 px-2 py-1.5 rounded font-medium"
                            style={{
                              backgroundColor: `${validAccent}22`,
                              color: validAccent,
                            }}
                          >
                            <Camera className="h-3 w-3 shrink-0" />
                            <span className="truncate">Live View ({defaultGrid}ch)</span>
                          </div>
                          <div className="flex items-center gap-2 px-2 py-1.5 rounded text-slate-400">
                            <Activity className="h-3 w-3 shrink-0" />
                            <span className="truncate">Monitoring</span>
                          </div>
                        </div>
                      </div>

                      {/* Mini Topbar + Viewport */}
                      <div className="col-span-7 flex flex-col">
                        <div className="h-11 px-3 border-b border-slate-800/80 flex items-center justify-between gap-2 bg-[#0B0F14]">
                          <div className="flex items-center gap-1 text-[11px] min-w-0">
                            <span className="text-slate-500 truncate max-w-[75px]">
                              {effectiveAppName}
                            </span>
                            <span className="text-slate-600" aria-hidden="true">
                              /
                            </span>
                            <span className="font-semibold text-slate-200 truncate">
                              Live View
                            </span>
                          </div>
                          <Globe className="h-3 w-3 text-slate-500 shrink-0" />
                        </div>
                        <div className="p-3 flex-1 flex flex-col justify-between gap-2">
                          <p className="text-[11px] text-slate-400 line-clamp-2 leading-relaxed">
                            {effectiveSubtitle}
                          </p>
                          <div className="grid grid-cols-2 gap-1.5">
                            {Array.from({ length: Math.min(4, defaultGrid) }).map((_, idx) => (
                              <div
                                key={idx}
                                className="h-8 rounded border border-slate-800 bg-[#11161D] flex items-center justify-between px-2 text-[10px] font-mono tabular-nums text-slate-500"
                              >
                                <span>CAM-0{idx + 1}</span>
                                <span>LIVE</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Surface 3: Login Screen Mockup */}
                {previewSurface !== 'console' && (
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-medium text-slate-400">
                      Tampilan Halaman Login
                    </p>
                    <div className="rounded-md border border-slate-800 bg-[#0B0F14] p-4 flex items-center justify-center">
                      <div className="w-full max-w-[270px] rounded-md border border-slate-800 bg-[#11161D] p-3.5 space-y-3">
                        <div className="flex items-center gap-2.5">
                          <AppLogo
                            logoDataUrl={effectiveLogo}
                            appName={effectiveAppName}
                            accentColor={validAccent}
                            className={effectiveLogo ? 'h-9 w-auto max-w-[140px]' : 'h-6 w-6'}
                          />
                          <div className="min-w-0">
                            {!effectiveLogo && (
                              <p className="text-xs font-bold text-slate-100 truncate">
                                {effectiveAppName}
                              </p>
                            )}
                            <p className="text-[10px] text-slate-400 truncate">
                              Masuk ke konsol monitoring
                            </p>
                          </div>
                        </div>
                        <div className="space-y-1.5">
                          <div className="h-6 rounded border border-slate-800 bg-[#0B0F14] px-2 flex items-center text-[10px] text-slate-500">
                            admin
                          </div>
                          <div className="h-6 rounded border border-slate-800 bg-[#0B0F14] px-2 flex items-center gap-1 text-[10px] text-slate-500">
                            <Lock className="h-2.5 w-2.5" />
                            <span>••••••••••</span>
                          </div>
                        </div>
                        <div
                          className="h-7 rounded text-[11px] font-medium text-white flex items-center justify-center"
                          style={{ backgroundColor: validAccent }}
                        >
                          Masuk
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div className="border-t border-slate-800 pt-3 text-[11px] text-slate-400 flex items-center justify-between gap-2">
                <span>
                  {hasPendingBrandingChanges
                    ? 'Draft berubah — klik "Simpan Pengaturan" untuk menerapkan.'
                    : 'Pratinjau sesuai dengan konfigurasi aktif di server.'}
                </span>
                <span className="font-mono tabular-nums text-slate-500 shrink-0">
                  {validAccent.toUpperCase()}
                </span>
              </div>
            </section>
          </div>

          {/* Row 2: Network Security Whitelist (ALLOWED_DEVICE_CIDRS) */}
          <section className="rounded border border-white/[0.08] bg-[#0E1218] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-3">
              <div className="flex items-center gap-2">
                <Shield className="h-4 w-4 text-blue-400" />
                <h3 className="text-sm font-semibold text-slate-100">
                  Keamanan Jaringan &amp; Whitelist IP DVR/NVR (SSRF Guard)
                </h3>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setAllowedCidrs('10.0.0.0/8,172.16.0.0/12,192.168.0.0/16')
                  }
                >
                  LAN Privat Saja
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => appendCidrToken('0.0.0.0/0')}
                >
                  Izinkan IP Publik WAN (0.0.0.0/0)
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
              <div className="lg:col-span-7 space-y-1.5">
                <Label htmlFor="allowed-cidrs-input">
                  Daftar CIDR / IP Perangkat Diizinkan (pisahkan dengan koma)
                </Label>
                <Input
                  id="allowed-cidrs-input"
                  value={allowedCidrs}
                  onChange={(e) => setAllowedCidrs(e.target.value)}
                  placeholder="10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,103.140.131.161/32"
                  className="font-mono text-xs"
                />
              </div>

              <div className="lg:col-span-5 flex items-end gap-2">
                <div className="flex-1 space-y-1.5">
                  <Label htmlFor="quick-add-cidr">Tambah IP Publik / Subnet Spesifik</Label>
                  <Input
                    id="quick-add-cidr"
                    value={newCidrToken}
                    onChange={(e) => setNewCidrToken(e.target.value)}
                    placeholder="Contoh: 103.140.131.161 atau 103.140.131.0/24"
                    className="font-mono text-xs"
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => appendCidrToken(newCidrToken)}
                  disabled={!newCidrToken.trim()}
                >
                  <Plus className="h-3.5 w-3.5 mr-1" />
                  Tambah
                </Button>
              </div>
            </div>

            <p className="text-xs text-slate-400">
              Jika DVR/NVR menggunakan IP publik atau port forwarding WAN (misalnya{' '}
              <span className="font-mono text-slate-200">103.140.131.161</span>), tambahkan IP
              tersebut atau aktifkan <span className="font-mono text-slate-200">0.0.0.0/0</span>{' '}
              lalu klik Simpan Pengaturan. Alamat loopback (<span className="font-mono">127.0.0.1</span>)
              dan metadata cloud (<span className="font-mono">169.254.169.254</span>) tetap diblokir permanen.
            </p>
          </section>

          {/* Row 3: Telegram Bot Integration */}
          <section className="rounded border border-white/[0.08] bg-[#0E1218] p-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-3">
              <div className="flex items-center gap-2">
                <Bell className="h-4 w-4 text-blue-400" />
                <h3 className="text-sm font-semibold text-slate-100">
                  Integrasi Bot Telegram (Notifikasi Realtime)
                </h3>
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={telegramEnabled}
                  onChange={(e) => setTelegramEnabled(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-700 bg-slate-900 text-blue-600"
                />
                <span>Aktifkan Bot</span>
              </label>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="space-y-4">
                <div className="rounded-md border border-slate-800/80 bg-[#0B0F14] px-3.5 py-2.5 text-xs text-slate-400 space-y-1">
                  <p>
                    1. Buat bot di Telegram melalui{' '}
                    <span className="font-mono text-slate-200">@BotFather</span> untuk memperoleh
                    Bot Token.
                  </p>
                  <p>
                    2. Tambahkan bot ke grup monitoring atau kirim pesan ke bot, lalu masukkan{' '}
                    <span className="font-mono text-slate-200">Chat ID</span> (mis.{' '}
                    <span className="font-mono text-slate-300">-1001234567890</span>).
                  </p>
                  <p className="text-slate-500">
                    Bot Token dienkripsi AES-256-GCM di server dan tidak pernah dikirim kembali ke
                    browser.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="tg-token-input">Bot Token Telegram</Label>
                    {currentSettings?.has_telegram_bot_token && !clearBotToken && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-mono text-emerald-400">
                        <CheckCircle2 className="h-3 w-3" />
                        Tersimpan ({currentSettings.telegram_bot_token_masked})
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <Input
                      id="tg-token-input"
                      type="password"
                      value={telegramBotToken}
                      onChange={(e) => {
                        setTelegramBotToken(e.target.value);
                        if (e.target.value.trim()) setClearBotToken(false);
                      }}
                      placeholder={
                        currentSettings?.has_telegram_bot_token && !clearBotToken
                          ? 'Biarkan kosong untuk mempertahankan token tersimpan'
                          : '123456789:ABCdef...'
                      }
                      className="font-mono text-xs"
                    />
                    {currentSettings?.has_telegram_bot_token && !clearBotToken && (
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => {
                          setClearBotToken(true);
                          setTelegramBotToken('');
                        }}
                        className="shrink-0 text-xs"
                      >
                        Hapus Token
                      </Button>
                    )}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="tg-chat-input">Chat ID / Group ID Tujuan</Label>
                  <Input
                    id="tg-chat-input"
                    value={telegramChatId}
                    onChange={(e) => setTelegramChatId(e.target.value)}
                    placeholder="-1001234567890 atau 987654321"
                    className="font-mono text-xs"
                  />
                </div>
              </div>

              <div className="flex flex-col justify-between gap-4">
                <div className="space-y-2">
                  <Label>Jenis Event yang Dikirim ke Telegram</Label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {EVENT_OPTIONS.map((opt) => (
                      <label
                        key={opt.id}
                        className="flex items-center gap-2.5 rounded-md border border-slate-800 bg-[#0B0F14] px-3 py-2 text-xs text-slate-200 cursor-pointer hover:border-slate-700"
                      >
                        <input
                          type="checkbox"
                          checked={notifyEvents.includes(opt.id)}
                          onChange={() => toggleEvent(opt.id)}
                          className="h-3.5 w-3.5 rounded border-slate-700 bg-slate-900 text-blue-600"
                        />
                        <span>{opt.label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="pt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800">
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={testTelegramMutation.isPending}
                    onClick={() => testTelegramMutation.mutate()}
                  >
                    <Send className="h-3.5 w-3.5 mr-2" />
                    {testTelegramMutation.isPending
                      ? 'Mengirim Uji...'
                      : 'Kirim Pesan Uji Telegram'}
                  </Button>

                  <span className="text-[11px] text-slate-500">
                    Klik Simpan Pengaturan agar perubahan aktif permanen.
                  </span>
                </div>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
