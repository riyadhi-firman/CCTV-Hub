import React, { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Camera,
  Expand,
  GripVertical,
  Minimize2,
  Move,
  Radio,
  RefreshCw,
  Square,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient, resolveApiUrl } from '@/src/api/client';
import type {
  LiveChannelItem,
  PtzCommand,
  StreamQuality,
  StreamSessionResponse,
} from '@/src/api/schema';
import { cn } from '@/src/lib/utils';
import { useAuthStore } from '@/src/store/authStore';

export type DragDropPayload =
  | { type: 'channel'; channelId: string }
  | { type: 'slot'; fromSlot: number };

interface VideoTileProps {
  slotIndex: number;
  channel: LiveChannelItem | null;
  isFullscreen: boolean;
  isFocused: boolean;
  onFocusSlot: () => void;
  onToggleFullscreen: () => void;
  onClearSlot: () => void;
  onDropPayload: (targetSlot: number, payload: DragDropPayload) => void;
}

type PlayerState = 'idle' | 'connecting' | 'webrtc' | 'hls' | 'error';

function detectBrowserH265Support(): boolean {
  try {
    const rtcHevc =
      typeof RTCRtpReceiver !== 'undefined' &&
      typeof RTCRtpReceiver.getCapabilities === 'function' &&
      (RTCRtpReceiver.getCapabilities('video')?.codecs ?? []).some((c) =>
        /h265|hevc/i.test(c.mimeType),
      );
    const mseHevc =
      typeof MediaSource !== 'undefined' &&
      (MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L93.B0"') ||
        MediaSource.isTypeSupported('video/mp4; codecs="hev1.1.6.L93.B0"'));
    return Boolean(rtcHevc || mseHevc);
  } catch {
    return false;
  }
}

async function gatherIceCandidates(pc: RTCPeerConnection, timeoutMs = 1200): Promise<void> {
  if (pc.iceGatheringState === 'complete') return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    const onStateChange = () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(timer);
        pc.removeEventListener('icegatheringstatechange', onStateChange);
        resolve();
      }
    };
    pc.addEventListener('icegatheringstatechange', onStateChange);
  });
}

