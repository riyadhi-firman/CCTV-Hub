import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Loader2, MinusCircle, PlusCircle, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient, ApiError } from '@/src/api/client';
import type { DevicePublic, ProbeChannelPreview, ResyncDiffResponse } from '@/src/api/schema';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
} from '@/src/components/ui/primitives';

interface ResyncDeviceDialogProps {
  device: DevicePublic | null;
  onOpenChange: (open: boolean) => void;
}

interface AddedDraft extends ProbeChannelPreview {
  include: boolean;
  customName: string;
}

export function ResyncDeviceDialog({ device, onOpenChange }: ResyncDeviceDialogProps) {
  const queryClient = useQueryClient();
  const [diff, setDiff] = useState<ResyncDiffResponse | null>(null);
  const [addedDrafts, setAddedDrafts] = useState<AddedDraft[]>([]);
  const [removeNumbers, setRemoveNumbers] = useState<Set<number>>(new Set());
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const previewMutation = useMutation({
    mutationFn: (id: string) => apiClient.resyncPreview(id),
    onSuccess: (res) => {
      setDiff(res);
      setErrorMsg(null);
      setAddedDrafts(
        res.added.map((ch) => ({
          ...ch,
          include: true,
          customName: ch.name,
        })),
      );
      setRemoveNumbers(new Set(res.removed.map((r) => r.channel_number)));
    },
    onError: (err) => {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Gagal menghubungi DVR/NVR untuk sinkronisasi',
      );
    },
  });

  useEffect(() => {
    if (device) {
      setDiff(null);
      setErrorMsg(null);
      previewMutation.mutate(device.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device?.id]);

  const applyMutation = useMutation({
    mutationFn: () => {
      if (!device || !diff) throw new Error('Tidak ada data sinkronisasi');
      return apiClient.resyncApply(device.id, {
        add_channels: addedDrafts
          .filter((a) => a.include)
          .map((a) => ({
            channel_number: a.channel_number,
            external_token: a.external_token,
            name: a.customName.trim() || a.name,
            codec: a.codec,
            resolution: a.resolution,
            fps: a.fps,
            main_stream_url: a.main_stream_preview,
            sub_stream_url: a.sub_stream_preview,
            ptz_supported: a.ptz_supported,
            is_enabled: true,
          })),
        remove_channel_numbers: Array.from(removeNumbers),
        update_channels: diff.updated.map((u) => ({
          channel_number: u.channel_number,
          external_token: u.external_token,
          name: u.name,
          codec: u.codec,
          resolution: u.resolution,
          fps: u.fps,
          main_stream_url: u.main_stream_preview,
          sub_stream_url: u.sub_stream_preview,
          ptz_supported: u.ptz_supported,
          is_enabled: true,
        })),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['devices'] });
      queryClient.invalidateQueries({ queryKey: ['device-channels', device?.id] });
      queryClient.invalidateQueries({ queryKey: ['audit-logs'] });
      toast.success('Sinkronisasi channel berhasil diterapkan');
      onOpenChange(false);
    },
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal menerapkan sinkronisasi');
    },
  });

  const hasChanges =
    diff !== null &&
    (addedDrafts.some((a) => a.include) || removeNumbers.size > 0 || diff.updated.length > 0);

  return (
    <Dialog open={Boolean(device)} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Sinkronisasi Ulang Channel — {device?.name}</DialogTitle>
          <DialogDescription>
            Membandingkan daftar kamera langsung di DVR/NVR ({device?.host}:{device?.port}) dengan
            daftar tersimpan di CCTV Hub.
          </DialogDescription>
        </DialogHeader>

        {previewMutation.isPending ? (
          <div className="py-10 flex flex-col items-center justify-center text-slate-400">
            <Loader2 className="h-6 w-6 animate-spin text-blue-500 mb-3" />
            <p className="text-sm">Memindai ulang channel dari DVR/NVR...</p>
          </div>
        ) : errorMsg ? (
          <div className="space-y-4">
            <div
              role="alert"
              className="rounded-md border border-red-900/60 bg-red-950/40 px-3.5 py-2.5 text-sm text-red-300"
            >
              {errorMsg}
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Tutup
              </Button>
              {device && (
                <Button onClick={() => previewMutation.mutate(device.id)}>
                  <RefreshCw className="h-4 w-4" />
                  <span>Coba Lagi</span>
                </Button>
              )}
            </div>
          </div>
        ) : diff ? (
          <div className="space-y-5">
            <div className="text-xs text-slate-400 tabular-nums">
              Protokol: <span className="text-slate-200 font-mono">{diff.protocol.toUpperCase()}</span>{' '}
              · +{diff.added.length} baru · -{diff.removed.length} hilang · ~{diff.updated.length}{' '}
              diperbarui · {diff.unchanged_count} tidak berubah
            </div>

            {addedDrafts.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-emerald-400 flex items-center gap-1.5">
                  <PlusCircle className="h-3.5 w-3.5" />
                  Channel Baru Ditemukan ({addedDrafts.length})
                </h4>
                <div className="divide-y divide-slate-800 rounded border border-slate-800 bg-slate-950/60">
                  {addedDrafts.map((ch, idx) => (
                    <div key={ch.channel_number} className="p-3 flex items-center gap-3">
                      <input
                        type="checkbox"
                        checked={ch.include}
                        onChange={(e) => {
                          const next = [...addedDrafts];
                          next[idx] = { ...ch, include: e.target.checked };
                          setAddedDrafts(next);
                        }}
                        className="h-4 w-4 rounded border-slate-700 bg-slate-900"
                      />
                      <div className="flex-1 min-w-0 space-y-1">
                        <Input
                          value={ch.customName}
                          onChange={(e) => {
                            const next = [...addedDrafts];
                            next[idx] = { ...ch, customName: e.target.value };
                            setAddedDrafts(next);
                          }}
                          className="h-8 text-sm"
                        />
                        <div className="text-xs font-mono text-slate-400">
                          CH {ch.channel_number} · {ch.codec}
                          {ch.resolution ? ` · ${ch.resolution}` : ''}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {diff.removed.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-red-400 flex items-center gap-1.5">
                  <MinusCircle className="h-3.5 w-3.5" />
                  Channel Hilang dari DVR/NVR ({diff.removed.length})
                </h4>
                <div className="divide-y divide-slate-800 rounded border border-slate-800 bg-slate-950/60">
                  {diff.removed.map((ch) => (
                    <label
                      key={ch.id}
                      className="p-3 flex items-center gap-3 text-sm cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={removeNumbers.has(ch.channel_number)}
                        onChange={(e) => {
                          const next = new Set(removeNumbers);
                          if (e.target.checked) next.add(ch.channel_number);
                          else next.delete(ch.channel_number);
                          setRemoveNumbers(next);
                        }}
                        className="h-4 w-4 rounded border-slate-700 bg-slate-900"
                      />
                      <span className="text-slate-200">{ch.name}</span>
                      <span className="text-xs font-mono text-slate-500">
                        CH {ch.channel_number}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {!hasChanges && diff.added.length === 0 && diff.removed.length === 0 && diff.updated.length === 0 && (
              <div className="rounded border border-slate-800 bg-slate-950/60 p-6 text-center text-sm text-slate-300">
                Seluruh {diff.unchanged_count} channel sudah sinkron dengan perangkat DVR/NVR.
              </div>
            )}

            <div className="flex justify-end gap-3 pt-2">
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Tutup
              </Button>
              {hasChanges && (
                <Button
                  disabled={applyMutation.isPending}
                  onClick={() => applyMutation.mutate()}
                >
                  <CheckCircle2 className="h-4 w-4" />
                  <span>
                    {applyMutation.isPending ? 'Menerapkan...' : 'Terapkan Sinkronisasi'}
                  </span>
                </Button>
              )}
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
