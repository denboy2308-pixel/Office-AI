import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Inbox,
  Lock,
  RefreshCw,
  XCircle,
} from 'lucide-react';

export function formatShortTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function StatusIndicator({
  status,
  className = '',
}: {
  status: string;
  className?: string;
}) {
  const s = status.toLowerCase();
  let tone = 'text-slate-300';
  let Icon = Clock;

  if (
    s.includes('normal') ||
    s.includes('selesai') ||
    s.includes('verified') ||
    s.includes('terverifikasi') ||
    s.includes('disetujui') ||
    s.includes('aktif') ||
    s.includes('berjalan') ||
    s.includes('ditutup')
  ) {
    tone = 'text-emerald-400';
    Icon = CheckCircle2;
  } else if (
    s.includes('terhambat') ||
    s.includes('kritis') ||
    s.includes('gangguan') ||
    s.includes('ditolak') ||
    s.includes('dibatalkan') ||
    s.includes('revoked') ||
    s.includes('dicabut')
  ) {
    tone = 'text-rose-400';
    Icon = XCircle;
  } else if (
    s.includes('menunggu') ||
    s.includes('ditinjau') ||
    s.includes('terdegradasi') ||
    s.includes('draft') ||
    s.includes('draf') ||
    s.includes('usulan') ||
    s.includes('ai_proposed') ||
    s.includes('tinggi')
  ) {
    tone = 'text-amber-400';
    Icon = AlertTriangle;
  } else if (s.includes('direncanakan') || s.includes('baru')) {
    tone = 'text-teal-400';
    Icon = Clock;
  }

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${tone} ${className}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{status}</span>
    </span>
  );
}

export function LoadingState({ label = 'Memuat data Office AI...' }: { label?: string }) {
  return (
    <div className="space-y-4 py-6" role="status" aria-live="polite">
      <div className="text-sm text-slate-400">{label}</div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
        {[0, 1, 2, 3].map((idx) => (
          <div
            key={idx}
            className="h-28 rounded-xl border border-[#1C324A] bg-[#0D1B2A]/80 p-4"
          >
            <div className="h-3 w-24 rounded bg-[#162C42]" />
            <div className="mt-4 h-7 w-16 rounded bg-[#162C42]" />
            <div className="mt-3 h-3 w-32 rounded bg-[#162C42]" />
          </div>
        ))}
      </div>
      <div className="h-64 rounded-xl border border-[#1C324A] bg-[#0D1B2A]/80 p-5" />
    </div>
  );
}

export function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
}: {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-[#1C324A] bg-[#0D1B2A]/70 px-6 py-12 text-center">
      <Inbox className="h-8 w-8 text-slate-500" aria-hidden="true" />
      <h3 className="mt-3 text-base font-semibold text-slate-100">{title}</h3>
      <p className="mt-1.5 max-w-md text-sm text-slate-400">{description}</p>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="mt-5 rounded-lg bg-teal-500 px-4 py-2 text-sm font-medium text-slate-950 transition-colors hover:bg-teal-400 whitespace-nowrap"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}

export function ErrorState({
  title = 'Gagal memuat data',
  message,
  onRetry,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div
      className="rounded-xl border border-rose-500/30 bg-[#0D1B2A] p-6"
      role="alert"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold text-slate-100">{title}</h3>
          <p className="mt-1 text-sm text-slate-300">{message}</p>
          <p className="mt-2 text-xs text-slate-400">
            Dampak: Data terbaru belum dapat ditampilkan. Data sebelumnya tetap aman di server.
          </p>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="mt-4 inline-flex items-center gap-2 rounded-lg border border-[#274563] bg-[#122436] px-4 py-2 text-xs font-medium text-slate-100 transition-colors hover:border-teal-500/60 hover:text-teal-300"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Muat Ulang Data
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function AccessDeniedState({
  resourceLabel,
  roleLabel,
  onReturnHome,
}: {
  resourceLabel: string;
  roleLabel: string;
  onReturnHome?: () => void;
}) {
  return (
    <div className="mx-auto max-w-xl py-12">
      <div className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-8 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-[#274563] bg-[#122436]">
          <Lock className="h-6 w-6 text-amber-400" aria-hidden="true" />
        </div>
        <h2 className="mt-4 text-lg font-semibold text-slate-100">Akses Ditolak</h2>
        <p className="mt-2 text-sm text-slate-300">
          Peran aktif Anda (<span className="font-medium text-slate-100">{roleLabel}</span>) tidak
          memiliki izin untuk membuka <span className="font-medium text-slate-100">{resourceLabel}</span>.
        </p>
        <p className="mt-2 text-xs text-slate-400">
          Sesuai kebijakan deny-by-default Office AI, isi maupun ringkasan sumber daya ini tidak
          ditampilkan. Hubungi Owner jika Anda memerlukan akses kerja.
        </p>
        {onReturnHome && (
          <button
            type="button"
            onClick={onReturnHome}
            className="mt-6 rounded-lg bg-teal-500 px-4 py-2 text-sm font-medium text-slate-950 transition-colors hover:bg-teal-400"
          >
            Kembali ke Ruang Kerja Berizin
          </button>
        )}
      </div>
    </div>
  );
}

export function StaleDataBanner({
  lastUpdatedAt,
  onRefresh,
  refreshing = false,
}: {
  lastUpdatedAt: string | null;
  onRefresh: () => void;
  refreshing?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1C324A]/70 pb-3 text-xs text-slate-400">
      <div className="flex items-center gap-2 font-mono tabular-nums">
        <Clock className="h-3.5 w-3.5 text-teal-400" aria-hidden="true" />
        <span>Pembaruan terakhir: {formatShortTime(lastUpdatedAt)}</span>
      </div>
      <button
        type="button"
        onClick={onRefresh}
        disabled={refreshing}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 transition-colors hover:text-teal-300 disabled:opacity-50"
      >
        <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
        <span>Segarkan</span>
      </button>
    </div>
  );
}