export function VideoTile({
  slotIndex,
  channel,
  isFullscreen,
  isFocused,
  onFocusSlot,
  onToggleFullscreen,
  onClearSlot,
  onDropPayload,
}: VideoTileProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playerState, setPlayerState] = useState<PlayerState>('idle');
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [sessionInfo, setSessionInfo] = useState<StreamSessionResponse | null>(null);
  const [muted, setMuted] = useState(true);
  const [retryTick, setRetryTick] = useState(0);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [isDragOver, setIsDragOver] = useState(false);
  const [ptzOpen, setPtzOpen] = useState(false);
  const userRole = useAuthStore((s) => s.user?.role ?? 'viewer');
  const canControlPtz = userRole !== 'viewer';

  const sendPtz = useCallback(
    async (command: PtzCommand) => {
      if (!channel || !canControlPtz) return;
      try {
        await apiClient.ptzControl({ channel_id: channel.id, command, speed: 0.5 });
      } catch (err) {
        if (command !== 'stop') {
          toast.error(err instanceof Error ? err.message : 'Gagal mengirim perintah PTZ');
        }
      }
    },
    [channel, canControlPtz],
  );

  const quality: StreamQuality = isFullscreen ? 'main' : 'sub';

  const handleManualReconnect = useCallback(() => {
    setRetryAttempt(0);
    setRetryTick((t) => t + 1);
  }, []);

  useEffect(() => {
    if (!channel) {
      setPlayerState('idle');
      setStatusMessage('');
      setSessionInfo(null);
      return;
    }

    let cancelled = false;
    let pc: RTCPeerConnection | null = null;
    let hls: Hls | null = null;
    let webrtcFallbackTimer: ReturnType<typeof setTimeout> | null = null;
    let backoffTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanupMedia = () => {
      if (webrtcFallbackTimer) {
        clearTimeout(webrtcFallbackTimer);
        webrtcFallbackTimer = null;
      }
      if (backoffTimer) {
        clearTimeout(backoffTimer);
        backoffTimer = null;
      }
      if (pc) {
        try {
          pc.close();
        } catch {
          // ignore
        }
        pc = null;
      }
      if (hls) {
        try {
          hls.destroy();
        } catch {
          // ignore
        }
        hls = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
        videoRef.current.removeAttribute('src');
      }
    };

    const scheduleReconnect = (reason: string) => {
      if (cancelled) return;
      setPlayerState('error');
      setStatusMessage(reason);
      const nextAttempt = Math.min(retryAttempt + 1, 5);
      const delayMs = Math.min(30000, 2000 * Math.pow(2, retryAttempt));
      backoffTimer = setTimeout(() => {
        if (!cancelled) {
          setRetryAttempt(nextAttempt);
          setRetryTick((t) => t + 1);
        }
      }, delayMs);
    };

    const startHlsFallback = (hlsUrl: string) => {
      if (cancelled || !videoRef.current) return;

      if (pc) {
        try {
          pc.close();
        } catch {
          // ignore
        }
        pc = null;
      }

      if (Hls.isSupported()) {
        setPlayerState('connecting');
        setStatusMessage('Beralih ke HLS...');
        hls = new Hls({
          lowLatencyMode: true,
          backBufferLength: 10,
          xhrSetup: (xhr) => {
            const tk = useAuthStore.getState().accessToken;
            if (tk) {
              xhr.setRequestHeader('Authorization', `Bearer ${tk}`);
            }
          },
        });
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (cancelled) return;
          setPlayerState('hls');
          setStatusMessage('HLS Fallback');
          setRetryAttempt(0);
          videoRef.current?.play().catch(() => {});
        });
        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (cancelled || !data.fatal) return;
          cleanupMedia();
          scheduleReconnect('Stream tidak tersedia di MediaMTX');
        });
        hls.loadSource(resolveApiUrl(hlsUrl));
        hls.attachMedia(videoRef.current);
      } else if (videoRef.current.canPlayType('application/vnd.apple.mpegurl')) {
        videoRef.current.src = resolveApiUrl(hlsUrl);
        setPlayerState('hls');
        setStatusMessage('HLS Native');
        videoRef.current.play().catch(() => {});
      } else {
        scheduleReconnect('Browser tidak mendukung WebRTC maupun HLS');
      }
    };

    const startPlayback = async () => {
      cleanupMedia();
      setPlayerState('connecting');
      setStatusMessage(quality === 'main' ? 'Memuat Main Stream...' : 'Memuat Sub Stream...');

      let session: StreamSessionResponse;
      try {
        session = await apiClient.startStream({
          channel_id: channel.id,
          quality,
          browser_supports_h265: detectBrowserH265Support(),
        });
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : 'Gagal memulai sesi stream';
        scheduleReconnect(msg);
        return;
      }

      if (cancelled) return;
      setSessionInfo(session);

      // Attempt primary WebRTC WHEP
      try {
        pc = new RTCPeerConnection({ iceServers: [] });
        pc.addTransceiver('video', { direction: 'recvonly' });
        pc.addTransceiver('audio', { direction: 'recvonly' });

        const mediaStream = new MediaStream();
        pc.ontrack = (event) => {
          if (cancelled) return;
          if (event.streams && event.streams[0]) {
            if (videoRef.current) {
              videoRef.current.srcObject = event.streams[0];
              videoRef.current.play().catch(() => {});
            }
          } else {
            mediaStream.addTrack(event.track);
            if (videoRef.current) {
              videoRef.current.srcObject = mediaStream;
              videoRef.current.play().catch(() => {});
            }
          }
        };

        pc.onconnectionstatechange = () => {
          if (cancelled || !pc) return;
          if (pc.connectionState === 'connected') {
            if (webrtcFallbackTimer) {
              clearTimeout(webrtcFallbackTimer);
              webrtcFallbackTimer = null;
            }
            setPlayerState('webrtc');
            setStatusMessage('WebRTC WHEP');
            setRetryAttempt(0);
          } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
            startHlsFallback(session.hls_url);
          }
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await gatherIceCandidates(pc);

        if (cancelled || !pc.localDescription) return;

        const token = useAuthStore.getState().accessToken;
        const whepResp = await fetch(resolveApiUrl(session.whep_url), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/sdp',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: pc.localDescription.sdp,
        });

        if (!whepResp.ok) {
          startHlsFallback(session.hls_url);
          return;
        }

        const answerSdp = await whepResp.text();
        if (cancelled || !pc) return;
        await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });

        webrtcFallbackTimer = setTimeout(() => {
          if (!cancelled && pc && pc.connectionState !== 'connected') {
            startHlsFallback(session.hls_url);
          }
        }, 5000);
      } catch {
        if (!cancelled) {
          startHlsFallback(session.hls_url);
        }
      }
    };

    void startPlayback();

    return () => {
      cancelled = true;
      cleanupMedia();
    };
  }, [channel?.id, quality, retryTick]);

  const handleSnapshot = async () => {
    if (!channel) return;
    const videoEl = videoRef.current;

    if (videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
      const canvas = document.createElement('canvas');
      canvas.width = videoEl.videoWidth;
      canvas.height = videoEl.videoHeight;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(
          (blob) => {
            if (!blob) return;
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${channel.name.replace(/[^a-zA-Z0-9_-]/g, '_')}_ch${channel.channel_number}.jpg`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            toast.success(`Snapshot ${channel.name} disimpan`);
          },
          'image/jpeg',
          0.92,
        );
        return;
      }
    }

    try {
      const blobUrl = await apiClient.channelSnapshotObjectUrl(
        channel.device_id,
        channel.channel_number,
      );
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `${channel.name.replace(/[^a-zA-Z0-9_-]/g, '_')}_ch${channel.channel_number}.jpg`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      toast.success(`Snapshot ${channel.name} diunduh dari DVR/NVR`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal mengambil snapshot');
    }
  };

  const handleDragStart = (e: React.DragEvent) => {
    if (!channel) return;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(
      'application/json',
      JSON.stringify({ type: 'slot', fromSlot: slotIndex } satisfies DragDropPayload),
    );
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (!isDragOver) setIsDragOver(true);
  };

  const handleDragLeave = () => {
    setIsDragOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    try {
      const raw = e.dataTransfer.getData('application/json');
      if (!raw) return;
      const payload = JSON.parse(raw) as DragDropPayload;
      onDropPayload(slotIndex, payload);
    } catch {
      // ignore invalid drag payload
    }
  };

  if (!channel) {
    return (
      <div
        onClick={onFocusSlot}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        data-testid={`video-slot-empty-${slotIndex}`}
        className={cn(
          'relative aspect-video rounded-md border bg-[#0E1319] flex flex-col items-center justify-center p-4 text-center transition-colors cursor-pointer select-none',
          isDragOver
            ? 'border-blue-500 bg-blue-950/20'
            : isFocused
              ? 'border-blue-500/70'
              : 'border-slate-800 hover:border-slate-700',
        )}
      >
        <Camera className="h-6 w-6 text-slate-600 mb-2" />
        <p className="text-xs font-medium text-slate-400">
          Slot <span className="font-mono tabular-nums">{slotIndex + 1}</span> Kosong
        </p>
        <p className="text-[11px] text-slate-500 mt-1">
          Seret kamera dari daftar atau klik kamera untuk mengisi
        </p>
      </div>
    );
  }

  return (
    <div
      onClick={onFocusSlot}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      data-testid={`video-slot-filled-${slotIndex}`}
      className={cn(
        'group relative aspect-video overflow-hidden rounded-md border bg-black select-none transition-colors',
        isDragOver
          ? 'border-blue-400 ring-2 ring-blue-500/40'
          : isFocused
            ? 'border-blue-500/80'
            : 'border-slate-800',
        isFullscreen && 'h-full w-full aspect-auto',
      )}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={muted}
        className="h-full w-full object-contain bg-black"
      />

      {/* Connecting / Error Overlay */}
      {playerState === 'connecting' && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center bg-slate-950/75 text-slate-300">
          <RefreshCw className="h-6 w-6 animate-spin text-blue-400 mb-2" />
          <p className="text-xs font-medium">{statusMessage}</p>
        </div>
      )}

      {playerState === 'error' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/85 p-4 text-center">
          <AlertTriangle className="h-6 w-6 text-amber-400 mb-2" />
          <p className="text-xs font-medium text-slate-200 max-w-xs">{statusMessage}</p>
          <p className="text-[11px] text-slate-400 mt-1">
            Pastikan sidecar MediaMTX &amp; kamera RTSP aktif
          </p>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleManualReconnect();
            }}
            className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-700 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Hubungkan Ulang
          </button>
        </div>
      )}

      {/* Top Scrim Metadata Bar */}
      <div
        draggable={!isFullscreen}
        onDragStart={handleDragStart}
        className={cn(
          'absolute inset-x-0 top-0 flex items-center justify-between gap-2 bg-gradient-to-b from-black/85 via-black/45 to-transparent px-3 py-2 text-xs text-slate-100',
          !isFullscreen && 'cursor-grab active:cursor-grabbing',
        )}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {!isFullscreen && (
            <GripVertical className="h-3.5 w-3.5 text-slate-400 shrink-0" aria-hidden="true" />
          )}
          <span className="font-medium truncate">{channel.name}</span>
          <span className="text-slate-400 hidden sm:inline truncate">
            · {channel.device_name}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0 text-[11px] font-mono tabular-nums text-slate-300">
          <span>{quality === 'main' ? 'MAIN' : 'SUB'}</span>
          <span aria-hidden="true">·</span>
          <span>{sessionInfo?.transcoded ? 'H264*' : channel.codec}</span>
        </div>
      </div>

      {/* Interactive ONVIF PTZ Control Overlay */}
      {ptzOpen && channel.ptz_supported && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute right-3 bottom-12 z-20 rounded-md border border-slate-700 bg-[#11161D]/95 p-2.5 shadow-xl"
        >
          <div className="flex items-center justify-between gap-3 mb-2">
            <span className="text-[11px] font-semibold text-slate-200">PTZ ONVIF</span>
            <button
              type="button"
              onClick={() => setPtzOpen(false)}
              className="rounded p-0.5 text-slate-400 hover:text-white cursor-pointer"
              aria-label="Tutup panel PTZ"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-1 w-24">
            <div />
            <button
              type="button"
              title="Tilt Atas"
              onPointerDown={() => void sendPtz('tilt_up')}
              onPointerUp={() => void sendPtz('stop')}
              className="flex h-7 items-center justify-center rounded bg-slate-800 text-slate-200 hover:bg-blue-600 cursor-pointer"
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </button>
            <div />
            <button
              type="button"
              title="Pan Kiri"
              onPointerDown={() => void sendPtz('pan_left')}
              onPointerUp={() => void sendPtz('stop')}
              className="flex h-7 items-center justify-center rounded bg-slate-800 text-slate-200 hover:bg-blue-600 cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="Hentikan PTZ"
              onClick={() => void sendPtz('stop')}
              className="flex h-7 items-center justify-center rounded bg-slate-900 text-slate-300 hover:bg-red-600 cursor-pointer"
            >
              <Square className="h-3 w-3" />
            </button>
            <button
              type="button"
              title="Pan Kanan"
              onPointerDown={() => void sendPtz('pan_right')}
              onPointerUp={() => void sendPtz('stop')}
              className="flex h-7 items-center justify-center rounded bg-slate-800 text-slate-200 hover:bg-blue-600 cursor-pointer"
            >
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="Zoom Out"
              onPointerDown={() => void sendPtz('zoom_out')}
              onPointerUp={() => void sendPtz('stop')}
              className="flex h-7 items-center justify-center rounded bg-slate-800 text-slate-200 hover:bg-blue-600 cursor-pointer"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="Tilt Bawah"
              onPointerDown={() => void sendPtz('tilt_down')}
              onPointerUp={() => void sendPtz('stop')}
              className="flex h-7 items-center justify-center rounded bg-slate-800 text-slate-200 hover:bg-blue-600 cursor-pointer"
            >
              <ArrowDown className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="Zoom In"
              onPointerDown={() => void sendPtz('zoom_in')}
              onPointerUp={() => void sendPtz('stop')}
              className="flex h-7 items-center justify-center rounded bg-slate-800 text-slate-200 hover:bg-blue-600 cursor-pointer"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Bottom Scrim Controls */}
      <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-black/85 via-black/45 to-transparent px-3 py-2">
        <div className="flex items-center gap-1.5 text-[11px] text-slate-300 min-w-0">
          <Radio
            className={cn(
              'h-3.5 w-3.5 shrink-0',
              playerState === 'webrtc' || playerState === 'hls'
                ? 'text-emerald-400'
                : playerState === 'error'
                  ? 'text-red-400'
                  : 'text-amber-400',
            )}
          />
          <span className="truncate">
            {playerState === 'webrtc'
              ? 'WebRTC'
              : playerState === 'hls'
                ? 'HLS'
                : playerState === 'error'
                  ? 'Offline'
                  : 'Menghubungkan'}
            {channel.resolution ? ` · ${channel.resolution}` : ''}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            title={muted ? 'Aktifkan audio' : 'Bisukan audio'}
            onClick={(e) => {
              e.stopPropagation();
              setMuted((m) => !m);
            }}
            className="rounded p-1.5 text-slate-200 hover:bg-white/15 cursor-pointer"
          >
            {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            title="Ambil snapshot"
            onClick={(e) => {
              e.stopPropagation();
              void handleSnapshot();
            }}
            className="rounded p-1.5 text-slate-200 hover:bg-white/15 cursor-pointer"
          >
            <Camera className="h-3.5 w-3.5" />
          </button>

          {channel.ptz_supported && (
            <button
              type="button"
              title={canControlPtz ? 'Buka kontrol PTZ ONVIF' : 'Viewer tidak memiliki izin PTZ'}
              onClick={(e) => {
                e.stopPropagation();
                if (!canControlPtz) {
                  toast.error('Peran Viewer hanya dapat melihat kamera tanpa kontrol PTZ');
                  return;
                }
                setPtzOpen((v) => !v);
              }}
              className={cn(
                'rounded p-1.5 hover:bg-white/15 cursor-pointer',
                ptzOpen ? 'bg-blue-600/80 text-white' : 'text-blue-300',
              )}
            >
              <Move className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            type="button"
            title={isFullscreen ? 'Kembali ke grid (Sub Stream)' : 'Perbesar (Main Stream)'}
            onClick={(e) => {
              e.stopPropagation();
              onToggleFullscreen();
            }}
            className="rounded p-1.5 text-slate-200 hover:bg-white/15 cursor-pointer"
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Expand className="h-3.5 w-3.5" />
            )}
          </button>

          {!isFullscreen && (
            <button
              type="button"
              title="Kosongkan slot"
              onClick={(e) => {
                e.stopPropagation();
                onClearSlot();
              }}
              className="rounded p-1.5 text-slate-300 hover:bg-red-500/25 hover:text-red-200 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
