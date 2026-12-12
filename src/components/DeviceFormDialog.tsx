import { useEffect, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient, ApiError } from '@/src/api/client';
import type { DeviceProtocol, DevicePublic } from '@/src/api/schema';
import { useAuthStore } from '@/src/store/authStore';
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

const deviceFormSchema = z.object({
  name: z.string().trim().min(1, 'Nama perangkat wajib diisi').max(128),
  host: z.string().trim().min(1, 'Alamat IP / Host wajib diisi').max(255),
  port: z.number().int().min(1, 'Port 1-65535').max(65535, 'Port 1-65535'),
  rtsp_port: z.number().int().min(1, 'Port 1-65535').max(65535, 'Port 1-65535'),
  protocol: z.enum(['auto', 'onvif', 'isapi', 'dahua', 'rtsp']),
  brand: z.string().trim().max(64).optional(),
  username: z.string().trim().min(1, 'Username DVR/NVR wajib diisi').max(128),
  password: z.string().max(256).optional(),
});

type DeviceFormValues = z.infer<typeof deviceFormSchema>;

interface DeviceFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingDevice: DevicePublic | null;
}

export function DeviceFormDialog({
  open,
  onOpenChange,
  editingDevice,
}: DeviceFormDialogProps) {
  const queryClient = useQueryClient();
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin');
  const [formError, setFormError] = useState<string | null>(null);

  const form = useForm<DeviceFormValues>({
    resolver: zodResolver(deviceFormSchema),
    defaultValues: {
      name: '',
      host: '',
      port: 80,
      rtsp_port: 554,
      protocol: 'auto',
      brand: '',
      username: 'admin',
      password: '',
    },
  });

  useEffect(() => {
    setFormError(null);
    if (editingDevice) {
      form.reset({
        name: editingDevice.name,
        host: editingDevice.host,
        port: editingDevice.port,
        rtsp_port: editingDevice.rtsp_port,
        protocol: editingDevice.protocol,
        brand: editingDevice.brand ?? '',
        username: editingDevice.username,
        password: '',
      });
    } else {
      form.reset({
        name: '',
        host: '',
        port: 80,
        rtsp_port: 554,
        protocol: 'auto',
        brand: '',
        username: 'admin',
        password: '',
      });
    }
  }, [editingDevice, open, form]);

  const mutation = useMutation({
    mutationFn: async (values: DeviceFormValues) => {
      if (editingDevice) {
        return apiClient.updateDevice(editingDevice.id, {
          name: values.name,
          host: values.host,
          port: values.port,
          rtsp_port: values.rtsp_port,
          protocol: values.protocol as DeviceProtocol,
          brand: values.brand ? values.brand : null,
          username: values.username,
          ...(values.password && values.password.length > 0
            ? { password: values.password }
            : {}),
        });
      }
      if (!values.password || values.password.length === 0) {
        throw new ApiError(400, 'BAD_REQUEST', 'Password perangkat wajib diisi');
      }
      return apiClient.createDevice({
        name: values.name,
        host: values.host,
        port: values.port,
        rtsp_port: values.rtsp_port,
        protocol: values.protocol as DeviceProtocol,
        brand: values.brand || null,
        username: values.username,
        password: values.password,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['devices'] });
      queryClient.invalidateQueries({ queryKey: ['audit-logs'] });
      toast.success(
        editingDevice
          ? 'Perangkat DVR/NVR berhasil diperbarui'
          : 'Perangkat DVR/NVR berhasil ditambahkan',
      );
      onOpenChange(false);
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : 'Gagal menyimpan perangkat');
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
      setFormError(null);
      toast.success(`Rentang ${entry} diizinkan. Silakan klik Simpan kembali.`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Gagal memperbarui whitelist jaringan');
    },
  });

  const blockedIpMatch = formError?.match(/\bIP\s+([0-9a-fA-F:.]+)\s+berada di luar/i);
  const isCidrBlockedError = Boolean(
    formError &&
      (formError.includes('ALLOWED_DEVICE_CIDRS') ||
        formError.includes('di luar rentang jaringan CCTV')),
  );
  const suggestedCidrEntry = blockedIpMatch?.[1]
    ? blockedIpMatch[1].includes(':')
      ? `${blockedIpMatch[1]}/128`
      : `${blockedIpMatch[1]}/32`
    : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {editingDevice ? 'Edit Perangkat DVR/NVR' : 'Tambah DVR / NVR Baru'}
          </DialogTitle>
          <DialogDescription>
            Kredensial dienkripsi dengan AES-256-GCM di server dan tidak pernah dikirim ulang ke
            browser. Mendukung IP LAN, VPN, atau IP publik yang diizinkan di Pengaturan.
          </DialogDescription>
        </DialogHeader>

        {formError && (
          <div
            role="alert"
            className="mb-4 rounded-md border border-red-900/60 bg-red-950/40 px-3.5 py-3 text-sm text-red-300 space-y-2"
          >
            <div className="flex items-start gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-red-400" />
              <span>{formError}</span>
            </div>
            {isCidrBlockedError && isAdmin && (
              <div className="pt-1 border-t border-red-900/40 flex flex-wrap items-center gap-2 text-xs">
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

        <form onSubmit={form.handleSubmit((v) => mutation.mutate(v))} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="dev-name">Nama Lokasi / Perangkat</Label>
              <Input
                id="dev-name"
                placeholder="NVR Lobi Utama"
                {...form.register('name')}
              />
              {form.formState.errors.name && (
                <p className="text-xs text-red-400">{form.formState.errors.name.message}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="dev-host">IP Address / Host DVR/NVR</Label>
              <Input
                id="dev-host"
                placeholder="192.168.1.64 atau IP Publik"
                className="font-mono"
                {...form.register('host')}
              />
              {form.formState.errors.host && (
                <p className="text-xs text-red-400">{form.formState.errors.host.message}</p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="dev-port">Port HTTP/ONVIF</Label>
                <Input
                  id="dev-port"
                  type="number"
                  className="font-mono"
                  {...form.register('port', { valueAsNumber: true })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="dev-rtsp">Port RTSP</Label>
                <Input
                  id="dev-rtsp"
                  type="number"
                  className="font-mono"
                  {...form.register('rtsp_port', { valueAsNumber: true })}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Protokol Deteksi</Label>
              <Controller
                control={form.control}
                name="protocol"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger>
                      <SelectValue placeholder="Pilih protokol" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="auto">Otomatis (ONVIF → ISAPI → Dahua → RTSP)</SelectItem>
                      <SelectItem value="onvif">ONVIF</SelectItem>
                      <SelectItem value="isapi">Hikvision ISAPI</SelectItem>
                      <SelectItem value="dahua">Dahua HTTP API</SelectItem>
                      <SelectItem value="rtsp">RTSP Generik</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="dev-brand">Merek (Opsional)</Label>
              <Input
                id="dev-brand"
                placeholder="Hikvision / Dahua / Uniview"
                {...form.register('brand')}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="dev-user">Username Perangkat</Label>
              <Input
                id="dev-user"
                autoComplete="off"
                {...form.register('username')}
              />
              {form.formState.errors.username && (
                <p className="text-xs text-red-400">{form.formState.errors.username.message}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="dev-pass">
                {editingDevice ? 'Password Baru (opsional)' : 'Password Perangkat'}
              </Label>
              <Input
                id="dev-pass"
                type="password"
                autoComplete="new-password"
                placeholder={editingDevice ? 'Kosongkan jika tidak diubah' : '••••••••'}
                {...form.register('password')}
              />
            </div>
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Batal
            </Button>
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending
                ? 'Menyimpan...'
                : editingDevice
                  ? 'Simpan Perubahan'
                  : 'Simpan Perangkat'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
