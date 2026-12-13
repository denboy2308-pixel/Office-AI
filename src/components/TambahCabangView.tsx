import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  MapPin,
  Power,
  ShieldAlert,
  UserCheck,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { realtimeClient } from '../lib/realtime-client.ts';
import type { SessionProfile } from '../shared/types.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  StatusIndicator,
  formatShortTime,
} from './PageState.tsx';

interface BranchItem {
  id: number;
  branchCode: string;
  name: string;
  city: string;
  country: string;
  picMemberId: number | null;
  picName: string | null;
  address: string | null;
  notes: string | null;
  status: string;
  createdByName: string;
  createdAt: string;
}

export function TambahCabangView({ session }: { session: SessionProfile }) {
  const [branches, setBranches] = useState<BranchItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 3-step workflow: 1 = Isi data, 2 = Tinjau ringkasan, 3 = Selesai
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [name, setName] = useState('');
  const [city, setCity] = useState('');
  const [country, setCountry] = useState('Indonesia');
  const [picMemberId, setPicMemberId] = useState<string>('');
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');

  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [createdBranch, setCreatedBranch] = useState<BranchItem | null>(null);
  const [activatingId, setActivatingId] = useState<number | null>(null);
  const [activateNotice, setActivateNotice] = useState<string | null>(null);

  const loadBranches = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch('/api/branches');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memuat daftar cabang.');
      setBranches((json.branches ?? []) as BranchItem[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat daftar cabang.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBranches();
  }, [loadBranches]);

  useEffect(() => {
    const unsub = realtimeClient.subscribe((evt) => {
      if (evt.type === 'branch:created' || evt.type === 'branch:updated') {
        void loadBranches();
      }
    });
    return unsub;
  }, [loadBranches]);

  const handleActivateBranch = async (branch: BranchItem) => {
    setActivatingId(branch.id);
    setActivateNotice(null);
    try {
      const res = await authFetch(`/api/branches/${branch.id}/activate`, {
        method: 'PATCH',
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal mengaktifkan cabang.');
      setActivateNotice(
        `${branch.name} kini berstatus Aktif dengan gedung Studio 3D dan kanal Chat Grup tersendiri! Buka Office Pusat untuk beralih gedung.`,
      );
      await loadBranches();
    } catch (err) {
      setActivateNotice(err instanceof Error ? err.message : 'Gagal mengaktifkan cabang.');
    } finally {
      setActivatingId(null);
    }
  };

  const selectedPic = session.previewableMembers.find(
    (m) => String(m.id) === picMemberId,
  );

  const handleContinueToReview = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedName = name.trim();
    const trimmedCity = city.trim();
    const trimmedCountry = country.trim();

    if (!trimmedName || !trimmedCity || !trimmedCountry) {
      setFormError('Nama cabang, kota, dan negara wajib diisi sebelum melanjutkan.');
      return;
    }

    const duplicate = branches.find(
      (b) => b.name.trim().toLowerCase() === trimmedName.toLowerCase(),
    );
    if (duplicate) {
      setFormError(
        `Nama cabang "${trimmedName}" sudah terdaftar (${duplicate.branchCode}). Gunakan nama cabang yang unik dalam organisasi.`,
      );
      return;
    }

    setStep(2);
  };

  const handleConfirmCreate = async () => {
    setFormError(null);
    setSubmitting(true);
    try {
      const res = await authFetch('/api/branches', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          city: city.trim(),
          country: country.trim(),
          picMemberId: picMemberId ? Number(picMemberId) : null,
          address: address.trim() || undefined,
          notes: notes.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFormError(json.error || 'Gagal mencatat cabang baru.');
        setStep(1);
        return;
      }

      const saved = json.branch as BranchItem;
      setCreatedBranch({
        ...saved,
        picName: selectedPic?.fullName ?? null,
        createdAt: saved.createdAt || new Date().toISOString(),
      });
      setStep(3);
      await loadBranches();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Gagal menghubungi server.');
      setStep(1);
    } finally {
      setSubmitting(false);
    }
  };

  const resetWizard = () => {
    setName('');
    setCity('');
    setCountry('Indonesia');
    setPicMemberId('');
    setAddress('');
    setNotes('');
    setFormError(null);
    setCreatedBranch(null);
    setStep(1);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#1C324A] pb-4">
        <div>
          <p className="text-xs font-medium text-teal-400">
            Perencanaan Ekspansi Organisasi · Tahap Pertama
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-50">
            Tambah Cabang
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-400">
            Catat rencana cabang baru dengan status awal <strong className="text-slate-200">Direncanakan</strong>.
            Operasional cabang aktif, kanal chat khusus cabang, dan agen cabang ditunda hingga tahap ekspansi berikutnya.
          </p>
        </div>
        <div className="text-right font-mono text-xs text-slate-400 tabular-nums">
          <div>Total cabang tercatat: {branches.length}</div>
          <div className="text-slate-500">Induk: {session.office.name}</div>
        </div>
      </div>

      {/* Stepper indicator */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {[
          { num: 1 as const, label: '1. Lengkapi Data Cabang', desc: 'Identitas lokasi & penanggung jawab' },
          { num: 2 as const, label: '2. Tinjau Ringkasan', desc: 'Validasi keunikan & status awal' },
          { num: 3 as const, label: '3. Konfirmasi Tercatat', desc: 'Kode cabang & jejak audit' },
        ].map((item) => {
          const active = step === item.num;
          const passed = step > item.num;
          return (
            <div
              key={item.num}
              className={`rounded-xl border px-4 py-3 transition-colors ${
                active
                  ? 'border-teal-500/60 bg-teal-500/10'
                  : passed
                    ? 'border-emerald-500/30 bg-[#0D1B2A]'
                    : 'border-[#1C324A] bg-[#0D1B2A]/60'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`text-sm font-semibold ${
                    active ? 'text-teal-300' : passed ? 'text-emerald-300' : 'text-slate-300'
                  }`}
                >
                  {item.label}
                </span>
                {passed && <CheckCircle2 className="h-4 w-4 text-emerald-400" aria-hidden="true" />}
              </div>
              <p className="mt-1 text-xs text-slate-400">{item.desc}</p>
            </div>
          );
        })}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Wizard Form */}
        <section className="lg:col-span-7">
          <div className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-6">
            {formError && (
              <div
                className="mb-5 flex items-start gap-2.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
                role="alert"
              >
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
                <span>{formError}</span>
              </div>
            )}

            {step === 1 && (
              <form onSubmit={handleContinueToReview} className="space-y-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-100">
                    Informasi Rencana Cabang
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Kolom bertanda bintang (*) wajib diisi. Nama cabang harus unik dalam organisasi.
                  </p>
                </div>

                <div>
                  <label htmlFor="branch-name" className="block text-xs font-medium text-slate-300">
                    Nama Cabang *
                  </label>
                  <input
                    id="branch-name"
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Contoh: Cabang Bandung atau Cabang Medan"
                    className="mt-1.5 w-full rounded-lg border border-[#243E59] bg-[#07111C] px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-teal-500 focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="branch-city" className="block text-xs font-medium text-slate-300">
                      Kota *
                    </label>
                    <input
                      id="branch-city"
                      type="text"
                      required
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      placeholder="Contoh: Bandung"
                      className="mt-1.5 w-full rounded-lg border border-[#243E59] bg-[#07111C] px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-teal-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="branch-country" className="block text-xs font-medium text-slate-300">
                      Negara *
                    </label>
                    <input
                      id="branch-country"
                      type="text"
                      required
                      value={country}
                      onChange={(e) => setCountry(e.target.value)}
                      placeholder="Indonesia"
                      className="mt-1.5 w-full rounded-lg border border-[#243E59] bg-[#07111C] px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-teal-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="branch-pic" className="block text-xs font-medium text-slate-300">
                    Penanggung Jawab Awal (Opsional)
                  </label>
                  <select
                    id="branch-pic"
                    value={picMemberId}
                    onChange={(e) => setPicMemberId(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-[#243E59] bg-[#07111C] px-3.5 py-2.5 text-sm text-slate-100 focus:border-teal-500 focus:outline-none"
                  >
                    <option value="">Belum ditetapkan (ditentukan kemudian)</option>
                    {session.previewableMembers.map((m) => (
                      <option key={m.id} value={String(m.id)}>
                        {m.fullName} — {m.jobRoleName} ({m.department})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="branch-address" className="block text-xs font-medium text-slate-300">
                    Alamat Rencana Lokasi (Opsional)
                  </label>
                  <input
                    id="branch-address"
                    type="text"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="Contoh: Jl. Asia Afrika No. 45, Bandung"
                    className="mt-1.5 w-full rounded-lg border border-[#243E59] bg-[#07111C] px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-teal-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="branch-notes" className="block text-xs font-medium text-slate-300">
                    Catatan Perencanaan (Opsional)
                  </label>
                  <textarea
                    id="branch-notes"
                    rows={3}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Target kuartal pembukaan, kebutuhan awal tim, atau catatan kajian kelayakan."
                    className="mt-1.5 w-full rounded-lg border border-[#243E59] bg-[#07111C] px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-teal-500 focus:outline-none"
                  />
                </div>

                <div className="flex items-center justify-between border-t border-[#1C324A] pt-4">
                  <span className="text-xs text-slate-400">
                    Kode cabang akan dibuat otomatis oleh sistem.
                  </span>
                  <button
                    type="submit"
                    className="inline-flex items-center gap-2 rounded-lg bg-teal-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-teal-400"
                  >
                    <span>Lanjut ke Ringkasan</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </form>
            )}

            {step === 2 && (
              <div className="space-y-5">
                <div>
                  <h2 className="text-base font-semibold text-slate-100">
                    Tinjau Ringkasan Sebelum Konfirmasi Owner
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Pastikan seluruh rincian sudah sesuai. Pencatatan ini akan langsung direkam ke
                    kronologi aktivitas dan jejak audit organisasi.
                  </p>
                </div>

                <dl className="divide-y divide-[#1C324A] rounded-lg border border-[#1C324A] bg-[#07111C]/70 text-sm">
                  <div className="grid grid-cols-3 gap-2 px-4 py-3">
                    <dt className="text-xs text-slate-400">Nama Cabang</dt>
                    <dd className="col-span-2 font-semibold text-slate-100">{name.trim()}</dd>
                  </div>
                  <div className="grid grid-cols-3 gap-2 px-4 py-3">
                    <dt className="text-xs text-slate-400">Lokasi</dt>
                    <dd className="col-span-2 text-slate-200">
                      {city.trim()}, {country.trim()}
                    </dd>
                  </div>
                  <div className="grid grid-cols-3 gap-2 px-4 py-3">
                    <dt className="text-xs text-slate-400">Status Awal</dt>
                    <dd className="col-span-2">
                      <StatusIndicator status="Direncanakan" />
                    </dd>
                  </div>
                  <div className="grid grid-cols-3 gap-2 px-4 py-3">
                    <dt className="text-xs text-slate-400">Penanggung Jawab</dt>
                    <dd className="col-span-2 text-slate-200">
                      {selectedPic
                        ? `${selectedPic.fullName} · ${selectedPic.jobRoleName}`
                        : 'Belum ditetapkan'}
                    </dd>
                  </div>
                  <div className="grid grid-cols-3 gap-2 px-4 py-3">
                    <dt className="text-xs text-slate-400">Alamat</dt>
                    <dd className="col-span-2 text-slate-300">{address.trim() || '—'}</dd>
                  </div>
                  <div className="grid grid-cols-3 gap-2 px-4 py-3">
                    <dt className="text-xs text-slate-400">Catatan</dt>
                    <dd className="col-span-2 text-slate-300">{notes.trim() || '—'}</dd>
                  </div>
                  <div className="grid grid-cols-3 gap-2 px-4 py-3">
                    <dt className="text-xs text-slate-400">Pembuat Catatan</dt>
                    <dd className="col-span-2 text-slate-200">
                      {session.effectiveMember.fullName} ({session.effectiveMember.jobRoleName})
                    </dd>
                  </div>
                </dl>

                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs leading-relaxed text-amber-200">
                  Cakupan tahap pertama: Cabang ini dicatat dalam daftar perencanaan saja. Tidak ada
                  ruang kerja operasional cabang, kanal chat cabang, atau agen cabang yang diaktifkan
                  secara otomatis.
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#1C324A] pt-4">
                  <button
                    type="button"
                    onClick={() => setStep(1)}
                    disabled={submitting}
                    className="inline-flex items-center gap-2 rounded-lg border border-[#243E59] bg-[#122436] px-4 py-2 text-sm font-medium text-slate-200 transition-colors hover:border-teal-500/50 hover:text-teal-300 disabled:opacity-50"
                  >
                    <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                    <span>Ubah Data</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmCreate}
                    disabled={submitting}
                    className="inline-flex items-center gap-2 rounded-lg bg-teal-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-teal-400 disabled:opacity-60"
                  >
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    <span>{submitting ? 'Menyimpan Cabang...' : 'Konfirmasi & Catat Cabang'}</span>
                  </button>
                </div>
              </div>
            )}

            {step === 3 && createdBranch && (
              <div className="space-y-5 py-2">
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-emerald-400">
                    <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <div>
                    <h2 className="text-lg font-semibold text-slate-100">
                      Cabang Berhasil Dicatat
                    </h2>
                    <p className="mt-1 text-sm text-slate-300">
                      <span className="font-semibold text-slate-100">{createdBranch.name}</span> kini
                      terdaftar dengan kode{' '}
                      <span className="font-mono text-teal-300">{createdBranch.branchCode}</span>{' '}
                      dan status <span className="font-medium text-teal-300">Direncanakan</span>.
                    </p>
                  </div>
                </div>

                <div className="rounded-lg border border-[#1C324A] bg-[#07111C]/70 p-4 text-xs text-slate-300 space-y-1.5">
                  <div>
                    Lokasi: {createdBranch.city}, {createdBranch.country}
                  </div>
                  <div>Penanggung jawab awal: {createdBranch.picName ?? 'Belum ditetapkan'}</div>
                  <div className="font-mono text-slate-400 tabular-nums">
                    Waktu pencatatan: {formatShortTime(createdBranch.createdAt)} · Dicatat oleh{' '}
                    {createdBranch.createdByName}
                  </div>
                </div>

                <div className="flex items-center justify-end border-t border-[#1C324A] pt-4">
                  <button
                    type="button"
                    onClick={resetWizard}
                    className="rounded-lg bg-teal-500 px-4 py-2 text-sm font-semibold text-slate-950 transition-colors hover:bg-teal-400"
                  >
                    Catat Cabang Lainnya
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Right: Existing Planned Branches */}
        <section className="lg:col-span-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-100">Daftar Cabang Tercatat</h2>
            <span className="font-mono text-xs text-slate-400 tabular-nums">
              {branches.length} unit
            </span>
          </div>

          {activateNotice && (
            <div className="rounded-lg border border-teal-500/35 bg-teal-500/10 px-3.5 py-2.5 text-xs text-teal-200">
              {activateNotice}
            </div>
          )}

          {loading ? (
            <LoadingState label="Memuat daftar cabang..." />
          ) : error ? (
            <ErrorState message={error} onRetry={loadBranches} />
          ) : branches.length === 0 ? (
            <EmptyState
              title="Belum ada rencana cabang"
              description="Gunakan formulir di samping untuk mencatat cabang pertama dengan status Direncanakan."
            />
          ) : (
            <div className="space-y-3">
              {branches.map((branch) => (
                <article
                  key={branch.id}
                  className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Building2 className="h-4 w-4 shrink-0 text-teal-400" aria-hidden="true" />
                        <h3 className="truncate text-sm font-semibold text-slate-100">
                          {branch.name}
                        </h3>
                      </div>
                      <p className="mt-1 font-mono text-xs text-slate-400 tabular-nums">
                        {branch.branchCode} · {branch.city}, {branch.country}
                      </p>
                    </div>
                    <StatusIndicator status={branch.status} />
                  </div>

                  {branch.address && (
                    <div className="mt-3 flex items-start gap-2 text-xs text-slate-400">
                      <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden="true" />
                      <span>{branch.address}</span>
                    </div>
                  )}

                  {branch.notes && (
                    <p className="mt-2 text-xs leading-relaxed text-slate-300">{branch.notes}</p>
                  )}

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#1C324A] pt-2.5 text-xs text-slate-400">
                    <span className="inline-flex items-center gap-1.5">
                      <UserCheck className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                      <span>PIC: {branch.picName ?? 'Belum ditetapkan'}</span>
                    </span>
                    <span className="font-mono tabular-nums">
                      {formatShortTime(branch.createdAt)}
                    </span>
                  </div>

                  {session.effectiveMember.isOwner && branch.status !== 'Aktif' && (
                    <div className="mt-3 border-t border-[#1C324A] pt-2.5">
                      <button
                        type="button"
                        disabled={activatingId === branch.id}
                        onClick={() => void handleActivateBranch(branch)}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-teal-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-400 disabled:opacity-50"
                      >
                        <Power className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {activatingId === branch.id
                            ? 'Mengaktifkan Gedung Cabang...'
                            : 'Aktifkan Operasional & Studio 3D Cabang'}
                        </span>
                      </button>
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
