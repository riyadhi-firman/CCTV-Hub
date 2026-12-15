import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import Hls from 'hls.js';
import {
  AlertTriangle,
  Calendar,
  Camera,
  ChevronDown,
  ChevronRight,
  Film,
  HardDrive,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Search,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient, resolveApiUrl } from '@/src/api/client';
import type {
  LiveChannelItem,
  PlaybackSessionResponse,
  RecordingSegmentPublic,
} from '@/src/api/schema';
import { Button, Input, Label } from '@/src/components/ui/primitives';
import { cn } from '@/src/lib/utils';
import { useAuthStore } from '@/src/store/authStore';

const PLAYBACK_SPEEDS = [0.5, 1, 2, 4, 8] as const;

function todayLocalDateStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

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

function formatTimeHms(dateMs: number): string {
  const d = new Date(dateMs);
  return d.toLocaleTimeString('id-ID', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatDuration(secs: number): string {
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (h > 0) return `${h}j ${m}m ${s}d`;
  if (m > 0) return `${m}m ${s}d`;
  return `${s}d`;
}

export function PlaybackPage() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);

  const channelsQuery = useQuery({
    queryKey: ['live-channels'],
    queryFn: apiClient.listLiveChannels,
  });
  const channels = channelsQuery.data ?? [];

  const [selectedChannelId, setSelectedChannelId] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [treeOpen, setTreeOpen] = useState(true);
  const [collapsedDevices, setCollapsedDevices] = useState<Set<string>>(new Set());
  const [selectedDate, setSelectedDate] = useState<string>(todayLocalDateStr);
  const [segments, setSegments] = useState<RecordingSegmentPublic[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchInfo, setSearchInfo] = useState<{ protocol: string; count: number } | null>(null);

  const [speed, setSpeed] = useState<number>(1);
  const [muted, setMuted] = useState(true);
  const [isPaused, setIsPaused] = useState(false);
  const [activeRange, setActiveRange] = useState<{ seekMs: number; endMs: number } | null>(null);
  const [playheadMs, setPlayheadMs] = useState<number | null>(null);
  const [hoverMs, setHoverMs] = useState<number | null>(null);
  const [hoverPercent, setHoverPercent] = useState<number>(0);

  const [playerState, setPlayerState] = useState<'idle' | 'connecting' | 'webrtc' | 'hls' | 'error'>(
    'idle',
  );
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [sessionInfo, setSessionInfo] = useState<PlaybackSessionResponse | null>(null);

  // Auto-select first channel once loaded
  useEffect(() => {
    if (!selectedChannelId && channels.length > 0) {
      setSelectedChannelId(channels[0].id);
    }
  }, [channels, selectedChannelId]);

  const filteredChannels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return channels;
    return channels.filter(
      (ch) =>
        ch.name.toLowerCase().includes(q) ||
        ch.device_name.toLowerCase().includes(q) ||
        String(ch.channel_number).includes(q),
    );
  }, [channels, searchQuery]);

  const groupedByDevice = useMemo(() => {
    const groups = new Map<string, { deviceName: string; items: LiveChannelItem[] }>();
    for (const ch of filteredChannels) {
      const group = groups.get(ch.device_id);
      if (group) group.items.push(ch);
      else groups.set(ch.device_id, { deviceName: ch.device_name, items: [ch] });
    }
    return Array.from(groups.values());
  }, [filteredChannels]);

  const dayBounds = useMemo(() => {
    const start = new Date(`${selectedDate}T00:00:00`);
    const end = new Date(`${selectedDate}T23:59:59`);
    const startMs = start.getTime();
    const endMs = end.getTime();
    return {
      startMs,
      endMs,
      spanMs: Math.max(1, endMs - startMs),
      fromIso: start.toISOString(),
      toIso: end.toISOString(),
    };
  }, [selectedDate]);

  // Advance visual playhead smoothly while playing
  useEffect(() => {
    if (
      (playerState !== 'webrtc' && playerState !== 'hls') ||
      isPaused ||
      !activeRange ||
      playheadMs === null
    ) {
      return;
    }
    const timer = setInterval(() => {
      setPlayheadMs((prev) => {
        if (prev === null) return null;
        const next = prev + Math.round(500 * speed);
        return next > activeRange.endMs ? activeRange.endMs : next;
      });
    }, 500);
    return () => clearInterval(timer);
  }, [playerState, isPaused, activeRange, playheadMs, speed]);

  // Keep browser video element playbackRate synced
  useEffect(() => {
    if (!videoRef.current) return;
    try {
      videoRef.current.playbackRate = speed;
    } catch {
      // Some browsers restrict high playbackRate when audio is active
      videoRef.current.muted = true;
      setMuted(true);
      try {
        videoRef.current.playbackRate = Math.min(speed, 4);
      } catch {
        // ignore fallback
      }
    }
  }, [speed, playerState]);

  const handleSearch = async () => {
    if (!selectedChannelId) {
      toast.error('Pilih kamera terlebih dahulu');
      return;
    }
    setSearching(true);
    try {
      const res = await apiClient.searchRecordings({
        channel_id: selectedChannelId,
        from: dayBounds.fromIso,
        to: dayBounds.toIso,
      });
      setSegments(res.segments);
      setSearchInfo({ protocol: res.protocol, count: res.segments.length });
      if (res.segments.length === 0) {
        toast.info('Tidak ada rekaman ditemukan pada tanggal tersebut');
      } else {
        toast.success(`Ditemukan ${res.segments.length} segmen rekaman dari DVR/NVR`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal mengambil daftar rekaman');
    } finally {
      setSearching(false);
    }
  };

  const startPlaybackAt = useCallback(
    (seekMs: number, endMs: number, targetSpeed = speed) => {
      if (!selectedChannelId || endMs <= seekMs) return;
      setActiveRange({ seekMs, endMs });
      setPlayheadMs(seekMs);
      setIsPaused(false);
      setSpeed(targetSpeed);
    },
    [selectedChannelId, speed],
  );

  // Connect HLS playback whenever activeRange or speed changes
  useEffect(() => {
    if (!selectedChannelId || !activeRange) {
      setPlayerState('idle');
      return;
    }

    let cancelled = false;
    let pc: RTCPeerConnection | null = null;
    let hls: Hls | null = null;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanupMedia = () => {
      if (fallbackTimer) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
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

    const startHls = (hlsUrl: string) => {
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
        setStatusMessage('Memuat playback via HLS...');
        hls = new Hls({
          lowLatencyMode: true,
          xhrSetup: (xhr) => {
            const tk = useAuthStore.getState().accessToken;
            if (tk) xhr.setRequestHeader('Authorization', `Bearer ${tk}`);
          },
        });
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (cancelled) return;
          setPlayerState('hls');
          setStatusMessage('HLS Playback');
          videoRef.current?.play().catch(() => {});
        });
        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (cancelled || !data.fatal) return;
          cleanupMedia();
          setPlayerState('error');
          setStatusMessage('Stream playback tidak tersedia di MediaMTX');
        });
        hls.loadSource(resolveApiUrl(hlsUrl));
        hls.attachMedia(videoRef.current);
      } else {
        setPlayerState('error');
        setStatusMessage('Browser tidak mendukung playback HLS/WebRTC');
      }
    };

    const run = async () => {
      cleanupMedia();
      setPlayerState('connecting');
      setStatusMessage(`Menyiapkan playback ${speed}x dari DVR/NVR...`);

      let session: PlaybackSessionResponse;
      try {
        session = await apiClient.startPlayback({
          channel_id: selectedChannelId,
          seek_time: new Date(activeRange.seekMs).toISOString(),
          end_time: new Date(activeRange.endMs).toISOString(),
          speed,
          browser_supports_h265: detectBrowserH265Support(),
        });
      } catch (err) {
        if (cancelled) return;
        setPlayerState('error');
        setStatusMessage(err instanceof Error ? err.message : 'Gagal memulai sesi playback');
        return;
      }

      if (cancelled) return;
      setSessionInfo(session);
      startHls(session.hls_url);

      /*
       * WebRTC playback is intentionally disabled. HLS prevents browser codec
       * negotiation failures for H.265 playback sessions.
       */
      return;
    };

    void run();
    return () => {
      cancelled = true;
      cleanupMedia();
    };
  }, [selectedChannelId, activeRange, speed]);

  const handleTimelinePointer = (e: React.MouseEvent<HTMLDivElement>, clickSeek: boolean) => {
    if (!timelineRef.current) return;
    const rect = timelineRef.current.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const tsMs = Math.round(dayBounds.startMs + ratio * dayBounds.spanMs);
    setHoverMs(tsMs);
    setHoverPercent(ratio * 100);

    if (!clickSeek) return;

    // Find segment containing clicked timestamp, or nearest segment after click
    const containing = segments.find((seg) => {
      const s = new Date(seg.start_time).getTime();
      const end = new Date(seg.end_time).getTime();
      return tsMs >= s && tsMs < end;
    });
    if (containing) {
      startPlaybackAt(tsMs, new Date(containing.end_time).getTime());
      return;
    }

    const upcoming = segments.find((seg) => new Date(seg.start_time).getTime() >= tsMs);
    if (upcoming) {
      startPlaybackAt(new Date(upcoming.start_time).getTime(), new Date(upcoming.end_time).getTime());
    } else if (segments.length > 0) {
      toast.info('Klik pada area biru segmen rekaman untuk melakukan seek');
    } else {
      toast.info('Cari segmen rekaman terlebih dahulu sebelum seek');
    }
  };

  const handleTogglePlayPause = () => {
    if (!videoRef.current) return;
    if (videoRef.current.paused) {
      videoRef.current.play().catch(() => {});
      setIsPaused(false);
    } else {
      videoRef.current.pause();
      setIsPaused(true);
    }
  };

  const handleSpeedChange = (nextSpeed: number) => {
    setSpeed(nextSpeed);
    if (activeRange && playheadMs !== null && playheadMs < activeRange.endMs) {
      setActiveRange({ seekMs: playheadMs, endMs: activeRange.endMs });
    }
  };

  const handleSnapshot = () => {
    const videoEl = videoRef.current;
    if (!videoEl || videoEl.readyState < 2 || videoEl.videoWidth === 0) {
      toast.info('Frame video belum siap untuk diambil snapshot');
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = videoEl.videoWidth;
    canvas.height = videoEl.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `playback_${selectedDate}.jpg`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast.success('Snapshot frame playback disimpan');
      },
      'image/jpeg',
      0.92,
    );
  };

  const selectedChannel = channels.find((c) => c.id === selectedChannelId) ?? null;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 rounded border border-white/[0.08] bg-[#0E1218] px-3 py-2">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setTreeOpen((value) => !value)}
          title={treeOpen ? 'Sembunyikan daftar kamera' : 'Tampilkan daftar kamera'}
        >
          {treeOpen ? <PanelLeftClose className="h-3.5 w-3.5" /> : <PanelLeftOpen className="h-3.5 w-3.5" />}
          <span className="hidden sm:inline">Kamera</span>
        </Button>
        <span className="text-xs text-slate-500">
          {selectedChannel
            ? `${selectedChannel.device_name} · CH${selectedChannel.channel_number}`
            : 'Pilih kamera'}
        </span>
      </div>

      <div className={cn('grid grid-cols-1 gap-3 items-start', treeOpen && 'xl:grid-cols-[260px_minmax(0,1fr)]')}>
        {treeOpen && (
          <aside className="rounded border border-white/[0.08] bg-[#0E1218] p-2.5 space-y-2.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-500" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari kamera / DVR..."
                className="pl-8 h-9 text-xs"
              />
            </div>
            {channelsQuery.isLoading ? (
              <p className="py-6 text-center text-xs text-slate-400">Memuat daftar kamera...</p>
            ) : groupedByDevice.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">Kamera tidak ditemukan.</p>
            ) : (
              <div className="max-h-[620px] space-y-3 overflow-y-auto pr-1">
                {groupedByDevice.map((group) => {
                  const deviceKey = group.items[0].device_id;
                  const collapsed = collapsedDevices.has(deviceKey);
                  return (
                    <div key={deviceKey} className="space-y-1">
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsedDevices((current) => {
                            const next = new Set(current);
                            if (next.has(deviceKey)) next.delete(deviceKey);
                            else next.add(deviceKey);
                            return next;
                          })
                        }
                        className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-400 hover:bg-white/[0.04] hover:text-slate-200"
                        aria-expanded={!collapsed}
                      >
                        {collapsed ? <ChevronRight className="h-3 w-3 shrink-0" /> : <ChevronDown className="h-3 w-3 shrink-0" />}
                        <HardDrive className="h-3 w-3 shrink-0 text-slate-500" />
                        <span className="truncate">{group.deviceName}</span>
                        <span className="ml-auto font-mono text-[10px] text-slate-600">{group.items.length}</span>
                      </button>
                      {!collapsed && group.items.map((ch) => (
                      <button
                        key={ch.id}
                        type="button"
                        onClick={() => setSelectedChannelId(ch.id)}
                        className={cn(
                          'w-full rounded border px-2 py-1.5 text-left text-xs transition-colors',
                          selectedChannelId === ch.id
                            ? 'border-sky-500/40 bg-sky-500/10 text-slate-100'
                            : 'border-transparent bg-[#090C11] text-slate-300 hover:border-white/10 hover:bg-white/[0.04]',
                        )}
                      >
                        <div className="flex items-center gap-2">
                          <Camera className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                          <div className="min-w-0">
                            <p className="truncate font-medium">{ch.name}</p>
                            <p className="truncate font-mono text-[11px] tabular-nums text-slate-500">
                              CH{ch.channel_number} · {ch.codec}{ch.resolution ? ` · ${ch.resolution}` : ''}
                            </p>
                          </div>
                        </div>
                      </button>
                      ))}
                    </div>
                  );
                })}
              </div>
            )}
          </aside>
        )}

        <section className="min-w-0">
          <div className="rounded border border-white/[0.08] bg-[#0E1218] p-4">
            <div className="flex flex-wrap items-end gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="pb-date">Tanggal Rekaman</Label>
                <div className="relative">
                  <Calendar className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-500" />
                  <Input id="pb-date" type="date" value={selectedDate} onChange={(e) => setSelectedDate(e.target.value)} className="pl-9 font-mono tabular-nums" />
                </div>
              </div>
              <Button onClick={handleSearch} disabled={searching || !selectedChannelId}>
                <Search className="h-4 w-4" />
                {searching ? 'Mencari di DVR...' : 'Cari Rekaman'}
              </Button>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
              <span>Playback ditarik langsung dari DVR/NVR via RTSP playback &amp; MediaMTX tanpa penyimpanan server.</span>
              {searchInfo && <span className="font-mono tabular-nums text-slate-300">Protokol: {searchInfo.protocol.toUpperCase()} · {searchInfo.count} segmen</span>}
            </div>
          </div>

          {/* Video Player Viewport */}

          <div className="rounded border border-white/[0.08] bg-[#0E1218] overflow-hidden">
        <div className="relative aspect-video max-h-[58vh] w-full bg-black flex items-center justify-center">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted={muted}
            className="h-full w-full object-contain bg-black"
          />

          {playerState === 'idle' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center text-slate-400">
              <Film className="h-10 w-10 text-slate-600 mb-3" />
              <p className="text-sm font-medium text-slate-200">
                Siap Memutar Rekaman dari DVR/NVR
              </p>
              <p className="text-xs text-slate-500 mt-1 max-w-md">
                Pilih kamera dan tanggal, klik Cari Rekaman, lalu klik segmen pada timeline 24 jam di bawah untuk mulai memutar.
              </p>
            </div>
          )}

          {playerState === 'connecting' && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center bg-slate-950/75 text-slate-300">
              <RefreshCw className="h-7 w-7 animate-spin text-blue-400 mb-2" />
              <p className="text-xs font-medium">{statusMessage}</p>
            </div>
          )}

          {playerState === 'error' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/85 p-6 text-center">
              <AlertTriangle className="h-7 w-7 text-amber-400 mb-2" />
              <p className="text-sm font-medium text-slate-200">{statusMessage}</p>
              {activeRange && (
                <Button
                  variant="secondary"
                  size="sm"
                  className="mt-4"
                  onClick={() => startPlaybackAt(activeRange.seekMs, activeRange.endMs, speed)}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Coba Hubungkan Ulang
                </Button>
              )}
            </div>
          )}

          {/* Subtle Top Status Scrim */}
          {selectedChannel && activeRange && (
            <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between bg-gradient-to-b from-black/80 via-black/40 to-transparent px-4 py-2.5 text-xs text-slate-200">
              <div className="flex items-center gap-2 min-w-0">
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
                <span className="font-medium truncate">{selectedChannel.name}</span>
                <span className="text-slate-400">· {selectedChannel.device_name}</span>
              </div>
              <div className="font-mono tabular-nums text-[11px] text-slate-300">
                {playheadMs !== null ? formatTimeHms(playheadMs) : '--:--:--'} · {speed}x ·{' '}
                {sessionInfo?.transcoded ? 'H264*' : selectedChannel.codec}
              </div>
            </div>
          )}
        </div>

        {/* Transport & Speed Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] bg-[#0B0E14] px-4 py-3">
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={playerState === 'idle'}
              onClick={handleTogglePlayPause}
            >
              {isPaused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
              {isPaused ? 'Lanjutkan' : 'Jeda'}
            </Button>

            <Button
              variant="outline"
              size="sm"
              onClick={() => setMuted((m) => !m)}
              title={muted ? 'Aktifkan audio' : 'Bisukan audio'}
            >
              {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
              {muted ? 'Bisu' : 'Audio'}
            </Button>

            <Button variant="outline" size="sm" onClick={handleSnapshot}>
              <Camera className="h-4 w-4" />
              Snapshot
            </Button>
          </div>

          {/* Speed Selector 0.5x - 8x */}
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-400">Kecepatan:</span>
            <div
              className="inline-flex rounded border border-white/10 bg-[#07090D] p-1"
              role="group"
              aria-label="Kecepatan pemutaran"
            >
              {PLAYBACK_SPEEDS.map((sp) => (
                <button
                  key={sp}
                  type="button"
                  onClick={() => handleSpeedChange(sp)}
                  className={cn(
                    'rounded px-2.5 py-1 text-xs font-mono tabular-nums transition-colors cursor-pointer',
                    speed === sp
                      ? 'bg-sky-600 text-white'
                      : 'text-slate-400 hover:text-slate-100',
                  )}
                >
                  {sp}x
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Interactive 24-Hour Timeline */}
      <div className="rounded border border-white/[0.08] bg-[#0E1218] p-4 space-y-3">
        <div className="flex items-center justify-between text-xs">
          <span className="font-medium text-slate-200">Timeline Interaktif 24 Jam (Klik untuk Seek)</span>
          <span className="font-mono tabular-nums text-slate-400">
            {hoverMs !== null
              ? `Kursor: ${formatTimeHms(hoverMs)}`
              : playheadMs !== null
                ? `Playhead: ${formatTimeHms(playheadMs)}`
                : '00:00:00 — 23:59:59'}
          </span>
        </div>

        <div
          ref={timelineRef}
          data-testid="playback-timeline"
          onMouseMove={(e) => handleTimelinePointer(e, false)}
          onMouseLeave={() => setHoverMs(null)}
          onClick={(e) => handleTimelinePointer(e, true)}
          className="relative h-14 w-full rounded-md border border-slate-800 bg-slate-950 overflow-hidden cursor-crosshair select-none"
        >
          {/* Recording Segment Bars */}
          {segments.map((seg) => {
            const sMs = Math.max(dayBounds.startMs, new Date(seg.start_time).getTime());
            const eMs = Math.min(dayBounds.endMs, new Date(seg.end_time).getTime());
            if (eMs <= sMs) return null;
            const leftPct = ((sMs - dayBounds.startMs) / dayBounds.spanMs) * 100;
            const widthPct = Math.max(0.5, ((eMs - sMs) / dayBounds.spanMs) * 100);
            return (
              <div
                key={seg.segment_id}
                style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                className="absolute inset-y-2 rounded-sm bg-blue-600/65 border border-blue-400/50 hover:bg-blue-500/80 transition-colors"
                title={`${formatTimeHms(sMs)} – ${formatTimeHms(eMs)}`}
              />
            );
          })}

          {/* Hover Vertical Indicator */}
          {hoverMs !== null && (
            <div
              style={{ left: `${hoverPercent}%` }}
              className="pointer-events-none absolute inset-y-0 w-px bg-slate-300/60"
            />
          )}

          {/* Active Playhead */}
          {playheadMs !== null &&
            playheadMs >= dayBounds.startMs &&
            playheadMs <= dayBounds.endMs && (
              <div
                style={{
                  left: `${((playheadMs - dayBounds.startMs) / dayBounds.spanMs) * 100}%`,
                }}
                className="pointer-events-none absolute inset-y-0 w-0.5 bg-amber-400"
              />
            )}
        </div>

        {/* Hour Ticks */}
        <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-500 px-0.5">
          {['00:00', '03:00', '06:00', '09:00', '12:00', '15:00', '18:00', '21:00', '24:00'].map(
            (tick) => (
              <span key={tick}>{tick}</span>
            ),
          )}
        </div>
      </div>

      {/* Segment List */}
      <div className="rounded border border-white/[0.08] bg-[#0E1218] overflow-hidden">
        <div className="border-b border-white/[0.08] px-4 py-3 flex items-center justify-between bg-[#0B0E14]">
          <h3 className="text-sm font-semibold text-slate-100">Daftar Segmen Rekaman</h3>
          <span className="text-xs font-mono tabular-nums text-slate-400">
            {segments.length} segmen
          </span>
        </div>

        {segments.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Belum ada segmen ditampilkan. Klik Cari Rekaman untuk mengambil indeks rekaman dari DVR/NVR.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/[0.08] bg-[#07090D] text-slate-400">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Waktu Mulai</th>
                  <th className="px-4 py-2.5 font-medium">Waktu Selesai</th>
                  <th className="px-4 py-2.5 font-medium">Durasi</th>
                  <th className="px-4 py-2.5 font-medium">Jalur RTSP DVR (Tanpa Kredensial)</th>
                  <th className="px-4 py-2.5 font-medium text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {segments.map((seg) => {
                  const sMs = new Date(seg.start_time).getTime();
                  const eMs = new Date(seg.end_time).getTime();
                  const isActive =
                    activeRange !== null &&
                    playheadMs !== null &&
                    playheadMs >= sMs &&
                    playheadMs <= eMs;
                  return (
                    <tr
                      key={seg.segment_id}
                      className={cn(
                        'hover:bg-slate-800/40 transition-colors',
                        isActive && 'bg-blue-950/25',
                      )}
                    >
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-200">
                        {formatTimeHms(sMs)}
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-200">
                        {formatTimeHms(eMs)}
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-400">
                        {formatDuration(seg.duration_secs)}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-slate-400 max-w-md truncate">
                        {seg.playback_preview}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <Button
                          variant={isActive ? 'default' : 'secondary'}
                          size="sm"
                          onClick={() => startPlaybackAt(sMs, eMs)}
                        >
                          <Play className="h-3.5 w-3.5" />
                          Putar
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
        </section>
      </div>
    </div>
  );
}
