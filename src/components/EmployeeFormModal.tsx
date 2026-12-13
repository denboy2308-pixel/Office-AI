import React, { useState } from 'react';
import { Bot, Shield, Trash2, UserPlus, X } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';

export interface JobRoleOption {
  id: number;
  name: string;
  department: string;
  accentColor: string;
  defaultSkills: string[];
  responsibilities: string;
}

export interface EditableMemberRecord {
  id: number;
  fullName: string;
  email: string;
  isOwner: boolean;
  jobRoleId: number;
  jobRoleName: string;
  department: string;
  accentColor: string;
  skills: string[];
  permissions: string[];
  officeZone: string;
  deskSlot: number | null;
  assignedAgentId: number | null;
  assignedAgentName: string | null;
  assignedAgentCode: string | null;
  assignedAgentRoleTitle: string | null;
  assignedAgentSkills: string[];
  assignedAgentDataPermissions: string[];
  assignedAgentActionPermissions: string[];
  currentActivity: string;
}

const ACCENT_PRESETS = [
  { label: 'Teal', value: '#14B8A6' },
  { label: 'Biru Langit', value: '#38BDF8' },
  { label: 'Amber', value: '#F59E0B' },
  { label: 'Zamrud', value: '#34D399' },
  { label: 'Indigo', value: '#818CF8' },
  { label: 'Koral', value: '#FB7185' },
];

