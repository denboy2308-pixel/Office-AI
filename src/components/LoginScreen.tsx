import React, { useState } from 'react';
import { Building2, Lock, Network, ShieldCheck, Users } from 'lucide-react';
import { signInWithGoogle } from '../lib/firebase.ts';

export function LoginScreen() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLogin = async () => {
    setError(null);
    setLoading(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Gagal masuk dengan akun Google. Pastikan jendela popup tidak diblokir.';
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col justify-between bg-[#07111C] text-slate-100">
      <header className="flex items-center justify-between border-b border-[#1C324A] px-6 py-4 md:px-10">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-teal-500/40 bg-teal-500/10 text-teal-400">
            <Network className="h-4 w-4" aria-hidden="true" />
          </div>
          <span className="font-display text-base font-semibold tracking-tight text-slate-100">
            Office AI
          </span>
        </div>
        <span className="text-xs text-slate-400">Sistem Internal Office Pusat</span>
      </header>

      <main className="mx-auto grid w-full max-w-5xl grid-cols-1 items-center gap-12 px-6 py-14 lg:grid-cols-12">
        <section className="lg:col-span-7">
          <p className="text-xs font-medium text-teal-400">
            Pusat Kendali Owner · Office Pusat · Neural Network
          </p>
          <h1 className="mt-3 text-3xl font-bold tracking-tight text-slate-50 sm:text-4xl">
            Memori operasional perusahaan yang terstruktur, terizin, dan dapat diaudit.
          </h1>
          <p className="mt-4 max-w-xl text-sm leading-relaxed text-slate-300">
            Pantau proyek, isu, Live 2D/3D Office Pusat, koordinasi Live Chat Grup lintas bidang,
            agen AI spesialis, serta peta pengetahuan Neural Network dalam satu platform internal
            dengan kontrol akses deny-by-default.
          </p>

          <div className="mt-8 grid grid-cols-1 gap-4 border-t border-[#1C324A] pt-6 sm:grid-cols-3">
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <ShieldCheck className="h-4 w-4 text-teal-400" aria-hidden="true" />
                <span>Otorisasi Server</span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                Owner memegang kendali penuh; karyawan dan agen AI hanya membaca sumber berizin.
              </p>
            </div>
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <Building2 className="h-4 w-4 text-teal-400" aria-hidden="true" />
                <span>Live 2D/3D Office</span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                Visualisasi tim dan agen AI bekerja alami sesuai jabatan, skills, dan proyek nyata.
              </p>
            </div>
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <Users className="h-4 w-4 text-teal-400" aria-hidden="true" />
                <span>Tanpa Skor Individu</span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                Fokus pada hubungan kerja dan pembelajaran masalah—bukan pemeringkatan karyawan.
              </p>
            </div>
          </div>
        </section>

        <section className="lg:col-span-5">
          <div className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-7">
            <div className="flex items-center gap-2.5 text-sm font-semibold text-slate-100">
              <Lock className="h-4 w-4 text-teal-400" aria-hidden="true" />
              <span>Masuk ke Ruang Kerja Office AI</span>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-slate-400">
              Gunakan akun Google Anda. Akun pertama yang masuk akan ditetapkan sebagai Owner
              organisasi dengan data awal Office Pusat siap pakai.
            </p>

            {error && (
              <div
                className="mt-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
                role="alert"
              >
                {error}
              </div>
            )}

            <button
              type="button"
              onClick={handleLogin}
              disabled={loading}
              className="mt-6 flex w-full items-center justify-center gap-3 rounded-lg bg-teal-500 px-4 py-3 text-sm font-semibold text-slate-950 transition-colors hover:bg-teal-400 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span>{loading ? 'Memverifikasi akun Google...' : 'Masuk dengan Google'}</span>
            </button>

            <div className="mt-5 border-t border-[#1C324A] pt-4 text-xs leading-relaxed text-slate-400">
              Pesan pribadi dan perangkat karyawan di luar Office AI tidak dikumpulkan secara
              otomatis. Seluruh perubahan izin dan keputusan penting tercatat pada jejak audit.
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#1C324A] px-6 py-4 text-center text-xs text-slate-500">
        Office AI · Fokus Pembangunan Tahap Pertama: Dashboard Owner, Office Pusat &amp; Neural Network
      </footer>
    </div>
  );
}
