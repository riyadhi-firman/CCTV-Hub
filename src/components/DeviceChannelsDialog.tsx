import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Camera, RefreshCw } from 'lucide-react';
import { apiClient } from '@/src/api/client';
import type { DevicePublic } from '@/src/api/schema';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/src/components/ui/primitives';

interface DeviceChannelsDialogProps {
  device: DevicePublic | null;
  onOpenChange: (open: boolean) => void;
  onRequestResync: (device: DevicePublic) => void;
  canManage: boolean;
}

function SavedChannelThumb({
  deviceId,
  channelNumber,
}: {
  deviceId: string;
  channelNumber: number;
}) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let objUrl: string | null = null;
    apiClient
      .channelSnapshotObjectUrl(deviceId, channelNumber)
      .then((url) => {
        if (!active) {
          URL.revokeObjectURL(url);
          return;
        }
        objUrl = url;
        setSrc(url);
      })
      .catch(() => {
        // fallback renders icon
      });

    return () => {
      active = false;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [deviceId, channelNumber]);

  if (src) {
    return (
      <img
        src={src}
        alt={`Thumbnail Channel ${channelNumber}`}
        referrerPolicy="no-referrer"
        className="h-14 w-24 rounded border border-slate-800 object-cover bg-slate-950 shrink-0"
      />
    );
  }

  return (
    <div className="h-14 w-24 rounded border border-slate-800 bg-slate-950 flex items-center justify-center text-slate-600 shrink-0">
      <Camera className="h-4 w-4" />
    </div>
  );
}

export function DeviceChannelsDialog({
  device,
  onOpenChange,
  onRequestResync,
  canManage,
}: DeviceChannelsDialogProps) {
  const channelsQuery = useQuery({
    queryKey: ['device-channels', device?.id],
    queryFn: () => apiClient.listDeviceChannels(device!.id),
    enabled: Boolean(device),
  });

  return (
    <Dialog open={Boolean(device)} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <div className="flex items-start justify-between gap-4 pr-6">
            <div>
              <DialogTitle>Channel Kamera — {device?.name}</DialogTitle>
              <DialogDescription>
                {device?.host}:{device?.port} · Protokol {device?.protocol.toUpperCase()}
              </DialogDescription>
            </div>
            {canManage && device && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  onOpenChange(false);
                  onRequestResync(device);
                }}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Sinkronisasi Ulang</span>
              </Button>
            )}
          </div>
        </DialogHeader>

        {channelsQuery.isLoading ? (
          <div className="space-y-3 py-4">
            {[1, 2].map((i) => (
              <div key={i} className="h-16 rounded bg-slate-800/50 animate-pulse" />
            ))}
          </div>
        ) : (channelsQuery.data ?? []).length === 0 ? (
          <div className="rounded border border-slate-800 p-8 text-center text-sm text-slate-400">
            Belum ada channel tersimpan untuk perangkat ini. Gunakan tombol Sinkronisasi Ulang
            untuk mendeteksi kamera.
          </div>
        ) : (
          <div className="divide-y divide-slate-800 rounded-md border border-slate-800 bg-slate-950/60">
            {(channelsQuery.data ?? []).map((ch) => (
              <div key={ch.id} className="p-3 flex items-center gap-3">
                <SavedChannelThumb deviceId={ch.device_id} channelNumber={ch.channel_number} />
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium text-slate-100 truncate">
                    {ch.name}
                  </div>
                  <div className="text-xs text-slate-400 font-mono mt-0.5">
                    CH {ch.channel_number} · {ch.codec}
                    {ch.resolution ? ` · ${ch.resolution}` : ''}
                    {ch.fps ? ` · ${ch.fps} fps` : ''}
                    {ch.ptz_supported ? ' · PTZ' : ''}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
                    Main: {ch.main_stream_preview}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