export function EmployeeFormModal({
  mode,
  member,
  jobRoles,
  onClose,
  onSaved,
}: {
  mode: 'create' | 'edit';
  member?: EditableMemberRecord | null;
  jobRoles: JobRoleOption[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [fullName, setFullName] = useState(member?.fullName ?? '');
  const [email, setEmail] = useState(member?.email ?? '');
  const [roleChoice, setRoleChoice] = useState<string>(
    member ? String(member.jobRoleId) : jobRoles[0] ? String(jobRoles[0].id) : 'custom',
  );
  const [customRoleName, setCustomRoleName] = useState('');
  const [customDepartment, setCustomDepartment] = useState('Operasional & Produk');
  const [customAccentColor, setCustomAccentColor] = useState('#14B8A6');
  const [skillsText, setSkillsText] = useState(
    member?.skills.join(', ') ?? jobRoles[0]?.defaultSkills.join(', ') ?? 'Koordinasi Tim, Analisis Kerja',
  );
  const [officeZone, setOfficeZone] = useState(member?.officeZone ?? 'project_zone');
  const [deskSlot, setDeskSlot] = useState<string>(
    member?.deskSlot ? String(member.deskSlot) : '',
  );

  // Dedicated AI Agent section (User confirmed: create a dedicated AI agent for the employee)
  const [withAgent, setWithAgent] = useState<boolean>(
    mode === 'create' ? true : Boolean(member?.assignedAgentId),
  );
  const [agentName, setAgentName] = useState(
    member?.assignedAgentName ?? '',
  );
  const [agentRoleTitle, setAgentRoleTitle] = useState(
    member?.assignedAgentRoleTitle ?? '',
  );
  const [agentSkillsText, setAgentSkillsText] = useState(
    member?.assignedAgentSkills.join(', ') ?? '',
  );
  const [agentDataPermsText, setAgentDataPermsText] = useState(
    member?.assignedAgentDataPermissions.join('\n') ??
      'Membaca dokumen proyek dan pengetahuan terverifikasi sesuai izin Owner',
  );
  const [agentActionPermsText, setAgentActionPermsText] = useState(
    member?.assignedAgentActionPermissions.join('\n') ??
      'Menyusun draf ringkasan kerja dan catatan tindak lanjut (tanpa perubahan status otomatis)',
  );

  const [submitting, setSubmitting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleRoleChange = (val: string) => {
    setRoleChoice(val);
    if (val !== 'custom' && mode === 'create') {
      const found = jobRoles.find((r) => String(r.id) === val);
      if (found && found.defaultSkills.length > 0) {
        setSkillsText(found.defaultSkills.join(', '));
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!fullName.trim() || !email.trim()) {
      setError('Nama lengkap dan email kerja wajib diisi.');
      return;
    }
    if (roleChoice === 'custom' && !customRoleName.trim()) {
      setError('Masukkan nama jabatan baru.');
      return;
    }

    const skills = skillsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const agentSkills = agentSkillsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const agentDataPermissions = agentDataPermsText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const agentActionPermissions = agentActionPermsText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);

    setSubmitting(true);
    try {
      const payload = {
        fullName: fullName.trim(),
        email: email.trim(),
        jobRoleId: roleChoice !== 'custom' ? Number(roleChoice) : null,
        customRoleName: roleChoice === 'custom' ? customRoleName.trim() : undefined,
        customDepartment: roleChoice === 'custom' ? customDepartment.trim() : undefined,
        customAccentColor: roleChoice === 'custom' ? customAccentColor : undefined,
        skills,
        officeZone,
        deskSlot: deskSlot ? Number(deskSlot) : undefined,
        ...(mode === 'create'
          ? { createDedicatedAgent: withAgent }
          : { createOrUpdateAgent: withAgent }),
        agentName: withAgent ? agentName.trim() : undefined,
        agentRoleTitle: withAgent ? agentRoleTitle.trim() : undefined,
        agentSkills: withAgent ? agentSkills : undefined,
        agentDataPermissions: withAgent ? agentDataPermissions : undefined,
        agentActionPermissions: withAgent ? agentActionPermissions : undefined,
      };

      const url = mode === 'create' ? '/api/members' : `/api/members/${member!.id}`;
      const method = mode === 'create' ? 'POST' : 'PATCH';
      const res = await authFetch(url, {
        method,
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || 'Gagal menyimpan data karyawan.');
      }

      onSaved(
        mode === 'create'
          ? withAgent
            ? `Karyawan ${fullName.trim()} dan agen AI khusus berhasil ditambahkan ke Office Pusat 3D.`
            : `Karyawan ${fullName.trim()} berhasil ditambahkan ke Office Pusat 3D.`
          : `Profil ${fullName.trim()} beserta jabatan, skills, dan agen AI berhasil diperbarui.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan data karyawan.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!member || member.isOwner) return;
    setDeleting(true);
    setError(null);
    try {
      const res = await authFetch(`/api/members/${member.id}`, { method: 'DELETE' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal menghapus karyawan.');
      onSaved(`Karyawan ${member.fullName} telah dihapus dari daftar aktif Office Pusat.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus karyawan.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'create' ? 'Tambah Karyawan Baru' : 'Kelola Karyawan'}
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-[#243E59] bg-[#0D1B2A] p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-[#1C324A] pb-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-medium text-teal-400">
              <UserPlus className="h-4 w-4" aria-hidden="true" />
              <span>Manajemen SDM &amp; Agen AI Office Pusat</span>
            </div>
            <h2 className="mt-1 text-lg font-bold text-slate-50">
              {mode === 'create' ? 'Tambah Karyawan Baru' : `Kelola Karyawan · ${member?.fullName}`}
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Karakter baru langsung muncul di Live 3D/2D Office dengan label nama dan jabatan di atas kepalanya.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup dialog"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-[#122436] hover:text-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-5">
          {error && (
            <div
              className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200"
              role="alert"
            >
              {error}
            </div>
          )}

          {/* Basic Identity */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="emp-fullname" className="block text-xs font-medium text-slate-300">
                Nama Karyawan *
              </label>
              <input
                id="emp-fullname"
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Contoh: Bima Sakti Pratama"
                className="mt-1 w-full rounded-lg border border-[#243E59] bg-[#07111C] px-3 py-2 text-sm text-slate-100 focus:border-teal-500 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="emp-email" className="block text-xs font-medium text-slate-300">
                Email Kerja *
              </label>
              <input
                id="emp-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="bima@nusantarakarya.id"
                className="mt-1 w-full rounded-lg border border-[#243E59] bg-[#07111C] px-3 py-2 text-sm text-slate-100 focus:border-teal-500 focus:outline-none"
              />
            </div>
          </div>

          {/* Job Role Selection or Custom Role Creation */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="emp-role" className="block text-xs font-medium text-slate-300">
                Jabatan *
              </label>
              <select
                id="emp-role"
                value={roleChoice}
                onChange={(e) => handleRoleChange(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#243E59] bg-[#07111C] px-3 py-2 text-sm text-slate-100 focus:border-teal-500 focus:outline-none"
              >
                {jobRoles.map((r) => (
                  <option key={r.id} value={String(r.id)}>
                    {r.name} ({r.department})
                  </option>
                ))}
                <option value="custom">+ Buat Jabatan Baru...</option>
              </select>
            </div>

            <div>
              <label htmlFor="emp-desk" className="block text-xs font-medium text-slate-300">
                Meja Kerja 3D (Slot 1–12)
              </label>
              <select
                id="emp-desk"
                value={deskSlot}
                onChange={(e) => setDeskSlot(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#243E59] bg-[#07111C] px-3 py-2 text-sm text-slate-100 focus:border-teal-500 focus:outline-none"
              >
                <option value="">Otomatis pilih meja kosong</option>
                <option value="1">Meja #1 — Resepsionis Depan</option>
                {[2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((num) => (
                  <option key={num} value={String(num)}>
                    Meja #{num} — Area Kerja Kubikel
                  </option>
                ))}
              </select>
            </div>
          </div>

          {roleChoice === 'custom' && (
            <div className="grid grid-cols-1 gap-4 rounded-lg border border-[#1C324A] bg-[#07111C]/70 p-4 sm:grid-cols-3">
              <div>
                <label htmlFor="custom-role-name" className="block text-xs font-medium text-slate-300">
                  Nama Jabatan Baru *
                </label>
                <input
                  id="custom-role-name"
                  type="text"
                  required
                  value={customRoleName}
                  onChange={(e) => setCustomRoleName(e.target.value)}
                  placeholder="Contoh: UI/UX Designer"
                  className="mt-1 w-full rounded-lg border border-[#243E59] bg-[#0D1B2A] px-3 py-2 text-xs text-slate-100 focus:border-teal-500 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="custom-dept" className="block text-xs font-medium text-slate-300">
                  Bidang / Divisi
                </label>
                <input
                  id="custom-dept"
                  type="text"
                  value={customDepartment}
                  onChange={(e) => setCustomDepartment(e.target.value)}
                  placeholder="Desain & Produk"
                  className="mt-1 w-full rounded-lg border border-[#243E59] bg-[#0D1B2A] px-3 py-2 text-xs text-slate-100 focus:border-teal-500 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="custom-accent" className="block text-xs font-medium text-slate-300">
                  Warna Seragam &amp; Label
                </label>
                <select
                  id="custom-accent"
                  value={customAccentColor}
                  onChange={(e) => setCustomAccentColor(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#243E59] bg-[#0D1B2A] px-3 py-2 text-xs text-slate-100 focus:border-teal-500 focus:outline-none"
                >
                  {ACCENT_PRESETS.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          {/* Skills */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label htmlFor="emp-skills" className="block text-xs font-medium text-slate-300">
                Skills Karyawan (pisahkan dengan koma)
              </label>
              <input
                id="emp-skills"
                type="text"
                value={skillsText}
                onChange={(e) => setSkillsText(e.target.value)}
                placeholder="React, TypeScript, Arsitektur Sistem, Review Kode"
                className="mt-1 w-full rounded-lg border border-[#243E59] bg-[#07111C] px-3 py-2 text-sm text-slate-100 focus:border-teal-500 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="emp-zone" className="block text-xs font-medium text-slate-300">
                Zona Kerja Utama
              </label>
              <select
                id="emp-zone"
                value={officeZone}
                onChange={(e) => setOfficeZone(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#243E59] bg-[#07111C] px-3 py-2 text-xs text-slate-100 focus:border-teal-500 focus:outline-none"
              >
                <option value="project_zone">Zona Proyek</option>
                <option value="tech_desk">Zona Teknologi</option>
                <option value="hr_admin_zone">Zona HR &amp; Admin</option>
                <option value="owner_hub">Ruang Owner</option>
              </select>
            </div>
          </div>

          {/* Dedicated AI Agent Creation / Management */}
          <div className="rounded-xl border border-[#1C324A] bg-[#07111C]/80 p-4 space-y-4">
            <label className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                checked={withAgent}
                onChange={(e) => setWithAgent(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-[#243E59] accent-teal-500"
              />
              <span className="text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-teal-300">
                  <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    {member?.assignedAgentId
                      ? `Perbarui Agen AI Khusus (${member.assignedAgentName})`
                      : 'Buat Agen AI Khusus Baru untuk Karyawan Ini'}
                  </span>
                </span>
                <span className="mt-0.5 block text-slate-400">
                  Agen AI akan tampil di dekat meja karyawan di 3D Office dan dapat dipanggil melalui
                  Gemini dengan batas izin data &amp; tindakan terpisah dari skills.
                </span>
              </span>
            </label>

            {withAgent && (
              <div className="space-y-3 border-t border-[#1C324A] pt-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="ag-name" className="block text-xs font-medium text-slate-300">
                      Nama Agen AI Khusus
                    </label>
                    <input
                      id="ag-name"
                      type="text"
                      value={agentName}
                      onChange={(e) => setAgentName(e.target.value)}
                      placeholder={
                        fullName.trim()
                          ? `Asisten AI ${fullName.trim().split(' ')[0]}`
                          : 'Contoh: Asisten AI Bima'
                      }
                      className="mt-1 w-full rounded-lg border border-[#243E59] bg-[#0D1B2A] px-3 py-2 text-xs text-slate-100 focus:border-teal-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="ag-role" className="block text-xs font-medium text-slate-300">
                      Peran Spesialis Agen
                    </label>
                    <input
                      id="ag-role"
                      type="text"
                      value={agentRoleTitle}
                      onChange={(e) => setAgentRoleTitle(e.target.value)}
                      placeholder="Contoh: Pendamping Riset & Analisis Proyek"
                      className="mt-1 w-full rounded-lg border border-[#243E59] bg-[#0D1B2A] px-3 py-2 text-xs text-slate-100 focus:border-teal-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="ag-skills" className="block text-xs font-medium text-slate-300">
                    Skills Agen (pisahkan dengan koma)
                  </label>
                  <input
                    id="ag-skills"
                    type="text"
                    value={agentSkillsText}
                    onChange={(e) => setAgentSkillsText(e.target.value)}
                    placeholder="Kosongkan untuk menyalin skills utama karyawan"
                    className="mt-1 w-full rounded-lg border border-[#243E59] bg-[#0D1B2A] px-3 py-2 text-xs text-slate-100 focus:border-teal-500 focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="ag-data-perms" className="flex items-center gap-1 text-xs font-medium text-amber-300">
                      <Shield className="h-3 w-3" aria-hidden="true" />
                      <span>Izin Data Agen (1 per baris)</span>
                    </label>
                    <textarea
                      id="ag-data-perms"
                      rows={2}
                      value={agentDataPermsText}
                      onChange={(e) => setAgentDataPermsText(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#243E59] bg-[#0D1B2A] px-3 py-2 text-xs text-slate-200 focus:border-teal-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="ag-action-perms" className="flex items-center gap-1 text-xs font-medium text-amber-300">
                      <Shield className="h-3 w-3" aria-hidden="true" />
                      <span>Izin Tindakan Agen (1 per baris)</span>
                    </label>
                    <textarea
                      id="ag-action-perms"
                      rows={2}
                      value={agentActionPermsText}
                      onChange={(e) => setAgentActionPermsText(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#243E59] bg-[#0D1B2A] px-3 py-2 text-xs text-slate-200 focus:border-teal-500 focus:outline-none"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#1C324A] pt-4">
            <div>
              {mode === 'edit' && member && !member.isOwner && (
                <button
                  type="button"
                  onClick={handleDelete}
                  disabled={deleting || submitting}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-300 transition-colors hover:bg-rose-500/20 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{deleting ? 'Menghapus...' : 'Hapus Karyawan'}</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={submitting || deleting}
                className="rounded-lg border border-[#243E59] bg-[#122436] px-4 py-2 text-xs font-medium text-slate-200 hover:text-slate-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={submitting || deleting}
                className="rounded-lg bg-teal-500 px-5 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-400 disabled:opacity-60"
              >
                {submitting
                  ? 'Menyimpan...'
                  : mode === 'create'
                    ? 'Tambah ke Office Pusat'
                    : 'Simpan Perubahan'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
