import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Download,
  FileSearch,
  Lock,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { downloadCsv } from '../lib/csvExport.ts';
import { authFetch } from '../lib/firebase.ts';
import { realtimeClient } from '../lib/realtime-client.ts';
import type { SessionProfile } from '../shared/types.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  StaleDataBanner,
  formatShortTime,
} from './PageState.tsx';

interface ActivityRow {
  id: number;
  projectId: number | null;
  eventType: string;
  title: string;
  summary: string;
  actorName: string;
  sourceType: string;
  sourceId: number | null;
  sourceLabel: string;
  createdAt: string;
}

interface AuditRow {
  id: number;
  category: string;
  action: string;
  actorName: string;
  actorRole: string;
  targetType: string;
  targetLabel: string;
  detail: string;
  createdAt: string;
}

const EVENT_TYPE_LABELS: Record<string, string> = {
  all: 'Semua Aktivitas',
  project_created: 'Pembuatan Proyek',
  project_status: 'Status Proyek',
  issue_created: 'Isu Baru',
  issue_status: 'Status Isu',
  document_created: 'Dokumen',
  knowledge_draft: 'Draf Pengetahuan',
  knowledge_verified: 'Pengetahuan Resmi',
  agent_run: 'Aktivitas Agen AI',
  agent_packet: 'Paket Antar Agen',
  agent_approval: 'Persetujuan Owner',
  member_created: 'Karyawan Baru',
  branch_created: 'Catatan Cabang',
  branch_activated: 'Aktivasi Cabang',
  task_created: 'Tugas Kanban Baru',
  task_status: 'Status Tugas Kanban',
  meeting_minutes: 'Notulen Rapat AI',
  daily_brief: 'Ringkasan Harian AI',
  studio_theme: 'Tema Studio 3D',
};

