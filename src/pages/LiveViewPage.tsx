import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  Camera,
  Grid2x2,
  Grid3x3,
  HardDrive,
  LayoutGrid,
  Move,
  RefreshCw,
  Search,
  Square,
  Trash2,
} from 'lucide-react';
import { apiClient } from '@/src/api/client';
import type { LiveChannelItem } from '@/src/api/schema';
import { Button, Input } from '@/src/components/ui/primitives';
import { type DragDropPayload, VideoTile } from '@/src/components/VideoTile';
import { cn } from '@/src/lib/utils';

type GridSize = 1 | 4 | 9 | 16;

interface PersistedLiveLayout {
  gridSize: GridSize;
  slots: Array<string | null>;
}

const LAYOUT_STORAGE_KEY = 'cctvhub_live_layout';

function loadInitialLayout(): PersistedLiveLayout {
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedLiveLayout>;
      const validSize =
        parsed.gridSize === 1 ||
        parsed.gridSize === 4 ||
        parsed.gridSize === 9 ||
        parsed.gridSize === 16
          ? parsed.gridSize
          : 4;
      const slots = Array.from({ length: 16 }, (_, idx) =>
        Array.isArray(parsed.slots) && typeof parsed.slots[idx] === 'string'
          ? parsed.slots[idx]
          : null,
      );
      return { gridSize: validSize, slots };
    }
  } catch {
    // fallback to default
  }
  return {
    gridSize: 4,
    slots: Array.from({ length: 16 }, () => null),
  };
}

