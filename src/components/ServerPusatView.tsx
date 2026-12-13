import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Server,
  ShieldCheck,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { realtimeClient } from '../lib/realtime-client.ts';
import type { SessionProfile } from '../shared/types.ts';
import {
  ErrorState,
  LoadingState,
  StatusIndicator,
  formatShortTime,
} from './PageState.tsx';

interface ServerComponentRow {
  id: number;
  name: string;
  category: string;
  status: string;
  availabilityPct: string;
  summaryNote: string;
  incidentDetail: string | null;
  impactAction: string | null;
  lastCheckedAt: string;
}

interface ServerStatusPayload {
  overallStatus: 'Normal' | 'Terdegradasi' | 'Gangguan';
  degradedCount: number;
  downCount: number;
  components: ServerComponentRow[];
  lastUpdatedAt: string;
}

export function ServerPusatView({ session }: { session: SessionProfile }) {
  const [data, setData] = useState<ServerStatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadStatus = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const res = await authFetch('/api/server-status');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memuat status Server Pusat.');
      setData(json as ServerStatusPayload);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat status Server Pusat.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus(false);
  }, [loadStatus]);

  useEffect(() => {
    const unsub = realtimeClient.subscribe((evt) => {
      if (evt.type === 'server:updated') {
        void loadStatus(true);
      }
    });
    return unsub;
  }, [loadStatus]);

  const handleManualCheck = async () => {
    setChecking(true);
    setNotice(null);
    setError(null);
    try {
      const res = await authFetch('/api/server-status/check', { method: 'POST' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal menjalankan pemeriksaan ulang.');
      await loadStatus(true);
      setNotice('Pemeriksaan kondisi layanan selesai dan waktu pembaruan telah disinkronkan.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memeriksa kondisi layanan.');
    } finally {
      setChecking(false);
    }
  };

  if (loading) return <LoadingState label="Memeriksa kondisi layanan Server Pusat..." />;
  if (error && !data) return <ErrorState message={error} onRetry={() => loadStatus(false)} />;
  if (!data) return null;

  const normalCount = data.components.filter((c) => c.status === 'Normal').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#1C324A] pb-4">
        <div>
          <p className="text-xs font-medium text-teal-400">
            Pemantauan Layanan Internal · {session.office.name}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-50">
            Server Pusat
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-400">
            Ringkasan ketersediaan layanan utama Office AI beserta dampak dan tindak lanjut yang
            relevan bagi operasional—tanpa menampilkan kredensial atau log teknis sensitif.
          </p>
        </div>

        <button
          type="button"
          onClick={handleManualCheck}
          disabled={checking}
          className="inline-flex items-center gap-2 rounded-lg border border-[#243E59] bg-[#122436] px-4 py-2 text-xs font-semibold text-slate-100 transition-colors hover:border-teal-500/60 hover:text-teal-300 disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>{checking ? 'Memeriksa Layanan...' : 'Periksa Ulang Layanan'}</span>
        </button>
      </div>

      {notice && (
        <div
          className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200"
          role="status"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}

      {/* Summary Metrics Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-4">
          <div className="text-xs text-slate-400">Kondisi Umum</div>
          <div className="mt-2">
            <StatusIndicator status={data.overallStatus} className="text-base" />
          </div>
          <div className="mt-2 font-mono text-xs text-slate-500 tabular-nums">
            Pembaruan: {formatShortTime(data.lastUpdatedAt)}
          </div>
        </div>

        <div className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-4">
          <div className="text-xs text-slate-400">Komponen Normal</div>
          <div className="mt-1 font-mono text-2xl font-bold text-emerald-400 tabular-nums">
            {normalCount} / {data.components.length}
          </div>
          <div className="mt-1 text-xs text-slate-400">Layanan berjalan stabil</div>
        </div>

        <div className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-4">
          <div className="text-xs text-slate-400">Terdegradasi</div>
          <div className="mt-1 font-mono text-2xl font-bold text-amber-400 tabular-nums">
            {data.degradedCount}
          </div>
          <div className="mt-1 text-xs text-slate-400">Perlu pemantauan berkala</div>
        </div>

        <div className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-4">
          <div className="text-xs text-slate-400">Gangguan Aktif</div>
          <div className="mt-1 font-mono text-2xl font-bold text-rose-400 tabular-nums">
            {data.downCount}
          </div>
          <div className="mt-1 text-xs text-slate-400">Hambatan layanan kritis</div>
        </div>
      </div>

      {/* Component List */}
      <section className="space-y-3">
        <h2 className="text-base font-semibold text-slate-100">Rincian Komponen Layanan</h2>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {data.components.map((comp) => {
            const hasIncident = Boolean(comp.incidentDetail || comp.impactAction);
            return (
              <article
                key={comp.id}
                className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5 flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Server className="h-4 w-4 shrink-0 text-teal-400" aria-hidden="true" />
                        <h3 className="text-sm font-semibold text-slate-100">{comp.name}</h3>
                      </div>
                      <p className="mt-1 text-xs text-slate-400">
                        {comp.category} · Ketersediaan{' '}
                        <span className="font-mono text-slate-200 tabular-nums">
                          {comp.availabilityPct}
                        </span>
                      </p>
                    </div>
                    <StatusIndicator status={comp.status} />
                  </div>

                  <p className="mt-3 text-xs leading-relaxed text-slate-300">{comp.summaryNote}</p>

                  {hasIncident && (
                    <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs space-y-1.5">
                      {comp.incidentDetail && (
                        <div className="flex items-start gap-2 text-amber-200">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
                          <span>{comp.incidentDetail}</span>
                        </div>
                      )}
                      {comp.impactAction && (
                        <div className="text-slate-200">
                          <span className="font-semibold text-amber-300">Tindak lanjut: </span>
                          {comp.impactAction}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-[#1C324A] pt-3 text-xs text-slate-500">
                  <span className="inline-flex items-center gap-1.5">
                    <ShieldCheck className="h-3.5 w-3.5 text-teal-400/80" aria-hidden="true" />
                    <span>Tanpa eksposur rahasia teknis</span>
                  </span>
                  <span className="font-mono tabular-nums">
                    Cek: {formatShortTime(comp.lastCheckedAt)}
                  </span>
                </div>
              </article>
            );
          })}
        </div>
      </section>
    </div>
  );
}