export function AktivitasView({ session }: { session: SessionProfile }) {
  const [tab, setTab] = useState<'chronology' | 'audit'>('chronology');
  const [activities, setActivities] = useState<ActivityRow[]>([]);
  const [audits, setAudits] = useState<AuditRow[]>([]);
  const [canViewAudit, setCanViewAudit] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [eventFilter, setEventFilter] = useState('all');
  const [auditCategoryFilter, setAuditCategoryFilter] = useState('all');

  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    else setRefreshing(true);
    setError(null);
    try {
      const res = await authFetch('/api/activity');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memuat kronologi aktivitas.');
      setActivities((json.activities ?? []) as ActivityRow[]);
      setAudits((json.audits ?? []) as AuditRow[]);
      setCanViewAudit(Boolean(json.canViewAudit));
      setLastUpdatedAt(json.lastUpdatedAt ?? new Date().toISOString());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat kronologi aktivitas.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  useEffect(() => {
    const unsub = realtimeClient.subscribe((evt) => {
      if (
        evt.type === 'activity:created' ||
        evt.type === 'project:updated' ||
        evt.type === 'issue:updated' ||
        evt.type === 'task:updated' ||
        evt.type === 'knowledge:updated' ||
        evt.type === 'agent:updated' ||
        evt.type === 'studio:updated' ||
        evt.type === 'branch:created' ||
        evt.type === 'branch:updated'
      ) {
        void loadData(true);
      }
    });
    return unsub;
  }, [loadData]);

  const filteredActivities = useMemo(() => {
    const q = search.trim().toLowerCase();
    return activities.filter((item) => {
      if (eventFilter !== 'all' && item.eventType !== eventFilter) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.summary.toLowerCase().includes(q) ||
        item.actorName.toLowerCase().includes(q) ||
        item.sourceLabel.toLowerCase().includes(q)
      );
    });
  }, [activities, eventFilter, search]);

  const auditCategories = useMemo(() => {
    const set = new Set(audits.map((a) => a.category));
    return ['all', ...Array.from(set)];
  }, [audits]);

  const filteredAudits = useMemo(() => {
    const q = search.trim().toLowerCase();
    return audits.filter((item) => {
      if (auditCategoryFilter !== 'all' && item.category !== auditCategoryFilter) return false;
      if (!q) return true;
      return (
        item.action.toLowerCase().includes(q) ||
        item.targetLabel.toLowerCase().includes(q) ||
        item.detail.toLowerCase().includes(q) ||
        item.actorName.toLowerCase().includes(q)
      );
    });
  }, [audits, auditCategoryFilter, search]);

  if (loading) return <LoadingState label="Memuat kronologi aktivitas Office AI..." />;
  if (error) return <ErrorState message={error} onRetry={() => loadData(false)} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#1C324A] pb-4">
        <div>
          <p className="text-xs font-medium text-teal-400">
            Catatan Kerja Terverifikasi · {session.office.name}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-50">
            Aktivitas &amp; Jejak Audit
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-400">
            Kronologi aktivitas operasional yang tercatat resmi di Office AI. Pesan pribadi dan
            aktivitas di luar platform tidak dikumpulkan.
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-[#1C324A] bg-[#0D1B2A] p-1">
          <button
            type="button"
            onClick={() => setTab('chronology')}
            className={`inline-flex items-center gap-2 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors ${
              tab === 'chronology'
                ? 'bg-teal-500 text-slate-950'
                : 'text-slate-300 hover:text-slate-100'
            }`}
          >
            <Activity className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Kronologi ({activities.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('audit')}
            className={`inline-flex items-center gap-2 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors ${
              tab === 'audit'
                ? 'bg-teal-500 text-slate-950'
                : 'text-slate-300 hover:text-slate-100'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Jejak Audit ({canViewAudit ? audits.length : 'Terbatas'})</span>
          </button>
        </div>
      </div>

      <StaleDataBanner
        lastUpdatedAt={lastUpdatedAt}
        onRefresh={() => loadData(true)}
        refreshing={refreshing}
      />

      {/* Search & Filter Row */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[240px] flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={
              tab === 'chronology'
                ? 'Cari judul aktivitas, aktor, atau kode sumber...'
                : 'Cari tindakan audit, target, atau alasan perubahan...'
            }
            className="w-full rounded-lg border border-[#243E59] bg-[#0D1B2A] py-2 pl-9 pr-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-teal-500 focus:outline-none"
          />
        </div>

        {tab === 'chronology' ? (
          <>
            <select
              aria-label="Filter jenis aktivitas"
              value={eventFilter}
              onChange={(e) => setEventFilter(e.target.value)}
              className="rounded-lg border border-[#243E59] bg-[#0D1B2A] px-3 py-2 text-xs text-slate-200 focus:border-teal-500 focus:outline-none"
            >
              {Object.entries(EVENT_TYPE_LABELS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() =>
                downloadCsv(
                  `kronologi-aktivitas-${new Date().toISOString().slice(0, 10)}.csv`,
                  ['Waktu', 'Jenis', 'Sumber', 'Aktor', 'Judul', 'Ringkasan'],
                  filteredActivities.map((a) => [
                    a.createdAt,
                    EVENT_TYPE_LABELS[a.eventType] ?? a.eventType,
                    a.sourceLabel,
                    a.actorName,
                    a.title,
                    a.summary,
                  ]),
                )
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#243E59] bg-[#0D1B2A] px-3 py-2 text-xs font-medium text-slate-200 hover:border-teal-500/60 hover:text-teal-300 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Ekspor Aktivitas CSV</span>
            </button>
          </>
        ) : (
          canViewAudit && (
            <>
              <select
                aria-label="Filter kategori audit"
                value={auditCategoryFilter}
                onChange={(e) => setAuditCategoryFilter(e.target.value)}
                className="rounded-lg border border-[#243E59] bg-[#0D1B2A] px-3 py-2 text-xs text-slate-200 focus:border-teal-500 focus:outline-none"
              >
                {auditCategories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat === 'all' ? 'Semua Kategori Audit' : cat}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() =>
                  downloadCsv(
                    `jejak-audit-${new Date().toISOString().slice(0, 10)}.csv`,
                    ['Waktu', 'Kategori', 'Tindakan', 'Aktor', 'Jabatan', 'Tipe Target', 'Target', 'Rincian'],
                    filteredAudits.map((row) => [
                      row.createdAt,
                      row.category,
                      row.action,
                      row.actorName,
                      row.actorRole,
                      row.targetType,
                      row.targetLabel,
                      row.detail,
                    ]),
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#243E59] bg-[#0D1B2A] px-3 py-2 text-xs font-medium text-slate-200 hover:border-teal-500/60 hover:text-teal-300 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Ekspor Audit CSV</span>
              </button>
            </>
          )
        )}
      </div>

      {tab === 'chronology' && (
        <section className="rounded-xl border border-[#1C324A] bg-[#0D1B2A]">
          {filteredActivities.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title="Tidak ada aktivitas yang cocok"
                description="Ubah kata kunci pencarian atau jenis filter untuk melihat riwayat kerja lainnya."
              />
            </div>
          ) : (
            <ul className="divide-y divide-[#1C324A]">
              {filteredActivities.map((item) => (
                <li key={item.id} className="px-5 py-4 transition-colors hover:bg-[#122436]/40">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                        <span className="font-mono text-teal-400">{item.sourceLabel}</span>
                        <span>·</span>
                        <span>{EVENT_TYPE_LABELS[item.eventType] ?? item.eventType}</span>
                        <span>·</span>
                        <span>Oleh {item.actorName}</span>
                      </div>
                      <h3 className="mt-1 text-sm font-semibold text-slate-100">{item.title}</h3>
                      <p className="mt-1 text-xs leading-relaxed text-slate-300">{item.summary}</p>
                    </div>
                    <time className="shrink-0 font-mono text-xs text-slate-400 tabular-nums">
                      {formatShortTime(item.createdAt)}
                    </time>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {tab === 'audit' && (
        <section>
          {!canViewAudit ? (
            <div className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-8 text-center">
              <Lock className="mx-auto h-7 w-7 text-amber-400" aria-hidden="true" />
              <h2 className="mt-3 text-base font-semibold text-slate-100">
                Jejak Audit Terbatas untuk Owner &amp; Auditor Berizin
              </h2>
              <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-slate-400">
                Peran aktif Anda ({session.effectiveMember.jobRoleName}) tidak memiliki izin{' '}
                <span className="font-mono text-slate-300">audit:read</span>. Isi log audit sensitif
                tidak ditampilkan.
              </p>
            </div>
          ) : filteredAudits.length === 0 ? (
            <EmptyState
              title="Belum ada entri audit yang sesuai"
              description="Perubahan izin, transisi status penting, pengesahan pengetahuan, dan persetujuan agen akan muncul di sini."
            />
          ) : (
            <div className="overflow-x-auto rounded-xl border border-[#1C324A] bg-[#0D1B2A]">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#1C324A] bg-[#091624] text-slate-400">
                  <tr>
                    <th className="px-4 py-3 font-medium">Waktu</th>
                    <th className="px-4 py-3 font-medium">Kategori &amp; Tindakan</th>
                    <th className="px-4 py-3 font-medium">Aktor</th>
                    <th className="px-4 py-3 font-medium">Target</th>
                    <th className="px-4 py-3 font-medium">Rincian / Alasan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1C324A] text-slate-200">
                  {filteredAudits.map((row) => (
                    <tr key={row.id} className="hover:bg-[#122436]/40">
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-slate-400 tabular-nums">
                        {formatShortTime(row.createdAt)}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-100">{row.action}</div>
                        <div className="mt-0.5 text-slate-400">{row.category}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-100">{row.actorName}</div>
                        <div className="text-slate-400">{row.actorRole}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="inline-flex items-center gap-1.5 font-mono text-teal-300">
                          <FileSearch className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>{row.targetLabel}</span>
                        </div>
                        <div className="mt-0.5 text-slate-400">{row.targetType}</div>
                      </td>
                      <td className="max-w-sm px-4 py-3 leading-relaxed text-slate-300">
                        {row.detail}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