export function LiveViewPage() {
  const [layout, setLayout] = useState<PersistedLiveLayout>(loadInitialLayout);
  const [focusedSlot, setFocusedSlot] = useState(0);
  const [fullscreenSlot, setFullscreenSlot] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const brandingQuery = useQuery({
    queryKey: ['public-settings'],
    queryFn: apiClient.getPublicSettings,
    staleTime: 60_000,
  });

  useEffect(() => {
    const defGrid = brandingQuery.data?.default_grid_layout;
    if (!defGrid) return;
    try {
      if (!localStorage.getItem(LAYOUT_STORAGE_KEY)) {
        setLayout((prev) => ({ ...prev, gridSize: defGrid }));
      }
    } catch {
      // ignore
    }
  }, [brandingQuery.data?.default_grid_layout]);

  const channelsQuery = useQuery({
    queryKey: ['live-channels'],
    queryFn: apiClient.listLiveChannels,
  });

  const channels = channelsQuery.data ?? [];

  const channelMap = useMemo(
    () => new Map(channels.map((ch) => [ch.id, ch])),
    [channels],
  );

  // Save layout preferences cleanly (grid size + assigned channel IDs, never tokens)
  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
    } catch {
      // ignore storage quota errors
    }
  }, [layout]);

  // Auto-fill initial empty grid once when channels arrive and no slot is populated yet
  useEffect(() => {
    if (channels.length === 0) return;
    setLayout((prev) => {
      const hasAny = prev.slots.slice(0, prev.gridSize).some((id) => id && channelMap.has(id));
      if (hasAny) return prev;
      const nextSlots = [...prev.slots];
      for (let i = 0; i < prev.gridSize && i < channels.length; i++) {
        nextSlots[i] = channels[i].id;
      }
      return { ...prev, slots: nextSlots };
    });
  }, [channels, channelMap]);

  // Esc exits fullscreen mode
  useEffect(() => {
    if (fullscreenSlot === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreenSlot(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fullscreenSlot]);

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
      const g = groups.get(ch.device_id);
      if (g) {
        g.items.push(ch);
      } else {
        groups.set(ch.device_id, { deviceName: ch.device_name, items: [ch] });
      }
    }
    return Array.from(groups.values());
  }, [filteredChannels]);

  const assignChannelToSlot = (channelId: string) => {
    setLayout((prev) => {
      const nextSlots = [...prev.slots];
      // Prefer active focused slot if it's empty, otherwise first empty slot in current grid, otherwise focused slot
      const visible = nextSlots.slice(0, prev.gridSize);
      const targetIdx =
        !visible[focusedSlot]
          ? focusedSlot
          : visible.findIndex((s) => !s || !channelMap.has(s)) !== -1
            ? visible.findIndex((s) => !s || !channelMap.has(s))
            : focusedSlot;

      nextSlots[targetIdx] = channelId;
      return { ...prev, slots: nextSlots };
    });
  };

  const handleDropPayload = (targetSlot: number, payload: DragDropPayload) => {
    setLayout((prev) => {
      const nextSlots = [...prev.slots];
      if (payload.type === 'channel') {
        nextSlots[targetSlot] = payload.channelId;
      } else if (payload.type === 'slot' && payload.fromSlot !== targetSlot) {
        const temp = nextSlots[targetSlot];
        nextSlots[targetSlot] = nextSlots[payload.fromSlot];
        nextSlots[payload.fromSlot] = temp;
      }
      return { ...prev, slots: nextSlots };
    });
    setFocusedSlot(targetSlot);
  };

  const handleGridChange = (size: GridSize) => {
    setFullscreenSlot(null);
    setFocusedSlot((f) => (f < size ? f : 0));
    setLayout((prev) => ({ ...prev, gridSize: size }));
  };

  const handleClearAll = () => {
    setFullscreenSlot(null);
    setLayout((prev) => ({
      ...prev,
      slots: Array.from({ length: 16 }, () => null),
    }));
  };

  const gridColsClass =
    layout.gridSize === 1
      ? 'grid-cols-1'
      : layout.gridSize === 4
        ? 'grid-cols-1 sm:grid-cols-2'
        : layout.gridSize === 9
          ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
          : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4';

  const activeFullscreenChannel =
    fullscreenSlot !== null && layout.slots[fullscreenSlot]
      ? (channelMap.get(layout.slots[fullscreenSlot] as string) ?? null)
      : null;

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-[#11161D] px-4 py-3">
        <div>
          <h2 className="text-base font-semibold text-slate-100">Live View Multi-Kamera</h2>
          <p className="text-xs text-slate-400">
            Sub stream aktif di mode grid · Main stream otomatis saat layar penuh · Satu koneksi RTSP shared via MediaMTX
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Grid selector */}
          <div
            className="inline-flex rounded-md border border-slate-800 bg-slate-950 p-1"
            role="group"
            aria-label="Pilih tata letak grid kamera"
          >
            {(
              [
                { size: 1, label: '1', icon: Square },
                { size: 4, label: '4', icon: Grid2x2 },
                { size: 9, label: '9', icon: Grid3x3 },
                { size: 16, label: '16', icon: LayoutGrid },
              ] as const
            ).map(({ size, label, icon: Icon }) => (
              <button
                key={size}
                type="button"
                onClick={() => handleGridChange(size)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer font-mono tabular-nums',
                  layout.gridSize === size && fullscreenSlot === null
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-slate-100',
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={() => channelsQuery.refetch()}
            disabled={channelsQuery.isFetching}
          >
            <RefreshCw className={cn('h-3.5 w-3.5', channelsQuery.isFetching && 'animate-spin')} />
            Muat Ulang
          </Button>

          <Button variant="outline" size="sm" onClick={handleClearAll}>
            <Trash2 className="h-3.5 w-3.5" />
            Kosongkan Grid
          </Button>
        </div>
      </div>

      {/* Main Split Workspace: Left Camera Tree + Right Video Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-[280px_minmax(0,1fr)] gap-4 items-start">
        {/* Camera Selector Sidebar */}
        <aside className="rounded-lg border border-slate-800 bg-[#11161D] p-3 space-y-3">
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
            <p className="text-xs text-slate-400 py-6 text-center">Memuat daftar kamera...</p>
          ) : groupedByDevice.length === 0 ? (
            <div className="py-8 px-3 text-center space-y-2">
              <HardDrive className="mx-auto h-7 w-7 text-slate-600" />
              <p className="text-xs text-slate-400">
                Belum ada channel kamera aktif yang terdaftar.
              </p>
              <Link to="/devices" className="inline-block">
                <Button size="sm" variant="secondary">
                  Tambah DVR/NVR
                </Button>
              </Link>
            </div>
          ) : (
            <div className="space-y-3 max-h-[620px] overflow-y-auto pr-1">
              {groupedByDevice.map((group) => (
                <div key={group.deviceName} className="space-y-1">
                  <div className="flex items-center gap-1.5 px-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    <HardDrive className="h-3 w-3 text-slate-500 shrink-0" />
                    <span className="truncate">{group.deviceName}</span>
                  </div>
                  <div className="space-y-1">
                    {group.items.map((ch) => {
                      const assignedIdx = layout.slots
                        .slice(0, layout.gridSize)
                        .indexOf(ch.id);
                      return (
                        <button
                          key={ch.id}
                          type="button"
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.effectAllowed = 'move';
                            e.dataTransfer.setData(
                              'application/json',
                              JSON.stringify({
                                type: 'channel',
                                channelId: ch.id,
                              } satisfies DragDropPayload),
                            );
                          }}
                          onClick={() => assignChannelToSlot(ch.id)}
                          className={cn(
                            'w-full flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-left text-xs transition-colors cursor-pointer',
                            assignedIdx !== -1
                              ? 'border-blue-500/40 bg-blue-950/20 text-slate-100'
                              : 'border-transparent bg-slate-950/60 text-slate-300 hover:border-slate-800 hover:bg-slate-900',
                          )}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Camera className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                            <div className="min-w-0">
                              <p className="font-medium truncate">{ch.name}</p>
                              <p className="text-[11px] text-slate-500 font-mono tabular-nums truncate">
                                CH{ch.channel_number} · {ch.codec}
                                {ch.resolution ? ` · ${ch.resolution}` : ''}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            {ch.ptz_supported && (
                              <Move className="h-3 w-3 text-blue-400" aria-label="Mendukung PTZ" />
                            )}
                            {assignedIdx !== -1 && (
                              <span className="text-[11px] font-mono tabular-nums text-blue-400">
                                #{assignedIdx + 1}
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </aside>

        {/* Grid or Expanded Main-Stream Spotlight */}
        <section className="min-w-0">
          {fullscreenSlot !== null && activeFullscreenChannel ? (
            <div className="h-[72vh] min-h-[420px]">
              <VideoTile
                slotIndex={fullscreenSlot}
                channel={activeFullscreenChannel}
                isFullscreen={true}
                isFocused={true}
                onFocusSlot={() => {}}
                onToggleFullscreen={() => setFullscreenSlot(null)}
                onClearSlot={() => setFullscreenSlot(null)}
                onDropPayload={handleDropPayload}
              />
            </div>
          ) : (
            <div className={cn('grid gap-3', gridColsClass)}>
              {Array.from({ length: layout.gridSize }, (_, idx) => {
                const channelId = layout.slots[idx];
                const ch = channelId ? (channelMap.get(channelId) ?? null) : null;
                return (
                  <VideoTile
                    key={idx}
                    slotIndex={idx}
                    channel={ch}
                    isFullscreen={false}
                    isFocused={focusedSlot === idx}
                    onFocusSlot={() => setFocusedSlot(idx)}
                    onToggleFullscreen={() => setFullscreenSlot(idx)}
                    onClearSlot={() =>
                      setLayout((prev) => {
                        const nextSlots = [...prev.slots];
                        nextSlots[idx] = null;
                        return { ...prev, slots: nextSlots };
                      })
                    }
                    onDropPayload={handleDropPayload}
                  />
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
