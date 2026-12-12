import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Server } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient, ApiError, getServerUrl, setServerUrl } from '@/src/api/client';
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
  const queryClient = useQueryClient();
  const setSession = useAuthStore((s) => s.setSession);
  const accessToken = useAuthStore((s) => s.accessToken);
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [showServerConfig, setShowServerConfig] = useState<boolean>(() => Boolean(getServerUrl()));
  const [serverUrlInput, setServerUrlInput] = useState<string>(() => getServerUrl());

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

  const handleSaveServerUrl = async () => {
    const trimmed = serverUrlInput.trim();
    if (trimmed && !/^https?:\/\/.+/i.test(trimmed)) {
      toast.error('URL server harus diawali http:// atau https://');
      return;
    }
    const saved = setServerUrl(trimmed);
    setServerUrlInput(saved);
    toast.success(
      saved ? `Alamat server disetel ke ${saved}` : 'Kembali menggunakan server default',
    );
    void queryClient.invalidateQueries({ queryKey: ['public-settings'] });
    await checkBootstrap();
  };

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
    <div className="min-h-screen bg-[#0B0F14] flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-md rounded-lg border border-slate-800 bg-[#11161D] p-8">
        <div className="mb-6">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <AppLogo
                logoDataUrl={logoDataUrl}
                appName={appName}
                accentColor={accentColor}
                className="h-6 w-6"
              />
              <span className="text-xl font-bold tracking-tight text-slate-100 truncate">
                {appName}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowServerConfig((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-900/70 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              <Server className="h-3.5 w-3.5 text-slate-400" />
              <span>Server</span>
            </button>
          </div>

          {showServerConfig && (
            <div className="mb-4 rounded-md border border-slate-800 bg-[#0B0F14] p-3 space-y-2">
              <Label htmlFor="server-url-input" className="text-xs text-slate-300">
                Alamat Server CCTV Hub (Opsional / APK Android)
              </Label>
              <div className="flex items-center gap-2">
                <Input
                  id="server-url-input"
                  value={serverUrlInput}
                  onChange={(e) => setServerUrlInput(e.target.value)}
                  placeholder="http://192.168.1.10:3000"
                  className="text-xs font-mono"
                />
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => void handleSaveServerUrl()}
                  className="shrink-0 text-xs px-3"
                >
                  Simpan
                </Button>
              </div>
              <p className="text-[11px] text-slate-500">
                Kosongkan bila diakses dari browser web yang sama dengan server.
              </p>
            </div>
          )}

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
  );
}
