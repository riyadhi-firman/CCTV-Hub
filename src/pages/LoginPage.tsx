import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { apiClient, ApiError } from '@/src/api/client';
import { AppLogo } from '@/src/components/AppLogo';
import { useAuthStore } from '@/src/store/authStore';
import { Button, Input, Label } from '@/src/components/ui/primitives';

const loginSchema = z.object({
  username: z.string().trim().min(1, 'Username wajib diisi'),
  password: z.string().min(1, 'Password wajib diisi'),
});

const bootstrapSchema = z
  .object({
    username: z
      .string()
      .trim()
      .min(3, 'Username minimal 3 karakter')
      .max(64, 'Maksimal 64 karakter'),
    display_name: z.string().trim().min(2, 'Nama tampilan minimal 2 karakter'),
    password: z.string().min(10, 'Password admin minimal 10 karakter'),
    confirm_password: z.string().min(1, 'Konfirmasi password wajib diisi'),
  })
  .refine((data) => data.password === data.confirm_password, {
    message: 'Konfirmasi password tidak cocok',
    path: ['confirm_password'],
  });

type LoginFormValues = z.infer<typeof loginSchema>;
type BootstrapFormValues = z.infer<typeof bootstrapSchema>;

export function LoginPage() {
  const navigate = useNavigate();
  const setSession = useAuthStore((s) => s.setSession);
  const accessToken = useAuthStore((s) => s.accessToken);
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);

  const brandingQuery = useQuery({
    queryKey: ['public-settings'],
    queryFn: apiClient.getPublicSettings,
    staleTime: 60_000,
  });
  const appName = brandingQuery.data?.app_name || 'CCTV Hub';
  const logoDataUrl = brandingQuery.data?.logo_data_url ?? null;
  const accentColor = brandingQuery.data?.accent_color || '#3B82F6';

  const checkBootstrap = useCallback(async () => {
    setNeedsSetup(null);
    setServerError(null);
    try {
      const res = await apiClient.getBootstrapStatus();
      setNeedsSetup(res.needs_setup);
    } catch {
      setNeedsSetup(false);
    }
  }, []);

  useEffect(() => {
    if (accessToken) {
      navigate('/devices', { replace: true });
      return;
    }
    void checkBootstrap();
  }, [accessToken, navigate, checkBootstrap]);

  const loginForm = useForm<LoginFormValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { username: '', password: '' },
  });

  const bootstrapForm = useForm<BootstrapFormValues>({
    resolver: zodResolver(bootstrapSchema),
    defaultValues: {
      username: 'admin',
      display_name: 'Administrator',
      password: '',
      confirm_password: '',
    },
  });

  const handleLogin = async (values: LoginFormValues) => {
    setServerError(null);
    try {
      const auth = await apiClient.login(values);
      setSession(auth);
      toast.success(`Selamat datang, ${auth.user.display_name}`);
      navigate('/devices', { replace: true });
    } catch (err) {
      const msg =
        err instanceof ApiError ? err.message : 'Gagal menghubungi server autentikasi';
      setServerError(msg);
    }
  };

  const handleBootstrap = async (values: BootstrapFormValues) => {
    setServerError(null);
    try {
      const auth = await apiClient.bootstrapAdmin({
        username: values.username,
        display_name: values.display_name,
        password: values.password,
      });
      setSession(auth);
      toast.success('Akun Administrator awal berhasil dibuat');
      navigate('/devices', { replace: true });
    } catch (err) {
      const msg =
        err instanceof ApiError ? err.message : 'Gagal membuat akun Administrator awal';
      setServerError(msg);
    }
  };

  return (
    <div className="min-h-screen bg-[#07090D] text-slate-100 grid lg:grid-cols-[1.1fr_0.9fr]">
      {/* Left Control-Room Telemetry Panel */}
      <div className="hidden lg:flex flex-col justify-between border-r border-white/[0.08] bg-[#0B0E14] p-12 relative overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-20"
          style={{
            backgroundImage:
              'linear-gradient(to right, rgba(255,255,255,0.05) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.05) 1px, transparent 1px)',
            backgroundSize: '36px 36px',
          }}
        />
        <div className="relative z-10 flex items-center gap-3">
          <AppLogo
            logoDataUrl={logoDataUrl}
            appName={appName}
            accentColor={accentColor}
            className={logoDataUrl ? 'h-11 w-auto max-w-[220px]' : 'h-8 w-8'}
          />
          {!logoDataUrl && <span className="text-lg font-bold tracking-tight">{appName}</span>}
          <span className="ml-2 rounded border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] font-mono uppercase tracking-wider text-sky-300">
            VMS Console
          </span>
        </div>

        <div className="relative z-10 max-w-md space-y-5">
          <h2 className="text-3xl font-bold tracking-tight text-white leading-tight">
            Pemantauan DVR &amp; NVR Terpusat Tanpa Duplikasi Rekaman
          </h2>
          <p className="text-sm text-slate-400 leading-relaxed">
            Akses live multi-kamera, kontrol PTZ, playback segmen langsung dari penyimpanan
            NVR/DVR, dan notifikasi event real-time dalam satu konsol operator.
          </p>
          <div className="grid grid-cols-2 gap-3 pt-2">
            {[
              ['Protokol', 'ONVIF · ISAPI · Dahua · RTSP'],
              ['Streaming', 'MediaMTX HLS · AAC Audio'],
              ['Keamanan', 'JWT + RBAC · AES-256-GCM'],
              ['Arsitektur', 'Viewer-Only · Zero Disk Rec'],
            ].map(([k, v]) => (
              <div
                key={k}
                className="rounded border border-white/[0.08] bg-[#0E1218]/90 px-3.5 py-2.5"
              >
                <p className="text-[10px] font-mono uppercase tracking-wider text-slate-500">
                  {k}
                </p>
                <p className="mt-0.5 text-xs font-medium text-slate-200">{v}</p>
              </div>
            ))}
          </div>
        </div>

        <p className="relative z-10 text-xs font-mono text-slate-500">
          {appName} · Operator Surveillance Terminal
        </p>
      </div>

      {/* Right Authentication Panel */}
      <div className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-sm">
          <div className="mb-7">
            <div className="flex items-center gap-2.5 mb-5 lg:hidden">
              <AppLogo
                logoDataUrl={logoDataUrl}
                appName={appName}
                accentColor={accentColor}
                className={logoDataUrl ? 'h-10 w-auto max-w-[200px]' : 'h-8 w-8'}
              />
              {!logoDataUrl && (
                <span className="text-lg font-bold tracking-tight text-slate-100 truncate">
                  {appName}
                </span>
              )}
            </div>

          {needsSetup ? (
            <>
              <h1 className="text-lg font-semibold text-slate-100">
                Konfigurasi Administrator Awal
              </h1>
              <p className="mt-1 text-sm text-slate-400">
                Buat akun admin pertama untuk mulai mengelola perangkat DVR/NVR dan operator.
              </p>
            </>
          ) : (
            <>
              <h1 className="text-lg font-semibold text-slate-100">Masuk ke Konsol Monitoring</h1>
              <p className="mt-1 text-sm text-slate-400">
                Gunakan kredensial operator atau administrator yang terdaftar.
              </p>
            </>
          )}
        </div>

        {serverError && (
          <div
            role="alert"
            className="mb-5 rounded-md border border-red-900/60 bg-red-950/40 px-3.5 py-2.5 text-sm text-red-300"
          >
            {serverError}
          </div>
        )}

        {needsSetup === null ? (
          <div className="space-y-4 py-4">
            <div className="h-10 rounded-md bg-slate-800/60 animate-pulse" />
            <div className="h-10 rounded-md bg-slate-800/60 animate-pulse" />
            <div className="h-10 rounded-md bg-slate-800/60 animate-pulse" />
          </div>
        ) : needsSetup ? (
          <form onSubmit={bootstrapForm.handleSubmit(handleBootstrap)} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="boot-username">Username Admin</Label>
              <Input
                id="boot-username"
                autoComplete="username"
                {...bootstrapForm.register('username')}
              />
              {bootstrapForm.formState.errors.username && (
                <p className="text-xs text-red-400">
                  {bootstrapForm.formState.errors.username.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="boot-display">Nama Tampilan</Label>
              <Input id="boot-display" {...bootstrapForm.register('display_name')} />
              {bootstrapForm.formState.errors.display_name && (
                <p className="text-xs text-red-400">
                  {bootstrapForm.formState.errors.display_name.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="boot-password">Password (minimal 10 karakter)</Label>
              <Input
                id="boot-password"
                type="password"
                autoComplete="new-password"
                {...bootstrapForm.register('password')}
              />
              {bootstrapForm.formState.errors.password && (
                <p className="text-xs text-red-400">
                  {bootstrapForm.formState.errors.password.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="boot-confirm">Konfirmasi Password</Label>
              <Input
                id="boot-confirm"
                type="password"
                autoComplete="new-password"
                {...bootstrapForm.register('confirm_password')}
              />
              {bootstrapForm.formState.errors.confirm_password && (
                <p className="text-xs text-red-400">
                  {bootstrapForm.formState.errors.confirm_password.message}
                </p>
              )}
            </div>

            <Button
              type="submit"
              className="w-full mt-2"
              disabled={bootstrapForm.formState.isSubmitting}
            >
              {bootstrapForm.formState.isSubmitting
                ? 'Menyiapkan Akun...'
                : 'Buat Akun Administrator'}
            </Button>
          </form>
        ) : (
          <form onSubmit={loginForm.handleSubmit(handleLogin)} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="login-username">Username</Label>
              <Input
                id="login-username"
                autoComplete="username"
                placeholder="admin"
                {...loginForm.register('username')}
              />
              {loginForm.formState.errors.username && (
                <p className="text-xs text-red-400">
                  {loginForm.formState.errors.username.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="login-password">Password</Label>
              <Input
                id="login-password"
                type="password"
                autoComplete="current-password"
                {...loginForm.register('password')}
              />
              {loginForm.formState.errors.password && (
                <p className="text-xs text-red-400">
                  {loginForm.formState.errors.password.message}
                </p>
              )}
            </div>

            <Button
              type="submit"
              className="w-full mt-2"
              disabled={loginForm.formState.isSubmitting}
            >
              {loginForm.formState.isSubmitting ? 'Memverifikasi...' : 'Masuk'}
            </Button>
          </form>
        )}
        </div>
      </div>
    </div>
  );
}
