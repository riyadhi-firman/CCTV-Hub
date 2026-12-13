import { useEffect, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Pencil, Plus, Trash2, UserCheck, UserX } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '@/src/api/client';
import type { ChannelPublic, DevicePublic, UserPublic, UserRole } from '@/src/api/schema';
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
import { formatDateTime } from '@/src/lib/utils';

const userFormSchema = z.object({
  username: z.string().trim().min(3, 'Minimal 3 karakter').max(64),
  display_name: z.string().trim().min(2, 'Minimal 2 karakter').max(128),
  role: z.enum(['admin', 'operator', 'viewer']),
  is_active: z.boolean(),
  password: z.string().max(128).optional(),
});

type UserFormValues = z.infer<typeof userFormSchema>;

const ROLE_TEXT: Record<UserRole, string> = {
  admin: 'Administrator',
  operator: 'Operator',
  viewer: 'Viewer',
};

export function UsersPage() {
  const currentUser = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<UserPublic | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [deviceIds, setDeviceIds] = useState<string[]>([]);
  const [channelIds, setChannelIds] = useState<string[]>([]);

  const usersQuery = useQuery({
    queryKey: ['users'],
    queryFn: () => apiClient.listUsers(),
  });
  const devicesQuery = useQuery({ queryKey: ['devices'], queryFn: () => apiClient.listDevices() });
  const channelsQuery = useQuery({
    queryKey: ['access-channels', devicesQuery.data?.map((d) => d.id)],
    enabled: Boolean(devicesQuery.data),
    queryFn: async () => (await Promise.all((devicesQuery.data ?? []).map((d) => apiClient.listDeviceChannels(d.id)))).flat(),
  });
  const accessQuery = useQuery({
    queryKey: ['user-access', editingUser?.id],
    queryFn: () => apiClient.getUserAccess(editingUser!.id),
    enabled: Boolean(editingUser && dialogOpen),
  });

  const form = useForm<UserFormValues>({
    resolver: zodResolver(userFormSchema),
    defaultValues: {
      username: '',
      display_name: '',
      role: 'operator',
      is_active: true,
      password: '',
    },
  });

  useEffect(() => {
    setFormError(null);
    if (editingUser) {
      form.reset({
        username: editingUser.username,
        display_name: editingUser.display_name,
        role: editingUser.role,
        is_active: editingUser.is_active,
        password: '',
      });
    } else {
      form.reset({
        username: '',
        display_name: '',
        role: 'operator',
        is_active: true,
        password: '',
      });
    }
  }, [editingUser, dialogOpen, form]);

  useEffect(() => {
    setDeviceIds(accessQuery.data?.device_ids ?? []);
    setChannelIds(accessQuery.data?.channel_ids ?? []);
  }, [accessQuery.data]);

  const saveMutation = useMutation({
    mutationFn: async (values: UserFormValues) => {
      if (editingUser) {
        const updated = await apiClient.updateUser(editingUser.id, {
          display_name: values.display_name,
          role: values.role,
          is_active: values.is_active,
          ...(values.password && values.password.length >= 8 ? { password: values.password } : {}),
        });
        if (values.role !== 'admin') await apiClient.updateUserAccess(updated.id, { device_ids: deviceIds, channel_ids: channelIds });
        return updated;
      }
      if (!values.password || values.password.length < 8) {
        throw new Error('Password minimal 8 karakter untuk akun baru');
      }
      const created = await apiClient.createUser({
        username: values.username,
        display_name: values.display_name,
        password: values.password,
        role: values.role,
      });
      if (values.role !== 'admin') await apiClient.updateUserAccess(created.id, { device_ids: deviceIds, channel_ids: channelIds });
      return created;
    },

    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users'] });
      queryClient.invalidateQueries({ queryKey: ['audit-logs'] });
      toast.success(editingUser ? 'Pengguna diperbarui' : 'Pengguna baru dibuat');
      setDialogOpen(false);
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : 'Gagal menyimpan pengguna');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiClient.deleteUser(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users'] });
      queryClient.invalidateQueries({ queryKey: ['audit-logs'] });
      toast.success('Pengguna dihapus');
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Gagal menghapus pengguna');
    },
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-100 tracking-tight">Manajemen User</h2>
          <p className="mt-1 text-sm text-slate-400">
            Atur peran akses Administrator, Operator, dan Viewer untuk konsol CCTV Hub.
          </p>
        </div>

        <Button
          onClick={() => {
            setEditingUser(null);
            setDialogOpen(true);
          }}
        >
          <Plus className="h-4 w-4" />
          <span>Tambah User</span>
        </Button>
      </div>

      <div className="rounded border border-white/[0.08] bg-[#0E1218] overflow-hidden">
        {usersQuery.isLoading ? (
          <div className="p-6 space-y-3">
            {[1, 2].map((i) => (
              <div key={i} className="h-11 rounded bg-white/[0.05] animate-pulse" />
            ))}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-white/[0.08] text-xs font-medium text-slate-400 bg-[#0B0E14]">
                  <th className="py-3 px-4">Nama & Username</th>
                  <th className="py-3 px-4">Peran</th>
                  <th className="py-3 px-4">Status Akun</th>
                  <th className="py-3 px-4">Dibuat</th>
                  <th className="py-3 px-4 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-sm">
                {(usersQuery.data ?? []).map((u) => (
                  <tr key={u.id} className="hover:bg-slate-800/30 transition-colors">
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-100">{u.display_name}</div>
                      <div className="text-xs font-mono text-slate-400">{u.username}</div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-300">
                      {ROLE_TEXT[u.role]}
                    </td>
                    <td className="py-3 px-4">
                      {u.is_active ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400">
                          <UserCheck className="h-3.5 w-3.5" />
                          Aktif
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400">
                          <UserX className="h-3.5 w-3.5" />
                          Nonaktif
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-400 tabular-nums whitespace-nowrap">
                      {formatDateTime(u.created_at)}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Edit ${u.username}`}
                          onClick={() => {
                            setEditingUser(u);
                            setDialogOpen(true);
                          }}
                        >
                          <Pencil className="h-4 w-4 text-slate-400" />
                        </Button>
                        {u.id !== currentUser?.id && (
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Hapus ${u.username}`}
                            onClick={() => deleteMutation.mutate(u.id)}
                          >
                            <Trash2 className="h-4 w-4 text-red-400" />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingUser ? 'Edit Akun Pengguna' : 'Tambah Akun Baru'}</DialogTitle>
            <DialogDescription>
              Password di-hash menggunakan Argon2id di backend Rust dan tidak dapat dilihat kembali.
            </DialogDescription>
          </DialogHeader>

          {formError && (
            <div
              role="alert"
              className="mb-4 rounded-md border border-red-900/60 bg-red-950/40 px-3.5 py-2.5 text-sm text-red-300"
            >
              {formError}
            </div>
          )}

          <form onSubmit={form.handleSubmit((v) => saveMutation.mutate(v))} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="u-username">Username</Label>
              <Input
                id="u-username"
                disabled={Boolean(editingUser)}
                {...form.register('username')}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="u-display">Nama Tampilan</Label>
              <Input id="u-display" {...form.register('display_name')} />
            </div>

            <div className="space-y-1.5">
              <Label>Peran Akses</Label>
              <Controller
                control={form.control}
                name="role"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="admin">Administrator (Penuh)</SelectItem>
                      <SelectItem value="operator">Operator (Kelola Perangkat & PTZ)</SelectItem>
                      <SelectItem value="viewer">Viewer (Pantau & Playback)</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              />
            </div>

            {(!editingUser || form.watch('role') !== 'admin') && (
              <div className="max-h-56 space-y-3 overflow-y-auto rounded-md border border-slate-800 bg-[#0B0F14] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-slate-400">Pilih DVR/NVR dan channel yang boleh diakses. Akses DVR memberi akses semua channel perangkat.</p>
                  <div className="flex gap-2">
                    <Button type="button" variant="ghost" size="sm" onClick={() => setDeviceIds((devicesQuery.data ?? []).map((d) => d.id))}>Pilih semua DVR/NVR</Button>
                    <Button type="button" variant="ghost" size="sm" onClick={() => setChannelIds((channelsQuery.data ?? []).map((c) => c.id))}>Pilih semua channel</Button>
                  </div>
                </div>
                <p className="text-xs font-medium text-blue-300">{deviceIds.length} DVR/NVR · {channelIds.length} channel dipilih</p>
                {(devicesQuery.data ?? []).map((device) => {
                  const deviceChannels = (channelsQuery.data ?? []).filter((c) => c.device_id === device.id);
                  const deviceChecked = deviceIds.includes(device.id);
                  return <div key={device.id} className="space-y-2"><label className="flex items-center gap-2 text-sm text-slate-200"><input type="checkbox" checked={deviceChecked} onChange={(e) => setDeviceIds((ids) => e.target.checked ? [...ids, device.id] : ids.filter((id) => id !== device.id))} />{device.name}<span className="text-xs text-slate-500">DVR/NVR</span></label><div className="ml-6 grid grid-cols-1 gap-1 sm:grid-cols-2">{deviceChannels.map((channel) => <label key={channel.id} className="flex items-center gap-2 text-xs text-slate-400"><input type="checkbox" checked={channelIds.includes(channel.id)} onChange={(e) => setChannelIds((ids) => e.target.checked ? [...ids, channel.id] : ids.filter((id) => id !== channel.id))} />{channel.name}</label>)}</div></div>;
                })}
                <Button type="button" variant="ghost" size="sm" onClick={() => { setDeviceIds([]); setChannelIds([]); }}>Hapus semua akses</Button>
              </div>
            )}

            {editingUser && (
              <div className="flex items-center gap-2 pt-1">
                <input
                  id="u-active"
                  type="checkbox"
                  className="h-4 w-4 rounded border-slate-700 bg-slate-950 text-blue-600"
                  disabled={editingUser.id === currentUser?.id}
                  {...form.register('is_active')}
                />
                <Label htmlFor="u-active" className="text-sm text-slate-300">
                  Akun aktif
                </Label>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="u-pass">
                {editingUser ? 'Reset Password (opsional, min. 8 karakter)' : 'Password (min. 8 karakter)'}
              </Label>
              <Input
                id="u-pass"
                type="password"
                autoComplete="new-password"
                {...form.register('password')}
              />
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
                Batal
              </Button>
              <Button type="submit" disabled={saveMutation.isPending}>
                <CheckCircle2 className="h-4 w-4" />
                <span>{saveMutation.isPending ? 'Menyimpan...' : 'Simpan'}</span>
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
