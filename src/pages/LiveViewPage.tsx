import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  Camera,
  Grid2x2,
  Grid3x3,
  HardDrive,
  LayoutGrid,
  Maximize2,
  Minimize2,
  Move,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Sparkles,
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
  const [theaterMode, setTheaterMode] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [treeOpen, setTreeOpen] = useState(true);

  useEffect(() => {
    if (!theaterMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTheaterMode(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [theaterMode]);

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
    staleTime: 15_000,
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

  const handleAutoFill = () => {
    if (channels.length === 0) return;
    setLayout((prev) => {
      const nextSlots = [...prev.slots];
      const used = new Set(nextSlots.slice(0, prev.gridSize).filter((id): id is string => Boolean(id)));
      const ordered = [...channels].sort((a, b) =>
        a.device_status === 'online' && b.device_status !== 'online' ? -1 : 0,
      );
      const candidates = ordered.filter((ch) => !used.has(ch.id));
      let cIdx = 0;
      for (let i = 0; i < prev.gridSize && cIdx < candidates.length; i++) {
        if (!nextSlots[i]) {
          nextSlots[i] = candidates[cIdx++].id;
        }
      }
      return { ...prev, slots: nextSlots };
    });
  };

  const gridColsClass =
    layout.gridSize === 1
      ? 'grid-cols-1'
      : layout.gridSize === 4
        ? 'grid-cols-1 sm:grid-cols-2'
        : layout.gridSize === 9
          ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
          : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4';


  return (
    <div
      className={cn(
        'space-y-3',
        theaterMode && 'fixed inset-0 z-50 bg-[#07090D] p-3 overflow-y-auto',
      )}
    >
      {/* Compact Matrix Control Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-white/[0.08] bg-[#0E1218] px-3 py-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setTreeOpen((v) => !v)}
            title={treeOpen ? 'Sembunyikan daftar kamera' : 'Tampilkan daftar kamera'}
          >
            {treeOpen ? (
              <PanelLeftClose className="h-3.5 w-3.5" />
            ) : (
              <PanelLeftOpen className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">Kamera</span>
          </Button>
          <span className="hidden md:inline text-xs text-slate-500 truncate">
            Grid: Sub Stream · Layar Penuh: Main Stream · Shared MediaMTX
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex rounded border border-white/10 bg-[#07090D] p-0.5"
            role="group"
            aria-label="Pilih tata letak grid kamera"
          >
            {(
              [
                { size: 1, label: '1x1', icon: Square },
                { size: 4, label: '2x2', icon: Grid2x2 },
                { size: 9, label: '3x3', icon: Grid3x3 },
                { size: 16, label: '4x4', icon: LayoutGrid },
              ] as const
            ).map(({ size, label, icon: Icon }) => (
              <button
                key={size}
                type="button"
                onClick={() => handleGridChange(size)}
                className={cn(
                  'inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors cursor-pointer font-mono tabular-nums',
                  layout.gridSize === size && fullscreenSlot === null
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-400 hover:text-slate-100',
                )}
              >
                <Icon className="h-3 w-3" />
                {label}
              </button>
            ))}
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={handleAutoFill}
            disabled={channels.length === 0}
            title="Isi slot kosong dengan kamera tersedia"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Isi Otomatis
          </Button>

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

          <Button
            variant={theaterMode ? 'default' : 'outline'}
            size="sm"
            onClick={() => setTheaterMode((v) => !v)}
            title={theaterMode ? 'Keluar layar penuh (Esc)' : 'Layar penuh konsol'}
          >
            {theaterMode ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">
              {theaterMode ? 'Keluar Penuh' : 'Layar Penuh'}
            </span>
          </Button>
        </div>
      </div>

      {/* Main Split Workspace: Collapsible Camera Tree + Video Matrix */}
      <div
        className={cn(
          'grid grid-cols-1 gap-3 items-start',
          treeOpen && 'xl:grid-cols-[260px_minmax(0,1fr)]',
        )}
      >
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
                            'w-full flex items-center justify-between gap-2 rounded border px-2 py-1.5 text-left text-xs transition-colors cursor-pointer',
                            assignedIdx !== -1
                              ? 'border-sky-500/40 bg-sky-500/10 text-slate-100'
                              : 'border-transparent bg-[#090C11] text-slate-300 hover:border-white/10 hover:bg-white/[0.04]',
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
        )}

        {/* Keep all tiles mounted; fullscreen changes layout without destroying media elements. */}
        <section className="min-w-0">
          <div
            className={cn(
              fullscreenSlot !== null
                ? 'h-[72vh] min-h-[420px]'
                : cn('grid gap-3', gridColsClass),
            )}
          >
            {Array.from({ length: layout.gridSize }, (_, idx) => {
              const channelId = layout.slots[idx];
              const ch = channelId ? (channelMap.get(channelId) ?? null) : null;
              const visible = fullscreenSlot === null || fullscreenSlot === idx;
              return (
                <div key={idx} className={visible ? 'h-full min-h-0' : 'hidden'}>
                  <VideoTile
                    slotIndex={idx}
                    channel={ch}
                    isFullscreen={fullscreenSlot === idx}
                    isFocused={fullscreenSlot === idx || focusedSlot === idx}
                    onFocusSlot={() => setFocusedSlot(idx)}
                    onToggleFullscreen={() =>
                      setFullscreenSlot(fullscreenSlot === idx ? null : idx)
                    }
                    onClearSlot={() =>
                      setLayout((prev) => {
                        const nextSlots = [...prev.slots];
                        nextSlots[idx] = null;
                        return { ...prev, slots: nextSlots };
                      })
                    }
                    onDropPayload={handleDropPayload}
                  />
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
