import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Calendar, FileText, RefreshCw, Search, ShieldCheck, X } from 'lucide-react';
import { apiClient } from '@/src/api/client';
import { cn, formatDateTime } from '@/src/lib/utils';

export function AuditPage() {
  const [actionFilter, setActionFilter] = useState('');
  const [actorFilter, setActorFilter] = useState('');
  const [targetFilter, setTargetFilter] = useState('');
  const [dateFilter, setDateFilter] = useState('');

  const auditQuery = useQuery({
    queryKey: ['audit-logs', actionFilter.trim(), actorFilter.trim()],
    queryFn: () => apiClient.listAuditLogs(100, actionFilter, actorFilter),
  });

  const entries = useMemo(() => (auditQuery.data ?? []).filter((entry) => {
    if (targetFilter && !entry.target_type.toLowerCase().includes(targetFilter.toLowerCase())) return false;
    if (dateFilter && !entry.created_at.startsWith(dateFilter)) return false;
    return true;
  }), [auditQuery.data, dateFilter, targetFilter]);
  const clearFilters = () => { setActionFilter(''); setActorFilter(''); setTargetFilter(''); setDateFilter(''); };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-100 tracking-tight">Audit Log</h2>
          <p className="mt-1 text-sm text-slate-400">
            Catatan aktivitas autentikasi, perubahan perangkat DVR/NVR, kontrol PTZ, dan
            administrasi pengguna.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void auditQuery.refetch()}
          className="inline-flex items-center gap-2 rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 cursor-pointer self-start sm:self-auto"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', auditQuery.isFetching && 'animate-spin')} />
          <span>Muat Ulang</span>
        </button>
      </div>

      {/* Filter Bar */}
      <div className="grid grid-cols-1 gap-3 rounded border border-white/[0.08] bg-[#0E1218] p-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="block">
          <span className="sr-only">Filter target</span>
          <input value={targetFilter} onChange={(e) => setTargetFilter(e.target.value)} placeholder="Target (device, user...)" className="w-full rounded border border-white/10 bg-[#07090D] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none" />
        </label>
        <label className="relative block">
          <Calendar className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
          <input type="date" value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} className="w-full rounded border border-white/10 bg-[#07090D] py-2 pl-9 pr-3 text-sm text-slate-100 focus:border-sky-500 focus:outline-none" />
        </label>
        <label className="block">
          <span className="sr-only">Filter aksi</span>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
            <input
              type="text"
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              placeholder="Filter aksi (mis. device, user, ptz, auth)..."
              className="w-full rounded border border-white/10 bg-[#07090D] pl-9 pr-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
            />
          </div>
        </label>

        <label className="block">
          <span className="sr-only">Filter aktor</span>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
            <input
              type="text"
              value={actorFilter}
              onChange={(e) => setActorFilter(e.target.value)}
              placeholder="Filter username aktor (mis. admin)..."
              className="w-full rounded border border-white/10 bg-[#07090D] pl-9 pr-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
            />
          </div>
        </label>
        <div className="flex items-center gap-2 lg:col-span-2">
          <div className="flex-1 text-xs text-slate-500">{entries.length} catatan ditemukan</div>
          {(actionFilter || actorFilter || targetFilter || dateFilter) && <button type="button" onClick={clearFilters} className="inline-flex items-center gap-1 rounded px-2 py-2 text-xs text-slate-400 hover:bg-white/[0.06] hover:text-white"><X className="h-3.5 w-3.5" />Reset</button>}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div className="rounded border border-white/[0.08] bg-[#0E1218] p-4"><FileText className="h-4 w-4 text-sky-400" /><div className="mt-2 text-xl font-bold font-mono tabular-nums text-slate-100">{entries.length}</div><div className="text-xs text-slate-500">Total aktivitas</div></div>
        <div className="rounded border border-white/[0.08] bg-[#0E1218] p-4"><ShieldCheck className="h-4 w-4 text-emerald-400" /><div className="mt-2 text-xl font-bold font-mono tabular-nums text-slate-100">{new Set(entries.map((entry) => entry.actor_username)).size}</div><div className="text-xs text-slate-500">Aktor unik</div></div>
        <div className="rounded border border-white/[0.08] bg-[#0E1218] p-4"><Calendar className="h-4 w-4 text-amber-400" /><div className="mt-2 text-xl font-bold font-mono tabular-nums text-slate-100">{new Set(entries.map((entry) => entry.action)).size}</div><div className="text-xs text-slate-500">Jenis aksi</div></div>
      </div>

      <div className="rounded border border-white/[0.08] bg-[#0E1218] overflow-hidden">
        {auditQuery.isLoading ? (
          <div className="p-6 text-sm text-slate-400">Memuat catatan audit...</div>
        ) : entries.length === 0 ? (
          <div className="p-12 text-center">
            <FileText className="mx-auto h-9 w-9 text-slate-600 mb-3" />
            <p className="text-sm text-slate-400">
              {actionFilter || actorFilter
                ? 'Tidak ada catatan audit yang cocok dengan filter.'
                : 'Belum ada catatan aktivitas audit.'}
            </p>
          </div>
        ) : (
          <>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-xs font-medium text-slate-400 bg-[#0E1319]">
                  <th className="py-3 px-4">Waktu</th>
                  <th className="py-3 px-4">Aktor</th>
                  <th className="py-3 px-4">Aksi</th>
                  <th className="py-3 px-4">Ringkasan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-sm">
                {entries.map((entry) => (
                  <tr key={entry.id} className="hover:bg-slate-800/30 transition-colors">
                    <td className="py-3 px-4 text-xs font-mono text-slate-400 tabular-nums whitespace-nowrap">
                      {formatDateTime(entry.created_at)}
                    </td>
                    <td className="py-3 px-4 text-xs font-medium text-slate-200 whitespace-nowrap">
                      {entry.actor_username}
                    </td>
                    <td className="py-3 px-4 text-xs font-mono text-blue-400 whitespace-nowrap">
                      {entry.action}
                    </td>
                    <td className="py-3 px-4 text-sm text-slate-300"><div>{entry.summary}</div><div className="mt-1 text-xs text-slate-500">{entry.target_type}{entry.target_id ? ` · ${entry.target_id}` : ''}{entry.source_ip ? ` · IP ${entry.source_ip}` : ''}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="space-y-3 p-3 md:hidden">
            {entries.map((entry) => <article key={entry.id} className="rounded-lg border border-slate-800 bg-[#0E1319] p-4"><div className="flex items-start justify-between gap-3"><span className="font-mono text-xs text-blue-400">{entry.action}</span><span className="text-[11px] text-slate-500">{formatDateTime(entry.created_at)}</span></div><div className="mt-3 text-sm text-slate-200">{entry.summary}</div><div className="mt-2 text-xs text-slate-500">{entry.actor_username} · {entry.target_type}{entry.source_ip ? ` · ${entry.source_ip}` : ''}</div></article>)}
          </div>
          </>
        )}
      </div>
    </div>
  );
}
