import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bot,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  DollarSign,
  FileText,
  GitFork,
  MessageSquare,
  OctagonAlert,
  Pause,
  Play,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Users,
  XCircle,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { realtimeClient } from '../lib/realtime-client.ts';
import type {
  AutonomousCommandItem,
  AutonomousOverviewPayload,
  AutonomousTaskItem,
  SemanticSearchResultItem,
  SessionProfile,
} from '../shared/types.ts';
import { ErrorState, LoadingState, formatShortTime } from './PageState.tsx';

type CommandCenterTab =
  | 'projects'
  | 'agents'
  | 'approvals'
  | 'communication'
  | 'memory';

interface CommandCenterViewProps {
  session: SessionProfile;
  onOpenChatChannel: (channelId: number | null) => void;
}

const COMMAND_TEMPLATES = [
  {
    label: 'Peluncuran Produk Q3',
    text: 'Susun rencana lengkap peluncuran layanan digital Office AI Q3 mencakup riset kebutuhan pasar, strategi kampanye pemasaran, spesifikasi desain UX, dan blueprint teknis implementasi.',
  },
  {
    label: 'Audit & Optimasi Operasional',
    text: 'Lakukan analisis hambatan operasional lintas divisi, susun SOP perbaikan proses kerja, estimasi efisiensi biaya, dan rekomendasi arsitektur otomatisasi internal.',
  },
  {
    label: 'Uji Gerbang Persetujuan Finansial',
    text: 'Rancang kampanye promosi regional lengkap dengan publikasi eksternal dan pengajuan pencairan anggaran iklan agar melalui mekanisme persetujuan Owner.',
  },
];

const TASK_STATUS_STYLE: Record<string, string> = {
  PENDING: 'border-slate-600/60 bg-slate-800/70 text-slate-300',
  ASSIGNED: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
  ACCEPTED: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300',
  IN_PROGRESS: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  REVIEW: 'border-violet-500/40 bg-violet-500/15 text-violet-300',
  COMPLETED: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  NEEDS_APPROVAL: 'border-orange-500/50 bg-orange-500/20 text-orange-300',
  BLOCKED: 'border-rose-500/50 bg-rose-500/20 text-rose-300',
  FAILED: 'border-rose-600/60 bg-rose-600/20 text-rose-200',
  CANCELLED: 'border-slate-700 bg-slate-900/70 text-slate-500',
};

const COMMAND_STATUS_STYLE: Record<string, string> = {
  PLANNING: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
  RUNNING: 'border-teal-500/40 bg-teal-500/15 text-teal-300',
  PAUSED: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  NEEDS_APPROVAL: 'border-orange-500/50 bg-orange-500/20 text-orange-300',
  COMPLETED: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  FAILED: 'border-rose-500/50 bg-rose-500/20 text-rose-300',
  CANCELLED: 'border-slate-700 bg-slate-900/70 text-slate-500',
};

const PHASE_BADGE: Record<string, string> = {
  MONITOR: 'text-sky-300 bg-sky-500/10 border-sky-500/30',
  ANALYZE: 'text-amber-300 bg-amber-500/10 border-amber-500/30',
  DECIDE: 'text-violet-300 bg-violet-500/10 border-violet-500/30',
  DELEGATE: 'text-cyan-300 bg-cyan-500/10 border-cyan-500/30',
  VERIFY: 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30',
  REPORT: 'text-teal-300 bg-teal-500/10 border-teal-500/30',
};

const AUTONOMY_LEVEL_STYLE: Record<number, string> = {
  1: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300',
  2: 'border-sky-500/35 bg-sky-500/10 text-sky-300',
  3: 'border-orange-500/50 bg-orange-500/20 text-orange-300',
};

const LIVE_STATE_STYLE: Record<string, string> = {
  Idle: 'border-slate-600/50 bg-slate-800/70 text-slate-300',
  Planning: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
  Working: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  Researching: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300',
  Communicating: 'border-teal-500/40 bg-teal-500/15 text-teal-300',
  Reviewing: 'border-violet-500/40 bg-violet-500/15 text-violet-300',
  Blocked: 'border-rose-500/50 bg-rose-500/20 text-rose-300',
  'Waiting Approval': 'border-orange-500/50 bg-orange-500/20 text-orange-300',
  Completed: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
};

