import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  Building2,
  ClipboardCheck,
  Cpu,
  FolderKanban,
  Network,
  Send,
  Server,
  Sparkles,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { realtimeClient } from '../lib/realtime-client.ts';
import type { DailyBriefItem, DashboardPayload, NavRoute, SessionProfile } from '../shared/types.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  StaleDataBanner,
  StatusIndicator,
  formatShortTime,
} from './PageState.tsx';

export interface DashboardNavigationIntent {
  route: NavRoute;
  officeTab?: 'live' | 'projects' | 'tasks' | 'issues' | 'documents' | 'agents' | 'members';
  filter?: string;
}

export function DashboardView({
  session,
  onNavigate,
  onNotificationsLoaded,
}: {
  session: SessionProfile;
  onNavigate: (intent: DashboardNavigationIntent) => void;
  onNotificationsLoaded?: (items: DashboardPayload['notifications']) => void;
}) {
  const [period, setPeriod] = useState<'7d' | '30d' | '90d' | 'custom'>('30d');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dailyBrief, setDailyBrief] = useState<DailyBriefItem | null>(null);
  const [briefBusy, setBriefBusy] = useState(false);
  const [briefError, setBriefError] = useState<string | null>(null);
  const [quickCmdText, setQuickCmdText] = useState('');
  const [quickCmdPriority, setQuickCmdPriority] = useState<'Rendah' | 'Sedang' | 'Tinggi' | 'Kritis'>('Tinggi');
  const [quickCmdBusy, setQuickCmdBusy] = useState(false);
  const [quickCmdNotice, setQuickCmdNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const handleQuickCommandSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = quickCmdText.trim();
    if (trimmed.length < 6 || quickCmdBusy || !session.effectiveMember.isOwner) return;
    setQuickCmdBusy(true);
    setQuickCmdNotice(null);
    try {
      const res = await authFetch('/api/autonomous/commands', {
        method: 'POST',
        body: JSON.stringify({
          commandText: trimmed,
          priority: quickCmdPriority,
          idempotencyKey: `dash-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal mengirim perintah ke AI Chief Coordinator.');
      setQuickCmdText('');
      setQuickCmdNotice({
        kind: 'ok',
        text: `Perintah ${json.command?.code ?? ''} diterima Chief Coordinator AI. Tim agen spesialis mulai bekerja otomatis.`,
      });
      void loadDashboard(true);
    } catch (err) {
      setQuickCmdNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengirim perintah otonom.',
      });
    } finally {
      setQuickCmdBusy(false);
    }
  };

  const loadDailyBrief = useCallback(async () => {
    try {
      const res = await authFetch('/api/dashboard/daily-brief');
      const json = await res.json();
      if (res.ok && Array.isArray(json.briefs) && json.briefs.length > 0) {
        setDailyBrief(json.briefs[0] as DailyBriefItem);
      }
    } catch {
      // Optional background brief load
    }
  }, []);

  const handleGenerateDailyBrief = async () => {
    if (briefBusy) return;
    setBriefBusy(true);
    setBriefError(null);
    try {
      const res = await authFetch('/api/dashboard/daily-brief', { method: 'POST' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal menyusun ringkasan harian AI.');
      if (json.brief) {
        setDailyBrief(json.brief as DailyBriefItem);
      }
    } catch (err) {
      setBriefError(err instanceof Error ? err.message : 'Gagal menyusun ringkasan harian AI.');
    } finally {
      setBriefBusy(false);
    }
  };

  const loadDashboard = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      else setRefreshing(true);
      setError(null);
      try {
        const params = new URLSearchParams({ period });
        if (period === 'custom' && customFrom) params.set('from', customFrom);
        if (period === 'custom' && customTo) params.set('to', customTo);
        const res = await authFetch(`/api/dashboard?${params.toString()}`);
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json.error || 'Gagal memuat ringkasan dashboard.');
        }
        setData(json as DashboardPayload);
        onNotificationsLoaded?.((json as DashboardPayload).notifications);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Gagal memuat ringkasan dashboard.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [period, customFrom, customTo, onNotificationsLoaded],
  );

  useEffect(() => {
    void loadDashboard(false);
    void loadDailyBrief();
  }, [loadDashboard, loadDailyBrief]);

  useEffect(() => {
    return realtimeClient.subscribe((evt) => {
      if (
        evt.type === 'activity:created' ||
        evt.type === 'project:updated' ||
        evt.type === 'issue:updated' ||
        evt.type === 'task:updated' ||
        evt.type === 'knowledge:updated' ||
        evt.type === 'agent:updated' ||
        evt.type === 'server:updated' ||
        evt.type === 'autonomous:command_updated' ||
        evt.type === 'autonomous:task_updated'
      ) {
        void loadDashboard(true);
      }
    });
  }, [loadDashboard]);

  if (loading && !data) {
    return <LoadingState label="Menyiapkan ringkasan Dashboard Owner..." />;
  }

  if (error && !data) {
    return <ErrorState message={error} onRetry={() => void loadDashboard(false)} />;
  }

  if (!data) {
    return (
      <EmptyState
        title="Belum ada ringkasan tersedia"
        description="Mulai catat proyek atau aktivitas di Office Pusat agar ringkasan Owner muncul di sini."
        actionLabel="Buka Office Pusat"
        onAction={() => onNavigate({ route: 'office-pusat', officeTab: 'live' })}
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* Greeting + Period Filter Row */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-xs font-medium text-teal-400">
            Pusat Kendali Owner · {session.organization.name}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-50">
            Selamat datang, {session.effectiveMember.fullName}
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Ringkasan proyek aktif, isu terbuka, antrean tinjauan Owner, pembelajaran baru, dan
            kondisi layanan {session.office.name}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex items-center rounded-lg border border-[#1C324A] bg-[#0D1B2A] p-1"
            role="group"
            aria-label="Pilih rentang waktu metrik"
          >
            {(
              [
                { id: '7d', label: '7 Hari' },
                { id: '30d', label: '30 Hari' },
                { id: '90d', label: '90 Hari' },
                { id: 'custom', label: 'Khusus' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setPeriod(opt.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  period === opt.id
                    ? 'bg-teal-500 text-slate-950'
                    : 'text-slate-300 hover:text-slate-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {period === 'custom' && (
            <div className="flex items-center gap-2">
              <input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                aria-label="Tanggal mulai"
                className="rounded-lg border border-[#1C324A] bg-[#0D1B2A] px-2.5 py-1.5 text-xs text-slate-100"
              />
              <span className="text-xs text-slate-500">s/d</span>
              <input
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                aria-label="Tanggal akhir"
                className="rounded-lg border border-[#1C324A] bg-[#0D1B2A] px-2.5 py-1.5 text-xs text-slate-100"
              />
            </div>
          )}
        </div>
      </div>

      <StaleDataBanner
        lastUpdatedAt={data.lastUpdatedAt}
        onRefresh={() => void loadDashboard(true)}
        refreshing={refreshing}
      />

      {/* Universal Owner Command Input (High-Autonomy AI-First Organization) */}
      <section className="rounded-xl border border-teal-500/35 bg-gradient-to-r from-[#0D2134] via-[#0B1929] to-[#0D1B2A] p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-teal-500/40 bg-teal-500/15 text-teal-300">
              <Cpu className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-50">
                Universal Owner Command Input · Autonomous AI-First Organization
              </h2>
              <p className="mt-0.5 text-xs text-slate-400">
                Kirim perintah bahasa natural langsung dari Dashboard Owner. AI Chief Coordinator otomatis menyusun proyek, mendelegasikan tugas ke agen spesialis, mengawasi progres, dan menyusun laporan terverifikasi.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate({ route: 'command-center' })}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-teal-500/40 bg-teal-500/15 px-3.5 py-2 text-xs font-semibold text-teal-200 transition-colors hover:bg-teal-500/25"
          >
            <span>Buka Command Center</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        {session.effectiveMember.isOwner && (
          <form onSubmit={(e) => void handleQuickCommandSubmit(e)} className="mt-3.5 flex flex-col gap-2.5 sm:flex-row">
            <input
              type="text"
              value={quickCmdText}
              onChange={(e) => setQuickCmdText(e.target.value)}
              disabled={quickCmdBusy}
              placeholder='Ketik perintah Owner... contoh: "Susun strategi peluncuran layanan Q3 lengkap dengan riset pasar, desain, dan rencana teknis"'
              className="min-w-0 flex-1 rounded-lg border border-[#243E59] bg-[#07111C] px-3.5 py-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-teal-400 focus:outline-none disabled:opacity-60"
            />
            <select
              aria-label="Prioritas perintah"
              value={quickCmdPriority}
              onChange={(e) => setQuickCmdPriority(e.target.value as typeof quickCmdPriority)}
              disabled={quickCmdBusy}
              className="rounded-lg border border-[#243E59] bg-[#07111C] px-3 py-2 text-xs font-medium text-slate-200 focus:border-teal-400 focus:outline-none"
            >
              <option value="Rendah">Rendah</option>
              <option value="Sedang">Sedang</option>
              <option value="Tinggi">Tinggi</option>
              <option value="Kritis">Kritis</option>
            </select>
            <button
              type="submit"
              disabled={quickCmdBusy || quickCmdText.trim().length < 6}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-teal-500 px-4 py-2.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{quickCmdBusy ? 'Merencanakan...' : 'Kirim Perintah'}</span>
            </button>
          </form>
        )}

        {quickCmdNotice && (
          <div
            className={`mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
              quickCmdNotice.kind === 'ok'
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-500/35 bg-rose-500/10 text-rose-200'
            }`}
          >
            <span>{quickCmdNotice.text}</span>
            {quickCmdNotice.kind === 'ok' && (
              <button
                type="button"
                onClick={() => onNavigate({ route: 'command-center' })}
                className="font-semibold text-teal-300 underline hover:text-teal-200"
              >
                Pantau di Command Center
              </button>
            )}
          </div>
        )}
      </section>

      {/* 4 Primary Drill-Down KPI Cards */}
      <section aria-label="Metrik utama perusahaan" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <button
          type="button"
          onClick={() => onNavigate({ route: 'office-pusat', officeTab: 'projects', filter: 'active' })}
          className="group rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5 text-left transition-colors hover:border-teal-500/50"
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Proyek Aktif</span>
            <FolderKanban className="h-4 w-4 text-teal-400" aria-hidden="true" />
          </div>
          <div className="mt-3 font-mono text-3xl font-semibold tabular-nums text-slate-50">
            {data.metrics.activeProjects}
          </div>
          <div className="mt-2 flex items-center justify-between text-xs text-slate-400">
            <span>
              Berjalan · Terhambat · Ditinjau ({data.metrics.plannedProjects} direncanakan)
            </span>
            <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-500 transition-transform group-hover:translate-x-0.5 group-hover:text-teal-400" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate({ route: 'office-pusat', officeTab: 'issues', filter: 'open' })}
          className="group rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5 text-left transition-colors hover:border-teal-500/50"
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Isu Terbuka</span>
            <AlertCircle className="h-4 w-4 text-amber-400" aria-hidden="true" />
          </div>
          <div className="mt-3 font-mono text-3xl font-semibold tabular-nums text-slate-50">
            {data.metrics.openIssues}
          </div>
          <div className="mt-2 flex items-center justify-between text-xs text-slate-400">
            <span>
              4 status terbuka · {data.metrics.duplicateIssuesExcluded} duplikat dikecualikan
            </span>
            <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-500 transition-transform group-hover:translate-x-0.5 group-hover:text-teal-400" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate({ route: 'office-pusat', officeTab: 'agents', filter: 'approvals' })}
          className="group rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5 text-left transition-colors hover:border-teal-500/50"
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Tinjauan Owner</span>
            <ClipboardCheck className="h-4 w-4 text-teal-400" aria-hidden="true" />
          </div>
          <div className="mt-3 font-mono text-3xl font-semibold tabular-nums text-slate-50">
            {data.metrics.ownerReviews}
          </div>
          <div className="mt-2 flex items-center justify-between text-xs text-slate-400">
            <span>
              {data.metrics.pendingApprovals} persetujuan · {data.metrics.pendingKnowledgeDrafts} draf · {data.metrics.pendingAiRelations} usulan AI
            </span>
            <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-500 transition-transform group-hover:translate-x-0.5 group-hover:text-teal-400" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate({ route: 'neural-network', filter: 'learning' })}
          className="group rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5 text-left transition-colors hover:border-teal-500/50"
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Pembelajaran Baru</span>
            <BookOpen className="h-4 w-4 text-emerald-400" aria-hidden="true" />
          </div>
          <div className="mt-3 font-mono text-3xl font-semibold tabular-nums text-slate-50">
            {data.metrics.newLearnings}
          </div>
          <div className="mt-2 flex items-center justify-between text-xs text-slate-400">
            <span>Disahkan pada periode · {data.metrics.companyActivities} aktivitas</span>
            <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-500 transition-transform group-hover:translate-x-0.5 group-hover:text-teal-400" />
          </div>
        </button>
      </section>

      {/* Ringkasan Operasional Workforce Otonom (Live) */}
      {data.workforceSummary && (
        <section
          aria-label="Ringkasan operasional workforce otonom"
          className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1C324A] pb-3.5">
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-teal-400" aria-hidden="true" />
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  Status Workforce Otonom &amp; Eksekusi Paralel
                </h2>
                <p className="text-xs text-slate-400">
                  Pantauan real-time agen yang bekerja, antrean tugas, kegagalan, keterlambatan, durasi, serta estimasi biaya AI.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onNavigate({ route: 'office-pusat', officeTab: 'tasks' })}
                className="rounded-lg border border-[#274563] bg-[#122436] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-teal-500/60 hover:text-teal-300"
              >
                Papan Kanban
              </button>
              <button
                type="button"
                onClick={() => onNavigate({ route: 'command-center' })}
                className="rounded-lg border border-teal-500/40 bg-teal-500/15 px-3 py-1.5 text-xs font-semibold text-teal-200 transition-colors hover:bg-teal-500/25"
              >
                Command Center
              </button>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <div className="rounded-lg border border-[#1C324A] bg-[#07111C] p-3">
              <div className="text-[11px] text-slate-400">Slot Paralel</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-teal-300">
                {data.workforceSummary.inFlightCount}/{data.workforceSummary.maxConcurrentTasks}
              </div>
              <div className="mt-0.5 text-[10px] text-slate-500">
                {data.workforceSummary.emergencyStopped
                  ? 'Emergency Stop'
                  : data.workforceSummary.isPaused
                    ? 'Dijeda'
                    : 'Engine Aktif'}
              </div>
            </div>
            <div className="rounded-lg border border-[#1C324A] bg-[#07111C] p-3">
              <div className="text-[11px] text-slate-400">Tugas Aktif</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-sky-300">
                {data.workforceSummary.activeTasksCount}
              </div>
              <div className="mt-0.5 text-[10px] text-slate-500">
                {data.workforceSummary.completedTasksCount} selesai
              </div>
            </div>
            <div className="rounded-lg border border-[#1C324A] bg-[#07111C] p-3">
              <div className="text-[11px] text-slate-400">Menunggu Antrean</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-100">
                {data.workforceSummary.waitingTasksCount}
              </div>
              <div className="mt-0.5 text-[10px] text-slate-500">Siap / Persetujuan</div>
            </div>
            <div className="rounded-lg border border-[#1C324A] bg-[#07111C] p-3">
              <div className="text-[11px] text-slate-400">Gagal / Terblokir</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-rose-300">
                {data.workforceSummary.failedOrBlockedCount}
              </div>
              <div className="mt-0.5 text-[10px] text-slate-500">Perlu pemulihan</div>
            </div>
            <div className="rounded-lg border border-[#1C324A] bg-[#07111C] p-3">
              <div className="text-[11px] text-slate-400">Terlambat</div>
              <div
                className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
                  data.workforceSummary.overdueTasksCount > 0 ? 'text-amber-300' : 'text-slate-300'
                }`}
              >
                {data.workforceSummary.overdueTasksCount}
              </div>
              <div className="mt-0.5 text-[10px] text-slate-500">
                Durasi {(data.workforceSummary.totalDurationMs / 1000).toFixed(1)}s
              </div>
            </div>
            <div className="rounded-lg border border-[#1C324A] bg-[#07111C] p-3">
              <div className="text-[11px] text-slate-400">Biaya AI (Periode)</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-emerald-300">
                ${data.workforceSummary.totalEstimatedCostUsd.toFixed(4)}
              </div>
              <div className="mt-0.5 font-mono text-[10px] tabular-nums text-slate-500">
                {data.workforceSummary.totalAiTokens.toLocaleString('id-ID')} tok · {data.workforceSummary.totalAiCalls}x
              </div>
            </div>
          </div>

          <div className="mt-3.5 border-t border-[#1C324A]/70 pt-3">
            <div className="text-[11px] font-medium text-slate-400">
              Agen yang Sedang Bekerja Saat Ini ({data.workforceSummary.activeAgents.length})
            </div>
            {data.workforceSummary.activeAgents.length === 0 ? (
              <p className="mt-1 text-xs text-slate-400">
                Seluruh agen spesialis sedang siaga menunggu perintah baru atau siklus supervisi berikutnya.
              </p>
            ) : (
              <div className="mt-2 grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-3">
                {data.workforceSummary.activeAgents.map((ag) => (
                  <div
                    key={ag.id}
                    className="flex items-start justify-between gap-2 rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-slate-100">{ag.name}</div>
                      <div className="truncate text-[11px] text-slate-400">{ag.currentActivity}</div>
                    </div>
                    <span className="shrink-0 rounded border border-teal-500/35 bg-teal-500/10 px-1.5 py-0.5 font-mono text-[10px] text-teal-300">
                      {ag.liveState}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Ringkasan Harian Owner (Gemini AI Executive Brief) */}
      <section className="rounded-xl border border-teal-500/30 bg-[#0D1B2A] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1C324A] pb-3.5">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-teal-400" aria-hidden="true" />
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                Ringkasan Harian Owner (AI)
              </h2>
              <p className="text-xs text-slate-400">
                Rangkuman operasional menyeluruh dari proyek aktif, tugas Kanban, isu, dan aktivitas terbaru—tanpa pemeringkatan individu.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            {dailyBrief && (
              <span className="font-mono text-[11px] text-slate-400">
                {dailyBrief.briefDate} · {formatShortTime(dailyBrief.createdAt)}
              </span>
            )}
            <button
              type="button"
              disabled={briefBusy}
              onClick={() => void handleGenerateDailyBrief()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-400 disabled:opacity-50 whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{briefBusy ? 'Menyusun Ringkasan...' : 'Susun Ringkasan Hari Ini'}</span>
            </button>
          </div>
        </div>

        {briefError && (
          <div className="mt-3 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-200">
            {briefError}
          </div>
        )}

        {dailyBrief ? (
          <div className="mt-4 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-teal-300">{dailyBrief.headline}</h3>
              <p className="mt-1 text-xs leading-relaxed text-slate-200">{dailyBrief.summary}</p>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div className="rounded-lg border border-[#1C324A] bg-[#07111C] p-3.5">
                <div className="text-[11px] font-semibold text-emerald-300">Sorotan Kemajuan</div>
                <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-slate-300">
                  {dailyBrief.highlights.map((h, i) => (
                    <li key={`hl-${i}`}>{h}</li>
                  ))}
                </ul>
              </div>
              <div className="rounded-lg border border-[#1C324A] bg-[#07111C] p-3.5">
                <div className="text-[11px] font-semibold text-amber-300">Risiko &amp; Perlu Perhatian</div>
                <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-slate-300">
                  {dailyBrief.risks.map((r, i) => (
                    <li key={`rk-${i}`}>{r}</li>
                  ))}
                </ul>
              </div>
              <div className="rounded-lg border border-[#1C324A] bg-[#07111C] p-3.5">
                <div className="text-[11px] font-semibold text-sky-300">Prioritas Tindak Lanjut</div>
                <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-slate-300">
                  {dailyBrief.nextActions.map((a, i) => (
                    <li key={`na-${i}`}>{a}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        ) : (
          <p className="mt-3 text-xs text-slate-400">
            Belum ada ringkasan harian tersimpan. Klik &ldquo;Susun Ringkasan Hari Ini&rdquo; agar Gemini merangkum kondisi terkini seluruh Office AI dalam hitungan detik.
          </p>
        )}
      </section>

      {/* Main 12-col Grid: Left 7 cols (Perlu Perhatian + Proyek Berjalan), Right 5 cols (Pintasan Neural Network + Server Pusat + Aktivitas) */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <div className="space-y-6 xl:col-span-7">
          {/* Perlu Perhatian */}
          <section className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5">
            <div className="flex items-center justify-between gap-4 border-b border-[#1C324A] pb-3.5">
              <div>
                <h2 className="text-base font-semibold text-slate-100">Perlu Perhatian</h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Persetujuan agen, isu penting, draf pembelajaran, dan usulan AI yang menunggu tindak lanjut.
                </p>
              </div>
              <span className="font-mono text-xs tabular-nums text-slate-400">
                {data.attentionItems.length} item
              </span>
            </div>

            {data.attentionItems.length === 0 ? (
              <p className="py-6 text-sm text-slate-400">
                Tidak ada persetujuan, isu kritis, atau draf tinjauan yang tertunda saat ini.
              </p>
            ) : (
              <ul className="divide-y divide-[#1C324A]/80">
                {data.attentionItems.map((item) => (
                  <li key={item.id} className="py-3.5">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                          <StatusIndicator
                            status={
                              item.kind === 'approval'
                                ? 'Menunggu Persetujuan'
                                : item.kind === 'critical_issue'
                                  ? 'Isu Penting'
                                  : item.kind === 'learning_draft'
                                    ? 'Draf Pembelajaran'
                                    : 'Usulan AI'
                            }
                          />
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">{formatShortTime(item.createdAt)}</span>
                        </div>
                        <p className="mt-1 text-sm font-medium text-slate-100">{item.title}</p>
                        <p className="mt-0.5 text-xs text-slate-400">{item.subtitle}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onNavigate({
                            route: item.targetRoute,
                            officeTab:
                              item.kind === 'approval'
                                ? 'agents'
                                : item.kind === 'critical_issue'
                                  ? 'issues'
                                  : undefined,
                          })
                        }
                        className="shrink-0 self-start rounded-lg border border-[#274563] bg-[#122436] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-teal-500/60 hover:text-teal-300 whitespace-nowrap"
                      >
                        Tinjau Sumber
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Ringkasan Proyek Berjalan & Hambatan */}
          <section className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5">
            <div className="flex items-center justify-between gap-4 border-b border-[#1C324A] pb-3.5">
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  Ringkasan Proyek Berjalan &amp; Hambatan
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Menampilkan proyek berstatus Berjalan, Terhambat, dan Ditinjau pada Office Pusat.
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate({ route: 'office-pusat', officeTab: 'projects' })}
                className="text-xs font-medium text-teal-400 hover:text-teal-300 whitespace-nowrap"
              >
                Kelola Proyek
              </button>
            </div>

            {data.runningProjects.length === 0 ? (
              <p className="py-6 text-sm text-slate-400">Belum ada proyek aktif saat ini.</p>
            ) : (
              <div className="divide-y divide-[#1C324A]/80">
                {data.runningProjects.map((prj) => (
                  <div key={prj.id} className="py-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs text-slate-400">
                        <span className="font-mono text-teal-400">{prj.code}</span>
                        <span aria-hidden="true">·</span>
                        <span>{prj.departmentScope}</span>
                        <span aria-hidden="true">·</span>
                        <span>Penanggung jawab: {prj.ownerName}</span>
                      </div>
                      <StatusIndicator status={prj.status} />
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-2">
                      <h3 className="text-sm font-semibold text-slate-100">{prj.name}</h3>
                      <span className="font-mono text-xs tabular-nums text-slate-400">
                        Target {prj.targetDate} · {prj.openIssueCount} isu terbuka
                      </span>
                    </div>
                    {prj.blockerNote && (
                      <p className="mt-2 rounded-lg border border-rose-500/25 bg-rose-500/5 px-3 py-2 text-xs text-rose-200">
                        <span className="font-semibold">Hambatan: </span>
                        {prj.blockerNote}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <div className="space-y-6 xl:col-span-5">
          {/* Pintasan Neural Network & Live 2D/3D Office */}
          <section className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5">
            <h2 className="text-base font-semibold text-slate-100">
              Pintasan Visualisasi &amp; Ruang Kerja
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Buka peta pengetahuan penuh atau pantau dinamika tim dan agen AI di Live 2D/3D Office Pusat.
            </p>
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => onNavigate({ route: 'neural-network' })}
                className="flex flex-col justify-between rounded-lg border border-teal-500/35 bg-[#122436] p-4 text-left transition-colors hover:border-teal-400"
              >
                <div className="flex items-center justify-between">
                  <Network className="h-5 w-5 text-teal-400" aria-hidden="true" />
                  <ArrowRight className="h-4 w-4 text-teal-400" aria-hidden="true" />
                </div>
                <div className="mt-4">
                  <div className="text-sm font-semibold text-slate-100">Neural Network</div>
                  <div className="mt-0.5 text-xs text-slate-400">
                    Otak 3D, Peta 2D &amp; Mode Alur
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => onNavigate({ route: 'office-pusat', officeTab: 'live' })}
                className="flex flex-col justify-between rounded-lg border border-[#274563] bg-[#122436] p-4 text-left transition-colors hover:border-teal-500/60"
              >
                <div className="flex items-center justify-between">
                  <Building2 className="h-5 w-5 text-sky-400" aria-hidden="true" />
                  <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
                </div>
                <div className="mt-4">
                  <div className="text-sm font-semibold text-slate-100">Live 2D/3D Office</div>
                  <div className="mt-0.5 text-xs text-slate-400">
                    Tim, Jabatan, Skills &amp; Agen AI
                  </div>
                </div>
              </button>
            </div>
          </section>

          {/* Status Server Pusat */}
          <section className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5">
            <div className="flex items-center justify-between gap-3 border-b border-[#1C324A] pb-3.5">
              <div className="flex items-center gap-2">
                <Server className="h-4 w-4 text-teal-400" aria-hidden="true" />
                <h2 className="text-base font-semibold text-slate-100">Status Server Pusat</h2>
              </div>
              <StatusIndicator status={data.serverSummary.overallStatus} />
            </div>

            <ul className="mt-3 space-y-3">
              {data.serverSummary.components.map((comp) => (
                <li
                  key={comp.id}
                  className="flex items-start justify-between gap-3 border-b border-[#1C324A]/60 pb-2.5 last:border-b-0 last:pb-0"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium text-slate-200">{comp.name}</p>
                    <p className="mt-0.5 text-xs text-slate-400">{comp.summaryNote}</p>
                  </div>
                  <div className="shrink-0 text-right">
                    <StatusIndicator status={comp.status} />
                    <div className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-500">
                      {comp.availabilityPct}
                    </div>
                  </div>
                </li>
              ))}
            </ul>

            <div className="mt-4 flex items-center justify-between border-t border-[#1C324A] pt-3 text-xs">
              <span className="font-mono tabular-nums text-slate-500">
                Cek terakhir: {formatShortTime(data.serverSummary.lastCheckedAt)}
              </span>
              <button
                type="button"
                onClick={() => onNavigate({ route: 'server-pusat' })}
                className="font-medium text-teal-400 hover:text-teal-300"
              >
                Detail Layanan
              </button>
            </div>
          </section>

          {/* Aktivitas Perusahaan */}
          <section className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5">
            <div className="flex items-center justify-between gap-3 border-b border-[#1C324A] pb-3.5">
              <div>
                <h2 className="text-base font-semibold text-slate-100">Aktivitas Perusahaan</h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Peristiwa kerja Office AI terbaru dengan tautan sumber.
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate({ route: 'aktivitas' })}
                className="text-xs font-medium text-teal-400 hover:text-teal-300 whitespace-nowrap"
              >
                Kronologi Penuh
              </button>
            </div>

            {data.recentActivities.length === 0 ? (
              <p className="py-5 text-sm text-slate-400">
                Belum ada peristiwa kerja tercatat pada periode terpilih.
              </p>
            ) : (
              <ul className="divide-y divide-[#1C324A]/70">
                {data.recentActivities.slice(0, 6).map((act) => (
                  <li key={act.id} className="py-3">
                    <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-slate-400">
                      <span>
                        {act.actorName} ·{' '}
                        <span className="font-mono text-teal-400">{act.sourceLabel}</span>
                      </span>
                      <span className="font-mono tabular-nums">{formatShortTime(act.createdAt)}</span>
                    </div>
                    <p className="mt-1 text-xs font-medium text-slate-100">{act.title}</p>
                    <p className="mt-0.5 text-xs text-slate-400">{act.summary}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
