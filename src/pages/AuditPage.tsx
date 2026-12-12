import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileText, RefreshCw, Search } from 'lucide-react';
import { apiClient } from '@/src/api/client';
import { cn, formatDateTime } from '@/src/lib/utils';

export function AuditPage() {
  const [actionFilter, setActionFilter] = useState('');
  const [actorFilter, setActorFilter] = useState('');

  const auditQuery = useQuery({
    queryKey: ['audit-logs', actionFilter.trim(), actorFilter.trim()],
    queryFn: () => apiClient.listAuditLogs(100, actionFilter, actorFilter),
  });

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
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-slate-800 bg-[#11161D] p-3">
        <label className="block">
          <span className="sr-only">Filter aksi</span>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
            <input
              type="text"
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              placeholder="Filter aksi (mis. device, user, ptz, auth)..."
              className="w-full rounded-md border border-slate-800 bg-[#0B0F14] pl-9 pr-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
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
              className="w-full rounded-md border border-slate-800 bg-[#0B0F14] pl-9 pr-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
            />
          </div>
        </label>
      </div>

      <div className="rounded-lg border border-slate-800 bg-[#11161D] overflow-hidden">
        {auditQuery.isLoading ? (
          <div className="p-6 text-sm text-slate-400">Memuat catatan audit...</div>
        ) : (auditQuery.data ?? []).length === 0 ? (
          <div className="p-12 text-center">
            <FileText className="mx-auto h-9 w-9 text-slate-600 mb-3" />
            <p className="text-sm text-slate-400">
              {actionFilter || actorFilter
                ? 'Tidak ada catatan audit yang cocok dengan filter.'
                : 'Belum ada catatan aktivitas audit.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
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
                {(auditQuery.data ?? []).map((entry) => (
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
                    <td className="py-3 px-4 text-sm text-slate-300">{entry.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