export const CommandCenterView: React.FC<CommandCenterViewProps> = ({
  session,
  onOpenChatChannel,
}) => {
  const [data, setData] = useState<AutonomousOverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<CommandCenterTab>('projects');

  // Owner Command form
  const [commandText, setCommandText] = useState('');
  const [priority, setPriority] = useState<'Rendah' | 'Sedang' | 'Tinggi' | 'Kritis'>('Tinggi');
  const [submittingCommand, setSubmittingCommand] = useState(false);
  const [feedbackBanner, setFeedbackBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(
    null,
  );

  // Expanded command/task details
  const [expandedTaskIds, setExpandedTaskIds] = useState<Record<number, boolean>>({});
  const [expandedReportIds, setExpandedReportIds] = useState<Record<number, boolean>>({});
  const [reassignAgentMap, setReassignAgentMap] = useState<Record<number, number>>({});
  const [approvalNotes, setApprovalNotes] = useState<Record<number, string>>({});
  const [revisionNotes, setRevisionNotes] = useState<Record<number, string>>({});
  const [busyActionId, setBusyActionId] = useState<string | null>(null);

  // Semantic Neural Search
  const [semanticQuery, setSemanticQuery] = useState('');
  const [semanticResults, setSemanticResults] = useState<SemanticSearchResultItem[]>([]);
  const [searchingMemory, setSearchingMemory] = useState(false);

  const isOwner = session.effectiveMember.isOwner;

  const fetchOverview = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await authFetch('/api/autonomous/overview');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memuat Owner Command Center.');
      setData(json as AutonomousOverviewPayload);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat Owner Command Center.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchOverview(false);
  }, [fetchOverview]);

  // Real-time WebSocket updates + gentle polling fallback while commands are RUNNING
  useEffect(() => {
    const unsub = realtimeClient.subscribe((event) => {
      if (
        event.type.startsWith('autonomous:') ||
        event.type === 'agent:updated' ||
        event.type === 'message:created' ||
        event.type === 'knowledge:updated'
      ) {
        void fetchOverview(true);
      }
    });
    return unsub;
  }, [fetchOverview]);

  const hasRunningCommands = useMemo(
    () => Boolean(data?.commands.some((c) => c.status === 'RUNNING' || c.status === 'PLANNING')),
    [data],
  );

  useEffect(() => {
    if (!hasRunningCommands) return;
    const timer = window.setInterval(() => {
      void fetchOverview(true);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [hasRunningCommands, fetchOverview]);

  const handleSubmitCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = commandText.trim();
    if (trimmed.length < 6 || submittingCommand) return;
    setSubmittingCommand(true);
    setFeedbackBanner(null);
    try {
      const res = await authFetch('/api/autonomous/commands', {
        method: 'POST',
        body: JSON.stringify({
          commandText: trimmed,
          priority,
          idempotencyKey: `ui-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal menjalankan perintah.');
      setCommandText('');
      setFeedbackBanner({
        kind: 'ok',
        text: `Perintah ${json.command?.code ?? ''} diterima Chief Coordinator AI. Tugas multi-agen sedang dieksekusi otomatis.`,
      });
      await fetchOverview(true);
    } catch (err) {
      setFeedbackBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengirim perintah otonom.',
      });
    } finally {
      setSubmittingCommand(false);
    }
  };

  const handleOrgControl = async (mode: 'pause' | 'resume' | 'emergency-stop') => {
    setBusyActionId(`org-${mode}`);
    try {
      const res = await authFetch(`/api/autonomous/control/${mode}`, {
        method: 'POST',
        body: JSON.stringify({
          reason:
            mode === 'emergency-stop'
              ? 'Emergency Stop diaktifkan langsung oleh Owner dari Command Center.'
              : undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memperbarui kontrol.');
      setFeedbackBanner({
        kind: 'ok',
        text:
          mode === 'emergency-stop'
            ? 'Emergency Stop aktif. Seluruh eksekusi otonom dihentikan.'
            : mode === 'pause'
              ? 'Eksekusi otonom dijeda sementara.'
              : 'Sistem otonom kembali aktif dan melanjutkan antrean tugas.',
      });
      await fetchOverview(true);
    } catch (err) {
      setFeedbackBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Gagal memproses kontrol.',
      });
    } finally {
      setBusyActionId(null);
    }
  };

  const handleCommandControl = async (
    commandId: number,
    action: 'pause' | 'resume' | 'cancel' | 'priority',
    nextPriority?: 'Rendah' | 'Sedang' | 'Tinggi' | 'Kritis',
  ) => {
    setBusyActionId(`cmd-${commandId}-${action}`);
    try {
      const res = await authFetch(`/api/autonomous/commands/${commandId}/control`, {
        method: 'PATCH',
        body: JSON.stringify({ action, priority: nextPriority }),
      });
      if (!res.ok) {
        const j = await res.json();
        throw new Error(j.error || 'Gagal memperbarui perintah.');
      }
      await fetchOverview(true);
    } catch (err) {
      setFeedbackBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengontrol perintah.',
      });
    } finally {
      setBusyActionId(null);
    }
  };

  const handleTaskAction = async (
    taskId: number,
    action: 'retry' | 'reassign' | 'cancel' | 'revise',
    agentId?: number,
    note?: string,
  ) => {
    setBusyActionId(`task-${taskId}-${action}`);
    try {
      const res = await authFetch(`/api/autonomous/tasks/${taskId}/action`, {
        method: 'POST',
        body: JSON.stringify({ action, agentId, note }),
      });
      if (!res.ok) {
        const j = await res.json();
        throw new Error(j.error || 'Gagal memproses aksi tugas.');
      }
      if (action === 'revise') {
        setRevisionNotes((prev) => ({ ...prev, [taskId]: '' }));
      }
      setFeedbackBanner({
        kind: 'ok',
        text:
          action === 'revise'
            ? 'Permintaan revisi Owner dikirim. Agen spesialis otomatis mengerjakan ulang tugas terkait.'
            : 'Status tugas diperbarui dan dikembalikan ke Supervision Engine.',
      });
      await fetchOverview(true);
    } catch (err) {
      setFeedbackBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Gagal memperbarui tugas.',
      });
    } finally {
      setBusyActionId(null);
    }
  };

  const handleApprovalDecision = async (approvalId: number, decision: 'Disetujui' | 'Ditolak') => {
    setBusyActionId(`apr-${approvalId}`);
    try {
      const res = await authFetch(`/api/autonomous/approvals/${approvalId}/decide`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          decisionNote: approvalNotes[approvalId] ?? '',
        }),
      });
      if (!res.ok) {
        const j = await res.json();
        throw new Error(j.error || 'Gagal menyimpan keputusan persetujuan.');
      }
      setFeedbackBanner({
        kind: 'ok',
        text:
          decision === 'Disetujui'
            ? 'Persetujuan diberikan. Tugas otonom terkait otomatis dilanjutkan.'
            : 'Permintaan persetujuan ditolak dan tugas dihentikan.',
      });
      await fetchOverview(true);
    } catch (err) {
      setFeedbackBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Gagal memproses persetujuan.',
      });
    } finally {
      setBusyActionId(null);
    }
  };

  const handleTriggerSupervise = async () => {
    setBusyActionId('supervise-now');
    try {
      await authFetch('/api/autonomous/supervise-now', { method: 'POST' });
      await fetchOverview(true);
    } finally {
      setBusyActionId(null);
    }
  };

  const handleUpdateWorkforceConfig = async (payload: {
    maxConcurrentTasks?: number;
    agentCapacity?: { agentId: number; maxConcurrentTasks?: number; isOnline?: boolean };
  }) => {
    setBusyActionId('workforce-config');
    try {
      const res = await authFetch('/api/autonomous/control/config', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memperbarui konfigurasi Workforce Engine.');
      setFeedbackBanner({
        kind: 'ok',
        text:
          payload.maxConcurrentTasks !== undefined
            ? `Batas eksekusi paralel organisasi diperbarui menjadi ${payload.maxConcurrentTasks} tugas serentak.`
            : 'Kapasitas / status online agen diperbarui.',
      });
      await fetchOverview(true);
    } catch (err) {
      setFeedbackBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Gagal memperbarui konfigurasi.',
      });
    } finally {
      setBusyActionId(null);
    }
  };

  const handleSemanticSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!semanticQuery.trim()) return;
    setSearchingMemory(true);
    try {
      const res = await authFetch('/api/autonomous/knowledge/semantic-search', {
        method: 'POST',
        body: JSON.stringify({ query: semanticQuery.trim() }),
      });
      const json = await res.json();
      if (res.ok) {
        setSemanticResults((json.results ?? []) as SemanticSearchResultItem[]);
      }
    } finally {
      setSearchingMemory(false);
    }
  };

  if (loading && !data) {
    return <LoadingState label="Memuat Owner Command Center & Autonomous Workforce..." />;
  }

  if (error && !data) {
    return <ErrorState title="Gagal memuat Command Center" message={error} onRetry={() => void fetchOverview(false)} />;
  }

  if (!data) return null;

  const {
    controlState,
    workforceSummary,
    commands,
    handoffs,
    agentRuns = [],
    agents,
    employees,
    pendingApprovals,
    blockedTasks,
    supervisionLogs,
    recentMessages,
    neuralActivity,
    aiUsage,
  } = data;
  const activeCommandsCount = commands.filter((c) => ['RUNNING', 'PLANNING', 'NEEDS_APPROVAL'].includes(c.status)).length;
  const onlineAgentsCount = agents.filter((a) => a.isOnline && a.status === 'Aktif').length;

  return (
    <div className="space-y-6">
      {/* Header & Safety Control Strip */}
      <div className="flex flex-col gap-4 rounded-2xl border border-[#1C324A] bg-[#0B1726] p-5 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-teal-500/40 bg-teal-500/15 text-teal-300">
              <Cpu className="h-5 w-5" />
            </div>
            <div>
              <h1 className="font-display text-xl font-bold tracking-tight text-slate-50">
                Owner Command Center
              </h1>
              <p className="text-xs text-slate-400">
                Orkestrasi Autonomous Multi-Agent Workforce · Supervision Engine Persisten
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
              controlState.emergencyStopped
                ? 'border-rose-500/50 bg-rose-500/20 text-rose-200'
                : controlState.isPaused
                  ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
                  : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                controlState.emergencyStopped
                  ? 'bg-rose-400'
                  : controlState.isPaused
                    ? 'bg-amber-400'
                    : 'bg-emerald-400 animate-pulse'
              }`}
            />
            {controlState.emergencyStopped
              ? 'EMERGENCY STOP AKTIF'
              : controlState.isPaused
                ? 'SISTEM DIJEDA'
                : 'SUPERVISION ENGINE AKTIF'}
          </span>

          {isOwner && (
            <>
              <div className="inline-flex items-center gap-1.5 rounded-lg border border-[#243E59] bg-[#0F2134] px-2.5 py-1 text-xs text-slate-200">
                <span className="text-[11px] text-slate-400">Paralel:</span>
                <select
                  aria-label="Batas concurrency eksekusi paralel"
                  value={controlState.maxConcurrentTasks}
                  disabled={busyActionId === 'workforce-config'}
                  onChange={(e) =>
                    void handleUpdateWorkforceConfig({
                      maxConcurrentTasks: Number(e.target.value),
                    })
                  }
                  className="bg-transparent font-mono text-xs font-semibold text-teal-300 focus:outline-none"
                >
                  {[1, 2, 3, 4, 5, 6].map((n) => (
                    <option key={n} value={n} className="bg-[#081320] text-slate-100">
                      {n}x
                    </option>
                  ))}
                </select>
                <span className="font-mono text-[10px] text-slate-400">
                  ({controlState.inFlightCount ?? 0} aktif)
                </span>
              </div>

              <button
                type="button"
                onClick={() => void handleTriggerSupervise()}
                disabled={busyActionId === 'supervise-now' || controlState.emergencyStopped}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#243E59] bg-[#0F2134] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-teal-500/50 hover:text-teal-300 disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${busyActionId === 'supervise-now' ? 'animate-spin' : ''}`}
                />
                <span>Siklus Supervisi</span>
              </button>

              {controlState.isPaused || controlState.emergencyStopped ? (
                <button
                  type="button"
                  onClick={() => void handleOrgControl('resume')}
                  disabled={busyActionId !== null}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/50 bg-emerald-500/20 px-3 py-1.5 text-xs font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/30"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>Lanjutkan Sistem</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleOrgControl('pause')}
                  disabled={busyActionId !== null}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 transition-colors hover:bg-amber-500/25"
                >
                  <Pause className="h-3.5 w-3.5" />
                  <span>Jeda Semua</span>
                </button>
              )}

              {!controlState.emergencyStopped && (
                <button
                  type="button"
                  onClick={() => void handleOrgControl('emergency-stop')}
                  disabled={busyActionId !== null}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/60 bg-rose-600/25 px-3 py-1.5 text-xs font-semibold text-rose-200 transition-colors hover:bg-rose-600/40"
                >
                  <OctagonAlert className="h-3.5 w-3.5" />
                  <span>Emergency Stop</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {feedbackBanner && (
        <div
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
            feedbackBanner.kind === 'ok'
              ? 'border-teal-500/40 bg-teal-500/10 text-teal-200'
              : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
          }`}
        >
          <span>{feedbackBanner.text}</span>
          <button
            type="button"
            onClick={() => setFeedbackBanner(null)}
            className="text-slate-400 hover:text-slate-100"
          >
            Tutup
          </button>
        </div>
      )}

      {/* Owner Natural-Language Command Console */}
      <form
        onSubmit={(e) => void handleSubmitCommand(e)}
        className="rounded-2xl border border-[#243E59] bg-gradient-to-br from-[#0D1C2E] to-[#0A1523] p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Instruksi Natural Language Owner ke AI Chief Coordinator
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Chief Coordinator akan memecah instruksi menjadi proyek, channel grup, tugas multi-agen, dan mengawal verifikasi hingga laporan selesai.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="cmd-priority" className="text-xs text-slate-400">
              Prioritas:
            </label>
            <select
              id="cmd-priority"
              value={priority}
              onChange={(e) => setPriority(e.target.value as typeof priority)}
              className="rounded-lg border border-[#243E59] bg-[#081320] px-2.5 py-1.5 text-xs font-medium text-slate-100 focus:border-teal-500 focus:outline-none"
            >
              <option value="Rendah">Rendah</option>
              <option value="Sedang">Sedang</option>
              <option value="Tinggi">Tinggi</option>
              <option value="Kritis">Kritis</option>
            </select>
          </div>
        </div>

        <div className="mt-3 flex flex-col gap-3 sm:flex-row">
          <textarea
            rows={3}
            value={commandText}
            onChange={(e) => setCommandText(e.target.value)}
            disabled={!isOwner || submittingCommand || controlState.emergencyStopped}
            placeholder={
              isOwner
                ? 'Contoh: "Susun strategi ekspansi produk Q3 lengkap dengan riset pasar, materi kampanye marketing, desain pengalaman pengguna, dan estimasi anggaran..."'
                : 'Hanya Owner yang dapat mengirim perintah eksekutif otonom.'
            }
            className="flex-1 resize-none rounded-xl border border-[#243E59] bg-[#07111C] px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-teal-400 focus:outline-none disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={!isOwner || submittingCommand || commandText.trim().length < 6 || controlState.emergencyStopped}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-teal-500 px-5 py-3 text-sm font-semibold text-slate-950 transition-colors hover:bg-teal-400 disabled:cursor-not-allowed disabled:opacity-50 sm:w-52"
          >
            {submittingCommand ? (
              <>
                <RefreshCw className="h-4 w-4 animate-spin" />
                <span>Merencanakan...</span>
              </>
            ) : (
              <>
                <Send className="h-4 w-4" />
                <span>Jalankan Perintah</span>
              </>
            )}
          </button>
        </div>

        {isOwner && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-medium text-slate-500">Contoh perintah cepat:</span>
            {COMMAND_TEMPLATES.map((tpl) => (
              <button
                key={tpl.label}
                type="button"
                onClick={() => setCommandText(tpl.text)}
                className="rounded-lg border border-[#1C324A] bg-[#0B1726] px-2.5 py-1 text-[11px] text-slate-300 transition-colors hover:border-teal-500/40 hover:text-teal-300"
              >
                {tpl.label}
              </button>
            ))}
          </div>
        )}
      </form>

      {/* Executive KPI Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <div className="rounded-xl border border-[#1C324A] bg-[#0B1726] p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Proyek Otonom Aktif</span>
            <Activity className="h-4 w-4 text-teal-400" />
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-slate-50 tabular-nums">
            {activeCommandsCount}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">dari {commands.length} total perintah</div>
        </div>

        <div className="rounded-xl border border-[#1C324A] bg-[#0B1726] p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Agen AI Online</span>
            <Bot className="h-4 w-4 text-sky-400" />
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-slate-50 tabular-nums">
            {onlineAgentsCount}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">{handoffs.length} delegasi tercatat</div>
        </div>

        <button
          type="button"
          onClick={() => setActiveTab('approvals')}
          className="rounded-xl border border-[#1C324A] bg-[#0B1726] p-4 text-left transition-colors hover:border-orange-500/40"
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Persetujuan Menunggu</span>
            <ShieldAlert className="h-4 w-4 text-orange-400" />
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-orange-300 tabular-nums">
            {pendingApprovals.length}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">Gerbang tindakan sensitif</div>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('approvals')}
          className="rounded-xl border border-[#1C324A] bg-[#0B1726] p-4 text-left transition-colors hover:border-rose-500/40"
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Tugas Terblokir</span>
            <AlertTriangle className="h-4 w-4 text-rose-400" />
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-rose-300 tabular-nums">
            {blockedTasks.length}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">Perlu arahan Owner</div>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('memory')}
          className="col-span-2 rounded-xl border border-[#1C324A] bg-[#0B1726] p-4 text-left transition-colors hover:border-teal-500/40 sm:col-span-1"
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Biaya & Token AI</span>
            <DollarSign className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-emerald-300 tabular-nums">
            ${aiUsage.totalEstimatedCostUsd.toFixed(4)}
          </div>
          <div className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
            {aiUsage.totalTokens.toLocaleString('id-ID')} token · {aiUsage.totalCalls} panggilan
          </div>
        </button>
      </div>

      {/* Workforce Execution Engine Live Summary Bar */}
      {workforceSummary && (
        <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-[#1C324A] bg-[#081320] px-4 py-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
          <div>
            <div className="text-[11px] text-slate-400">Sedang Dieksekusi</div>
            <div className="mt-0.5 font-mono text-sm font-bold text-teal-300 tabular-nums">
              {controlState.inFlightCount ?? 0}/{controlState.maxConcurrentTasks} slot
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Tugas Aktif / Tinjau</div>
            <div className="mt-0.5 font-mono text-sm font-bold text-sky-300 tabular-nums">
              {workforceSummary.activeTasksCount}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Antrean Menunggu</div>
            <div className="mt-0.5 font-mono text-sm font-bold text-slate-100 tabular-nums">
              {workforceSummary.waitingTasksCount}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Gagal / DLQ</div>
            <div className="mt-0.5 font-mono text-sm font-bold text-rose-300 tabular-nums">
              {workforceSummary.failedTasksCount + workforceSummary.blockedTasksCount}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Terlambat (Overdue)</div>
            <div
              className={`mt-0.5 font-mono text-sm font-bold tabular-nums ${
                workforceSummary.overdueTasksCount > 0 ? 'text-amber-300' : 'text-slate-300'
              }`}
            >
              {workforceSummary.overdueTasksCount}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Total Durasi Kerja</div>
            <div className="mt-0.5 font-mono text-sm font-bold text-emerald-300 tabular-nums">
              {(workforceSummary.totalDurationMs / 1000).toFixed(1)} dtk
            </div>
          </div>
        </div>
      )}

      {/* Workspace Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-[#1C324A] pb-3">
        {(
          [
            { id: 'projects', label: `Proyek & Tugas (${commands.length})`, Icon: Cpu },
            { id: 'agents', label: `Agen & Delegasi (${agents.length})`, Icon: Bot },
            {
              id: 'approvals',
              label: `Persetujuan & Blokir (${pendingApprovals.length + blockedTasks.length})`,
              Icon: ShieldCheck,
            },
            { id: 'communication', label: 'Chat, Tim & Supervisi', Icon: MessageSquare },
            { id: 'memory', label: 'Memori Neural & Biaya AI', Icon: Brain },
          ] as const
        ).map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveTab(id)}
            className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors ${
              activeTab === id
                ? 'border-teal-500/50 bg-teal-500/15 text-teal-200'
                : 'border-[#1C324A] bg-[#0B1726] text-slate-300 hover:border-[#2B4866] hover:text-slate-100'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* TAB 1: AUTONOMOUS PROJECTS & TASK LIFECYCLE */}
      {activeTab === 'projects' && (
        <div className="space-y-4">
          {commands.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#243E59] bg-[#0B1726]/60 px-6 py-12 text-center">
              <Cpu className="mx-auto h-10 w-10 text-teal-400/70" />
              <h3 className="mt-3 text-sm font-semibold text-slate-100">
                Belum ada Perintah Otonom yang Berjalan
              </h3>
              <p className="mx-auto mt-1 max-w-lg text-xs text-slate-400">
                Ketik instruksi natural-language di kolom atas atau pilih salah satu contoh perintah cepat. AI Chief Coordinator akan membentuk proyek, membagi tugas lintas agen spesialis, dan melaporkan hasil terverifikasi secara real-time.
              </p>
            </div>
          ) : (
            commands.map((cmd: AutonomousCommandItem) => (
              <div
                key={cmd.id}
                className="rounded-2xl border border-[#1C324A] bg-[#0B1726] p-5"
              >
                <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-teal-400">{cmd.code}</span>
                      <span
                        className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                          COMMAND_STATUS_STYLE[cmd.status] ?? 'border-slate-700 text-slate-300'
                        }`}
                      >
                        {cmd.status}
                      </span>
                      <span className="rounded-md border border-[#243E59] bg-[#0F2033] px-2 py-0.5 text-[11px] text-slate-300">
                        Prioritas: {cmd.priority}
                      </span>
                      {cmd.projectCode && (
                        <span className="font-mono text-[11px] text-slate-400">
                          Proyek {cmd.projectCode}
                        </span>
                      )}
                      <span className="text-[11px] text-slate-500">
                        · {formatShortTime(cmd.createdAt)}
                      </span>
                    </div>

                    <h3 className="mt-2 text-base font-bold text-slate-50">
                      {cmd.projectName || cmd.objective}
                    </h3>
                    <p className="mt-1 text-xs text-slate-300">{cmd.commandText}</p>
                    {cmd.planSummary && (
                      <p className="mt-1.5 text-xs text-slate-400">
                        <strong className="text-slate-300">Rencana Coordinator:</strong> {cmd.planSummary}
                      </p>
                    )}
                  </div>

                  {/* Owner Command Controls */}
                  <div className="flex flex-wrap items-center gap-2">
                    {cmd.channelId && (
                      <button
                        type="button"
                        onClick={() => onOpenChatChannel(cmd.channelId)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#243E59] bg-[#0F2134] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-teal-500/50 hover:text-teal-300"
                      >
                        <MessageSquare className="h-3.5 w-3.5" />
                        <span>Chat Proyek</span>
                      </button>
                    )}

                    {isOwner && cmd.status !== 'COMPLETED' && cmd.status !== 'CANCELLED' && (
                      <>
                        <select
                          aria-label="Ubah prioritas perintah"
                          value={cmd.priority}
                          onChange={(e) =>
                            void handleCommandControl(
                              cmd.id,
                              'priority',
                              e.target.value as AutonomousCommandItem['priority'],
                            )
                          }
                          className="rounded-lg border border-[#243E59] bg-[#081320] px-2 py-1.5 text-xs text-slate-200"
                        >
                          <option value="Rendah">Rendah</option>
                          <option value="Sedang">Sedang</option>
                          <option value="Tinggi">Tinggi</option>
                          <option value="Kritis">Kritis</option>
                        </select>

                        {cmd.status === 'PAUSED' ? (
                          <button
                            type="button"
                            onClick={() => void handleCommandControl(cmd.id, 'resume')}
                            className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/25"
                          >
                            <Play className="h-3.5 w-3.5" />
                            <span>Lanjut</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleCommandControl(cmd.id, 'pause')}
                            className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/25"
                          >
                            <Pause className="h-3.5 w-3.5" />
                            <span>Jeda</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => void handleCommandControl(cmd.id, 'cancel')}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          <span>Batalkan</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Progress Bar & Guardrails */}
                <div className="mt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                    <span>
                      Progres Terverifikasi: <strong className="text-slate-100">{cmd.completedTasks}/{cmd.totalTasks}</strong> tugas selesai
                    </span>
                    <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] tabular-nums">
                      <span className="text-slate-400">
                        Langkah: <strong className="text-slate-200">{cmd.currentSteps}/{cmd.maxSteps}</strong>
                      </span>
                      <span className="text-slate-400">
                        Anggaran AI: <strong className="text-emerald-300">${Number(cmd.spentCostUsd ?? 0).toFixed(4)}</strong>/${Number(cmd.maxBudgetUsd ?? 2).toFixed(2)}
                      </span>
                      <span className="font-semibold text-teal-300">
                        {cmd.progressPct}%
                      </span>
                    </div>
                  </div>
                  <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-[#13263A]">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-teal-500 to-emerald-400 transition-all duration-500"
                      style={{ width: `${cmd.progressPct}%` }}
                    />
                  </div>
                </div>

                {/* Structured Tasks Pipeline */}
                <div className="mt-4 space-y-2.5">
                  {cmd.tasks.map((task: AutonomousTaskItem) => {
                    const expanded = Boolean(expandedTaskIds[task.id]);
                    return (
                      <div
                        key={task.id}
                        className="rounded-xl border border-[#1A2E44] bg-[#081320] p-3.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedTaskIds((prev) => ({ ...prev, [task.id]: !prev[task.id] }))
                            }
                            className="flex min-w-0 flex-1 items-center gap-2 text-left"
                          >
                            {expanded ? (
                              <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                            ) : (
                              <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                            )}
                            <span className="font-mono text-xs font-semibold text-teal-400">
                              {task.code}
                            </span>
                            <span className="truncate text-xs font-semibold text-slate-100">
                              {task.title}
                            </span>
                          </button>

                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[11px] text-slate-400">
                              {task.assignedAgentName} ({task.assignedAgentDepartment})
                            </span>
                            <span
                              className={`rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                                AUTONOMY_LEVEL_STYLE[task.autonomyLevel ?? 1] ?? AUTONOMY_LEVEL_STYLE[1]
                              }`}
                            >
                              L{task.autonomyLevel ?? 1}
                            </span>
                            {task.checkpointStage && (
                              <span className="rounded-md border border-[#243E59] bg-[#0D1B2A] px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                                {task.checkpointStage}
                              </span>
                            )}
                            {task.executionAttempt > 0 && (
                              <span className="rounded-md border border-[#1E354D] bg-[#0B1726] px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                                #{task.executionAttempt}
                                {task.totalDurationMs > 0
                                  ? ` · ${(task.totalDurationMs / 1000).toFixed(1)}s`
                                  : ''}
                              </span>
                            )}
                            {task.isOverdue && (
                              <span className="rounded-md border border-amber-500/50 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
                                OVERDUE
                              </span>
                            )}
                            {task.nextRetryAt && new Date(task.nextRetryAt).getTime() > Date.now() && (
                              <span className="rounded-md border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                                Backoff {formatShortTime(task.nextRetryAt)}
                              </span>
                            )}
                            <span
                              className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                                TASK_STATUS_STYLE[task.status] ?? 'border-slate-700 text-slate-300'
                              }`}
                            >
                              {task.status}
                            </span>
                            {task.verifiedByCoordinator && (
                              <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                                <CheckCircle2 className="h-3 w-3" />
                                Terverifikasi
                              </span>
                            )}
                          </div>
                        </div>

                        {expanded && (
                          <div className="mt-3 space-y-3 border-t border-[#182B40] pt-3 text-xs">
                            <div className="grid gap-3 md:grid-cols-2">
                              <div className="rounded-lg bg-[#0D1B2A] p-3">
                                <div className="font-semibold text-slate-200">
                                  Instruksi & Acceptance Criteria
                                </div>
                                <p className="mt-1 text-slate-400">{task.instructions}</p>
                                <p className="mt-2 text-teal-300/90">
                                  <strong>Kriteria Lulus:</strong> {task.acceptanceCriteria}
                                </p>
                              </div>

                              <div className="rounded-lg bg-[#0D1B2A] p-3">
                                <div className="font-semibold text-slate-200">
                                  Verifikasi Chief Coordinator
                                </div>
                                <p className="mt-1 text-slate-300">
                                  {task.verificationNotes || 'Menunggu eksekusi / verifikasi.'}
                                </p>
                                {task.lastError && (
                                  <p className="mt-1.5 text-rose-300">
                                    <strong>Error Terakhir:</strong> {task.lastError}
                                  </p>
                                )}
                                {task.deadLetterReason && (
                                  <p className="mt-1.5 rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-rose-200">
                                    <strong>Dead-Letter Queue:</strong> {task.deadLetterReason}
                                  </p>
                                )}
                              </div>
                            </div>

                            {task.outputText && (
                              <div className="rounded-lg border border-[#1E354D] bg-[#0B1726] p-3">
                                <div className="flex items-center justify-between">
                                  <span className="font-semibold text-slate-100">
                                    Deliverable Aktual Agen
                                  </span>
                                  {task.outputArtifacts.length > 0 && (
                                    <span className="inline-flex items-center gap-1 text-[11px] text-teal-300">
                                      <FileText className="h-3.5 w-3.5" />
                                      {task.outputArtifacts.map((a) => a.title).join(', ')}
                                    </span>
                                  )}
                                </div>
                                <pre className="mt-2 max-h-60 overflow-y-auto whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-300">
                                  {task.outputText}
                                </pre>
                              </div>
                            )}

                            {/* Owner Revision Request Control */}
                            {isOwner && (task.status === 'COMPLETED' || task.status === 'REVIEW') && (
                              <div className="flex flex-col gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 sm:flex-row sm:items-center">
                                <input
                                  type="text"
                                  value={revisionNotes[task.id] ?? ''}
                                  onChange={(e) =>
                                    setRevisionNotes((prev) => ({
                                      ...prev,
                                      [task.id]: e.target.value,
                                    }))
                                  }
                                  placeholder="Tulis catatan revisi Owner (mis: pertajam analisis biaya & risiko)..."
                                  className="min-w-0 flex-1 rounded-lg border border-[#243E59] bg-[#081320] px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                                />
                                <button
                                  type="button"
                                  disabled={
                                    busyActionId === `task-${task.id}-revise` ||
                                    !(revisionNotes[task.id] ?? '').trim()
                                  }
                                  onClick={() =>
                                    void handleTaskAction(
                                      task.id,
                                      'revise',
                                      undefined,
                                      (revisionNotes[task.id] ?? '').trim(),
                                    )
                                  }
                                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-amber-500/50 bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-amber-200 transition-colors hover:bg-amber-500/30 disabled:opacity-50"
                                >
                                  <RefreshCw className="h-3.5 w-3.5" />
                                  <span>Minta Revisi Owner</span>
                                </button>
                              </div>
                            )}

                            {/* Lifecycle Transition Audit */}
                            {task.transitions.length > 0 && (
                              <div>
                                <div className="mb-1.5 font-semibold text-slate-300">
                                  Riwayat Transisi Lifecycle ({task.transitions.length})
                                </div>
                                <div className="space-y-1">
                                  {task.transitions.map((tr) => (
                                    <div
                                      key={tr.id}
                                      className="flex flex-wrap items-center gap-2 rounded-md bg-[#0C1927] px-2.5 py-1.5 text-[11px]"
                                    >
                                      <span className="font-mono text-slate-400">
                                        {formatShortTime(tr.createdAt)}
                                      </span>
                                      <span className="font-mono font-semibold text-slate-300">
                                        {tr.fromStatus}
                                      </span>
                                      <ArrowRight className="h-3 w-3 text-teal-400" />
                                      <span className="font-mono font-semibold text-teal-300">
                                        {tr.toStatus}
                                      </span>
                                      <span className="text-slate-400">· {tr.actorName}:</span>
                                      <span className="text-slate-300">{tr.reason}</span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Completion Report */}
                {cmd.completionReport && (
                  <div className="mt-4 rounded-xl border border-emerald-500/35 bg-emerald-500/5 p-4">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedReportIds((prev) => ({ ...prev, [cmd.id]: !prev[cmd.id] }))
                      }
                      className="flex w-full items-center justify-between text-left"
                    >
                      <div className="flex items-center gap-2 text-xs font-bold text-emerald-300">
                        <CheckCircle2 className="h-4 w-4" />
                        <span>Laporan Penyelesaian Resmi dari Chief Coordinator AI</span>
                      </div>
                      <span className="text-[11px] text-emerald-300/80">
                        {expandedReportIds[cmd.id] ? 'Sembunyikan' : 'Baca Laporan'}
                      </span>
                    </button>
                    {expandedReportIds[cmd.id] && (
                      <pre className="mt-3 whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-200">
                        {cmd.completionReport}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB 2: AGENTS MONITOR & MULTI-AGENT DELEGATION */}
      {activeTab === 'agents' && (
        <div className="space-y-6">
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {agents.map((ag) => (
              <div
                key={ag.id}
                className="flex flex-col justify-between rounded-2xl border border-[#1C324A] bg-[#0B1726] p-4"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span
                          className={`h-2.5 w-2.5 rounded-full ${
                            ag.isOnline && ag.status === 'Aktif' ? 'bg-emerald-400' : 'bg-slate-500'
                          }`}
                        />
                        <h3 className="text-sm font-bold text-slate-50">{ag.name}</h3>
                      </div>
                      <div className="mt-0.5 text-xs text-teal-300">
                        {ag.roleTitle} · {ag.department}
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <span className="font-mono text-[11px] text-slate-400">{ag.code}</span>
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                          LIVE_STATE_STYLE[ag.liveState ?? 'Idle'] ?? LIVE_STATE_STYLE.Idle
                        }`}
                      >
                        {ag.liveState ?? 'Idle'}
                      </span>
                    </div>
                  </div>

                  <p className="mt-2 text-xs text-slate-400">{ag.currentActivity}</p>

                  <div className="mt-3 grid grid-cols-4 gap-2 rounded-xl bg-[#081320] p-2.5 text-center">
                    <div>
                      <div className="font-mono text-sm font-bold text-slate-100 tabular-nums">
                        {ag.activeTasksCount}/{ag.maxConcurrentTasks ?? 1}
                      </div>
                      <div className="text-[10px] text-slate-400">Beban</div>
                    </div>
                    <div>
                      <div className="font-mono text-sm font-bold text-emerald-300 tabular-nums">
                        {ag.tasksCompletedCount}
                      </div>
                      <div className="text-[10px] text-slate-400">Selesai</div>
                    </div>
                    <div>
                      <div className="font-mono text-sm font-bold text-rose-300 tabular-nums">
                        {ag.tasksFailedCount}
                      </div>
                      <div className="text-[10px] text-slate-400">Gagal</div>
                    </div>
                    <div>
                      <div className="font-mono text-sm font-bold text-sky-300 tabular-nums">
                        {ag.avgLatencyMs}ms
                      </div>
                      <div className="text-[10px] text-slate-400">Latensi</div>
                    </div>
                  </div>

                  <div className="mt-2 flex items-center justify-between gap-2 text-[11px]">
                    <span
                      className={`font-medium ${
                        ag.availabilityStatus === 'offline'
                          ? 'text-slate-500'
                          : ag.availabilityStatus === 'at_capacity'
                            ? 'text-amber-300'
                            : ag.availabilityStatus === 'busy'
                              ? 'text-sky-300'
                              : 'text-emerald-300'
                      }`}
                    >
                      Status:{' '}
                      {ag.availabilityStatus === 'offline'
                        ? 'Offline'
                        : ag.availabilityStatus === 'at_capacity'
                          ? 'Kapasitas Penuh'
                          : ag.availabilityStatus === 'busy'
                            ? 'Sedang Bekerja'
                            : 'Siaga (Tersedia)'}
                    </span>
                    {isOwner && ag.code !== 'AGT-COORD' && (
                      <div className="flex items-center gap-1.5">
                        <label className="text-[10px] text-slate-400">
                          Maks:
                          <select
                            value={ag.maxConcurrentTasks ?? 1}
                            onChange={(e) =>
                              void handleUpdateWorkforceConfig({
                                agentCapacity: {
                                  agentId: ag.id,
                                  maxConcurrentTasks: Number(e.target.value),
                                },
                              })
                            }
                            className="ml-1 rounded border border-[#243E59] bg-[#081320] px-1 py-0.5 font-mono text-[10px] text-teal-300"
                          >
                            {[1, 2, 3].map((cap) => (
                              <option key={cap} value={cap}>
                                {cap}
                              </option>
                            ))}
                          </select>
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            void handleUpdateWorkforceConfig({
                              agentCapacity: {
                                agentId: ag.id,
                                isOnline: !ag.isOnline,
                              },
                            })
                          }
                          className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                            ag.isOnline
                              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                              : 'border-slate-600 bg-slate-800 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {ag.isOnline ? 'Online' : 'Offline'}
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="mt-3 space-y-2 text-[11px]">
                    <div>
                      <span className="font-semibold text-slate-300">Skills: </span>
                      <span className="text-slate-400">{ag.skills.join(', ') || '-'}</span>
                    </div>
                    <div>
                      <span className="font-semibold text-slate-300">Tools: </span>
                      <span className="text-slate-400">{ag.tools.join(', ') || '-'}</span>
                    </div>
                    <div>
                      <span className="font-semibold text-slate-300">Izin Tindakan: </span>
                      <span className="text-teal-300/90">
                        {ag.actionPermissions.join(', ') || 'Terbatas'}
                      </span>
                    </div>
                    {ag.requiresOwnerApprovalFor.length > 0 && (
                      <div>
                        <span className="font-semibold text-orange-300">Wajib Persetujuan Owner: </span>
                        <span className="text-slate-400">
                          {ag.requiresOwnerApprovalFor.join(', ')}
                        </span>
                      </div>
                    )}
                    {ag.memorySummary && (
                      <div className="rounded-lg border border-[#1A2F45] bg-[#081320] p-2 text-slate-300">
                        <strong className="text-slate-200">Memori Terakhir:</strong> {ag.memorySummary}
                      </div>
                    )}
                  </div>
                </div>

                <div className="mt-3 flex items-center justify-between border-t border-[#16293D] pt-2.5 font-mono text-[10px] text-slate-500">
                  <span>{ag.totalTokensUsed.toLocaleString('id-ID')} token</span>
                  <span>Heartbeat {formatShortTime(ag.lastHeartbeatAt)}</span>
                </div>
              </div>
            ))}
          </div>

          {/* Structured Task Delegation / Handoffs Table */}
          <div className="rounded-2xl border border-[#1C324A] bg-[#0B1726] p-5">
            <div className="flex items-center gap-2">
              <GitFork className="h-4 w-4 text-teal-400" />
              <h3 className="text-sm font-bold text-slate-100">
                Delegasi Antaragen (Structured Handoffs & Loop Guard)
              </h3>
            </div>
            {handoffs.length === 0 ? (
              <p className="mt-3 text-xs text-slate-400">
                Belum ada handoff antaragen yang terjadi. Saat agen spesialis membutuhkan bantuan divisi lain, delegasi terstruktur akan tampil di sini.
              </p>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#1C324A] text-[11px] text-slate-400">
                      <th className="py-2 pr-3">Alur Delegasi</th>
                      <th className="py-2 pr-3">Tujuan & Output Diharapkan</th>
                      <th className="py-2 pr-3">Tugas</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2">Catatan / Proteksi Loop</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#15273B]">
                    {handoffs.map((h) => (
                      <tr key={h.id}>
                        <td className="py-2.5 pr-3 font-medium text-slate-200 whitespace-nowrap">
                          {h.fromAgentName}{' '}
                          <ArrowRight className="mx-1 inline h-3 w-3 text-teal-400" />{' '}
                          {h.toAgentName}
                        </td>
                        <td className="py-2.5 pr-3 text-slate-300">
                          <div className="font-semibold text-slate-100">{h.objective}</div>
                          <div className="text-[11px] text-slate-400">{h.expectedOutput}</div>
                        </td>
                        <td className="py-2.5 pr-3 font-mono text-[11px] text-teal-400 whitespace-nowrap">
                          {h.sourceTaskCode} → {h.targetTaskCode ?? '-'}
                        </td>
                        <td className="py-2.5 pr-3">
                          <span
                            className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                              h.status === 'COMPLETED'
                                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                                : h.status === 'REJECTED'
                                  ? 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                                  : 'border-sky-500/40 bg-sky-500/15 text-sky-300'
                            }`}
                          >
                            {h.status}
                          </span>
                        </td>
                        <td className="py-2.5 text-[11px] text-slate-400">
                          {h.rejectionReason || h.responseNote || '-'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Persistent Agent Runs Traceability Table */}
          <div className="rounded-2xl border border-[#1C324A] bg-[#0B1726] p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-sky-400" />
                <h3 className="text-sm font-bold text-slate-100">
                  Jejak Eksekusi Agent Runtime (Agent Runs Traceability · {agentRuns.length})
                </h3>
              </div>
              <span className="text-[11px] text-slate-400">
                Audit model, tool calls, token, biaya &amp; durasi aktual
              </span>
            </div>
            {agentRuns.length === 0 ? (
              <p className="mt-3 text-xs text-slate-400">
                Belum ada catatan eksekusi Agent Runtime. Setiap pekerjaan agen akan tercatat permanen di sini.
              </p>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#1C324A] text-[11px] text-slate-400">
                      <th className="py-2 pr-3">Run / Tugas</th>
                      <th className="py-2 pr-3">Agen &amp; Model</th>
                      <th className="py-2 pr-3">Tools Dipanggil</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 pr-3 text-right">Token / Biaya / Durasi</th>
                      <th className="py-2">Ringkasan Hasil / Error</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#15273B]">
                    {agentRuns.slice(0, 25).map((run) => (
                      <tr key={run.id}>
                        <td className="py-2.5 pr-3 font-mono text-[11px] whitespace-nowrap">
                          <div className="font-semibold text-teal-400">RUN-{run.id}</div>
                          <div className="text-slate-400">{run.taskCode}</div>
                        </td>
                        <td className="py-2.5 pr-3 whitespace-nowrap">
                          <div className="font-medium text-slate-100">{run.agentName}</div>
                          <div className="font-mono text-[10px] text-slate-400">{run.model}</div>
                        </td>
                        <td className="py-2.5 pr-3 font-mono text-[10px] text-sky-300">
                          {run.toolCalls.length > 0 ? run.toolCalls.join(', ') : '-'}
                        </td>
                        <td className="py-2.5 pr-3">
                          <span
                            className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                              run.status === 'COMPLETED'
                                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                                : run.status === 'FAILED'
                                  ? 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                                  : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                            }`}
                          >
                            {run.status}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono text-[11px] tabular-nums whitespace-nowrap">
                          <div className="text-slate-200">{run.totalTokens.toLocaleString('id-ID')} tok</div>
                          <div className="text-emerald-300">
                            ${Number(run.estimatedCostUsd).toFixed(5)} · {run.durationMs}ms
                          </div>
                        </td>
                        <td className="py-2.5 text-[11px] text-slate-300 max-w-xs">
                          <div className="line-clamp-2">
                            {run.errorText ? (
                              <span className="text-rose-300">{run.errorText}</span>
                            ) : (
                              run.outputSummary || '-'
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: PENDING APPROVALS & BLOCKED TASKS */}
      {activeTab === 'approvals' && (
        <div className="grid gap-6 lg:grid-cols-2">
          {/* Pending Approvals */}
          <div className="rounded-2xl border border-[#1C324A] bg-[#0B1726] p-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-orange-400" />
                <h3 className="text-sm font-bold text-slate-100">
                  Antrean Persetujuan Sensitif Owner ({pendingApprovals.length})
                </h3>
              </div>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Tindakan finansial, penghapusan data, perubahan izin, atau publikasi eksternal otomatis ditahan sampai Owner menyetujui.
            </p>

            <div className="mt-4 space-y-3">
              {pendingApprovals.length === 0 ? (
                <div className="rounded-xl border border-[#182B40] bg-[#081320] px-4 py-6 text-center text-xs text-slate-400">
                  Tidak ada permintaan persetujuan yang menunggu.
                </div>
              ) : (
                pendingApprovals.map((ap) => (
                  <div
                    key={ap.id}
                    className="rounded-xl border border-orange-500/30 bg-[#081320] p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="rounded bg-orange-500/15 px-2 py-0.5 text-[11px] font-semibold text-orange-300">
                        {ap.actionType}
                      </span>
                      <span className="font-mono text-[11px] text-slate-400">
                        {ap.linkedTaskCode ?? `APR-${ap.id}`} · {formatShortTime(ap.createdAt)}
                      </span>
                    </div>
                    <h4 className="mt-2 text-sm font-semibold text-slate-100">{ap.title}</h4>
                    <p className="mt-1 text-xs text-slate-400">{ap.summary}</p>
                    <div className="mt-1 text-[11px] text-slate-500">
                      Diajukan oleh: {ap.agentName}
                    </div>

                    <input
                      type="text"
                      value={approvalNotes[ap.id] ?? ''}
                      onChange={(e) =>
                        setApprovalNotes((prev) => ({ ...prev, [ap.id]: e.target.value }))
                      }
                      placeholder="Catatan keputusan Owner (opsional)..."
                      className="mt-3 w-full rounded-lg border border-[#243E59] bg-[#0B1726] px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-teal-500 focus:outline-none"
                    />

                    <div className="mt-3 flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busyActionId === `apr-${ap.id}`}
                        onClick={() => void handleApprovalDecision(ap.id, 'Disetujui')}
                        className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>Setujui & Lanjutkan</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyActionId === `apr-${ap.id}`}
                        onClick={() => void handleApprovalDecision(ap.id, 'Ditolak')}
                        className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-rose-500/50 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        <span>Tolak</span>
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Blocked & Failed Tasks */}
          <div className="rounded-2xl border border-[#1C324A] bg-[#0B1726] p-5">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-rose-400" />
              <h3 className="text-sm font-bold text-slate-100">
                Tugas Terblokir & Eskalasi ({blockedTasks.length})
              </h3>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Tugas yang gagal melebihi batas retry atau tidak lulus verifikasi dieskalasikan ke Owner untuk pemulihan.
            </p>

            <div className="mt-4 space-y-3">
              {blockedTasks.length === 0 ? (
                <div className="rounded-xl border border-[#182B40] bg-[#081320] px-4 py-6 text-center text-xs text-slate-400">
                  Tidak ada tugas yang terblokir atau gagal.
                </div>
              ) : (
                blockedTasks.map((t) => (
                  <div
                    key={t.id}
                    className="rounded-xl border border-rose-500/35 bg-[#081320] p-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-bold text-rose-300">{t.code}</span>
                      <span className="rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 font-mono text-[10px] text-rose-200">
                        {t.status} (Retry {t.retryCount}/{t.maxRetries})
                      </span>
                    </div>
                    <h4 className="mt-1.5 text-sm font-semibold text-slate-100">{t.title}</h4>
                    <p className="mt-1 text-xs text-rose-300/90">
                      {t.deadLetterReason || t.lastError || t.verificationNotes || 'Membutuhkan peninjauan Owner.'}
                    </p>
                    {t.deadLetterReason && (
                      <div className="mt-1 inline-block rounded border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 font-mono text-[10px] text-rose-200">
                        DEAD-LETTER QUEUE
                      </div>
                    )}

                    {isOwner && (
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleTaskAction(t.id, 'retry')}
                          className="inline-flex items-center gap-1 rounded-lg bg-teal-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-teal-400"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          <span>Ulangi</span>
                        </button>
                        <select
                          value={reassignAgentMap[t.id] ?? t.assignedAgentId ?? ''}
                          onChange={(e) =>
                            setReassignAgentMap((prev) => ({
                              ...prev,
                              [t.id]: Number(e.target.value),
                            }))
                          }
                          className="rounded-lg border border-[#243E59] bg-[#0B1726] px-2 py-1.5 text-xs text-slate-200"
                        >
                          {agents.map((ag) => (
                            <option key={ag.id} value={ag.id}>
                              {ag.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() =>
                            void handleTaskAction(
                              t.id,
                              'reassign',
                              reassignAgentMap[t.id] ?? t.assignedAgentId ?? undefined,
                            )
                          }
                          className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25"
                        >
                          Tugaskan Ulang
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleTaskAction(t.id, 'cancel')}
                          className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-400 hover:text-rose-300"
                        >
                          Batalkan
                        </button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: LIVE GROUP COMMUNICATION, EMPLOYEE MONITOR & SUPERVISION LOG */}
      {activeTab === 'communication' && (
        <div className="grid gap-6 lg:grid-cols-3">
          {/* Live Group Chat Feed */}
          <div className="rounded-2xl border border-[#1C324A] bg-[#0B1726] p-5 lg:col-span-1">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <MessageSquare className="h-4 w-4 text-teal-400" />
                <h3 className="text-sm font-bold text-slate-100">Komunikasi Grup Live</h3>
              </div>
              <button
                type="button"
                onClick={() => onOpenChatChannel(null)}
                className="text-xs font-medium text-teal-400 hover:text-teal-300"
              >
                Buka Penuh
              </button>
            </div>
            <div className="mt-3 max-h-[460px] space-y-2.5 overflow-y-auto pr-1">
              {recentMessages.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => onOpenChatChannel(m.channelId)}
                  className="block w-full rounded-xl border border-[#182B40] bg-[#081320] p-3 text-left transition-colors hover:border-teal-500/40"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-semibold text-teal-300 truncate">
                      {m.senderName}{' '}
                      <span className="font-normal text-slate-400">({m.senderRoleLabel})</span>
                    </span>
                    <span className="font-mono text-slate-500">{formatShortTime(m.createdAt)}</span>
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-500">#{m.channelName}</div>
                  <p className="mt-1.5 line-clamp-3 text-xs text-slate-300">{m.content}</p>
                </button>
              ))}
            </div>
          </div>

          {/* Employee Activity Monitor */}
          <div className="rounded-2xl border border-[#1C324A] bg-[#0B1726] p-5 lg:col-span-1">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-sky-400" />
              <h3 className="text-sm font-bold text-slate-100">
                Aktivitas Karyawan ({employees.length})
              </h3>
            </div>
            <div className="mt-3 max-h-[460px] space-y-2.5 overflow-y-auto pr-1">
              {employees.map((emp) => (
                <div
                  key={emp.id}
                  className="rounded-xl border border-[#182B40] bg-[#081320] p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          emp.isOnline ? 'bg-emerald-400' : 'bg-slate-600'
                        }`}
                      />
                      <span className="truncate text-xs font-semibold text-slate-100">
                        {emp.fullName}
                      </span>
                    </div>
                    <span className="text-[10px] text-slate-400">{emp.department}</span>
                  </div>
                  <div className="mt-1 text-[11px] text-teal-300/90">{emp.jobRoleName}</div>
                  <p className="mt-1 text-[11px] text-slate-400">{emp.currentActivity}</p>
                  {emp.activeProjectName && (
                    <div className="mt-1 text-[10px] text-slate-500">
                      Proyek: {emp.activeProjectName}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Autonomous Supervision Loop Log */}
          <div className="rounded-2xl border border-[#1C324A] bg-[#0B1726] p-5 lg:col-span-1">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Clock className="h-4 w-4 text-violet-400" />
                <h3 className="text-sm font-bold text-slate-100">Log Loop Supervisi</h3>
              </div>
              {controlState.lastSupervisionAt && (
                <span className="font-mono text-[10px] text-slate-400">
                  {formatShortTime(controlState.lastSupervisionAt)}
                </span>
              )}
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              MONITOR → ANALYZE → DECIDE → DELEGATE → VERIFY → REPORT
            </p>
            <div className="mt-3 max-h-[430px] space-y-2 overflow-y-auto pr-1">
              {supervisionLogs.length === 0 ? (
                <div className="rounded-xl border border-[#182B40] bg-[#081320] p-4 text-center text-xs text-slate-400">
                  Belum ada catatan siklus supervisi.
                </div>
              ) : (
                supervisionLogs.map((log) => (
                  <div
                    key={log.id}
                    className="rounded-xl border border-[#182B40] bg-[#081320] p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                          PHASE_BADGE[log.phase] ?? 'border-slate-700 text-slate-300'
                        }`}
                      >
                        {log.phase}
                      </span>
                      <span className="font-mono text-[10px] text-slate-500">
                        {formatShortTime(log.createdAt)}
                      </span>
                    </div>
                    <p className="mt-1.5 text-[11px] font-medium text-slate-200">{log.summary}</p>
                    <p className="mt-0.5 text-[11px] text-slate-400">{log.actionTaken}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: NEURAL NETWORK MEMORY (VECTOR SEARCH) & AI USAGE / COST MONITORING */}
      {activeTab === 'memory' && (
        <div className="grid gap-6 lg:grid-cols-2">
          {/* Semantic Vector Search & Neural Memory Feed */}
          <div className="space-y-4 rounded-2xl border border-[#1C324A] bg-[#0B1726] p-5">
            <div className="flex items-center gap-2">
              <Brain className="h-4 w-4 text-teal-400" />
              <h3 className="text-sm font-bold text-slate-100">
                Pencarian Semantik Neural Network (Vector Memory)
              </h3>
            </div>
            <p className="text-xs text-slate-400">
              Menyimpan otomatis perintah Owner, riwayat tugas, dokumen, keputusan, dan draf pembelajaran berbasis izin tanpa memasukkan informasi sensitif.
            </p>

            <form onSubmit={(e) => void handleSemanticSearch(e)} className="flex gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  value={semanticQuery}
                  onChange={(e) => setSemanticQuery(e.target.value)}
                  placeholder="Cari memori organisasi secara semantik..."
                  className="w-full rounded-lg border border-[#243E59] bg-[#081320] py-2 pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-teal-500 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={searchingMemory || !semanticQuery.trim()}
                className="rounded-lg bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-400 disabled:opacity-50"
              >
                {searchingMemory ? 'Mencari...' : 'Cari'}
              </button>
            </form>

            {semanticResults.length > 0 && (
              <div className="space-y-2">
                <div className="text-[11px] font-semibold text-teal-300">
                  Hasil Semantik Terdekat ({semanticResults.length})
                </div>
                {semanticResults.map((res) => (
                  <div
                    key={res.id}
                    className="rounded-xl border border-teal-500/30 bg-[#081320] p-3 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-100">{res.title}</span>
                      <span className="font-mono text-[11px] text-teal-300">
                        Skor {(res.similarityScore * 100).toFixed(0)}%
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-400">{res.contentSnippet}</p>
                    <div className="mt-1.5 flex flex-wrap gap-2 text-[10px] text-slate-500">
                      <span>{res.code}</span>
                      <span>· {res.entityType}</span>
                      <span>· Status: {res.verificationStatus}</span>
                      <span>· Sumber: {res.sourceRef}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="border-t border-[#182B40] pt-3">
              <div className="mb-2 text-xs font-semibold text-slate-200">
                Aktivitas Memori Neural Terbaru ({neuralActivity.length})
              </div>
              <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                {neuralActivity.length === 0 ? (
                  <div className="text-xs text-slate-500">Belum ada entri memori terindeks.</div>
                ) : (
                  neuralActivity.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-start justify-between gap-2 rounded-lg bg-[#081320] px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium text-slate-200">{item.title}</div>
                        <div className="mt-0.5 text-[10px] text-slate-400">
                          {item.code} · {item.entityType} · {item.sourceRef} · oleh {item.ownerName}
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          item.verificationStatus === 'verified'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-amber-500/15 text-amber-300'
                        }`}
                      >
                        {item.verificationStatus}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* AI Usage & Cost Monitoring */}
          <div className="space-y-4 rounded-2xl border border-[#1C324A] bg-[#0B1726] p-5">
            <div className="flex items-center gap-2">
              <DollarSign className="h-4 w-4 text-emerald-400" />
              <h3 className="text-sm font-bold text-slate-100">
                Monitoring Penggunaan & Biaya AI (Real-Time)
              </h3>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div className="rounded-xl bg-[#081320] p-3">
                <div className="text-[11px] text-slate-400">Input Token</div>
                <div className="mt-1 font-mono text-sm font-bold text-slate-100 tabular-nums">
                  {aiUsage.totalPromptTokens.toLocaleString('id-ID')}
                </div>
              </div>
              <div className="rounded-xl bg-[#081320] p-3">
                <div className="text-[11px] text-slate-400">Output Token</div>
                <div className="mt-1 font-mono text-sm font-bold text-slate-100 tabular-nums">
                  {aiUsage.totalCompletionTokens.toLocaleString('id-ID')}
                </div>
              </div>
              <div className="rounded-xl bg-[#081320] p-3">
                <div className="text-[11px] text-slate-400">Estimasi Biaya</div>
                <div className="mt-1 font-mono text-sm font-bold text-emerald-300 tabular-nums">
                  ${aiUsage.totalEstimatedCostUsd.toFixed(5)}
                </div>
              </div>
            </div>

            <div>
              <div className="mb-2 text-xs font-semibold text-slate-200">Ringkasan per Agen</div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#182B40] text-[11px] text-slate-400">
                      <th className="py-1.5">Agen / Layanan</th>
                      <th className="py-1.5 text-right">Panggilan</th>
                      <th className="py-1.5 text-right">Token</th>
                      <th className="py-1.5 text-right">Avg Latensi</th>
                      <th className="py-1.5 text-right">Biaya USD</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#142538]">
                    {aiUsage.byAgent.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-4 text-center text-slate-500">
                          Belum ada penggunaan model AI tercatat.
                        </td>
                      </tr>
                    ) : (
                      aiUsage.byAgent.map((row) => (
                        <tr key={row.agentName}>
                          <td className="py-2 font-medium text-slate-200">{row.agentName}</td>
                          <td className="py-2 text-right font-mono text-slate-300">{row.calls}</td>
                          <td className="py-2 text-right font-mono text-slate-300">
                            {row.totalTokens.toLocaleString('id-ID')}
                          </td>
                          <td className="py-2 text-right font-mono text-slate-400">
                            {row.avgLatencyMs}ms
                          </td>
                          <td className="py-2 text-right font-mono text-emerald-300">
                            ${row.estimatedCostUsd.toFixed(5)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="border-t border-[#182B40] pt-3">
              <div className="mb-2 text-xs font-semibold text-slate-200">
                Log Eksekusi Model Terbaru
              </div>
              <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                {aiUsage.recentLogs.map((u) => (
                  <div
                    key={u.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#081320] px-2.5 py-1.5 font-mono text-[11px]"
                  >
                    <span className="text-slate-200">
                      {u.agentName} <span className="text-slate-500">({u.operation})</span>
                    </span>
                    <span className="text-slate-400">
                      {u.totalTokens} tok · {u.latencyMs}ms · ${Number(u.estimatedCostUsd).toFixed(5)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
