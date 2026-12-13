import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  Bot,
  Building2,
  CheckCircle2,
  Download,
  Eye,
  Grid,
  Save,
  Shield,
  Sliders,
} from 'lucide-react';
import { downloadCsv } from '../lib/csvExport.ts';
import { authFetch } from '../lib/firebase.ts';
import {
  ALL_PERMISSION_KEYS,
  type PermissionKey,
  type SessionProfile,
} from '../shared/types.ts';
import {
  ErrorState,
  LoadingState,
  StatusIndicator,
} from './PageState.tsx';

interface SettingsPayload {
  organization: {
    id: number;
    name: string;
    industry: string;
    ownerEmail: string;
    retentionDays: number;
    notifyApprovals: boolean;
    notifyCriticalIssues: boolean;
    notifyServiceIncidents: boolean;
    notifyKnowledgeReviews: boolean;
  };
  members: Array<{
    id: number;
    fullName: string;
    email: string;
    isOwner: boolean;
    jobRoleName: string;
    department: string;
    permissions: string[];
  }>;
  agents: Array<{
    id: number;
    code: string;
    name: string;
    roleTitle: string;
    status: string;
    skills: string[];
    dataPermissions: string[];
    actionPermissions: string[];
  }>;
}

export function PengaturanView({
  session,
  reducedMotion,
  default2D,
  onChangeAccessibility,
  onOrganizationUpdated,
}: {
  session: SessionProfile;
  reducedMotion: boolean;
  default2D: boolean;
  onChangeAccessibility: (next: { reducedMotion: boolean; default2D: boolean }) => void;
  onOrganizationUpdated: () => void;
}) {
  const [data, setData] = useState<SettingsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'org' | 'members' | 'agents' | 'accessibility'>('org');

  // Org form
  const [orgName, setOrgName] = useState('');
  const [orgIndustry, setOrgIndustry] = useState('');
  const [retentionDays, setRetentionDays] = useState(365);
  const [notifyApprovals, setNotifyApprovals] = useState(true);
  const [notifyCriticalIssues, setNotifyCriticalIssues] = useState(true);
  const [notifyServiceIncidents, setNotifyServiceIncidents] = useState(true);
  const [notifyKnowledgeReviews, setNotifyKnowledgeReviews] = useState(true);
  const [savingOrg, setSavingOrg] = useState(false);

  // Member permission editing (single & one-screen matrix)
  const [memberViewMode, setMemberViewMode] = useState<'matrix' | 'single'>('matrix');
  const [selectedMemberId, setSelectedMemberId] = useState<number | null>(null);
  const [draftMemberPerms, setDraftMemberPerms] = useState<string[]>([]);
  const [matrixDrafts, setMatrixDrafts] = useState<Record<number, string[]>>({});
  const [savingMember, setSavingMember] = useState(false);
  const [savingMatrix, setSavingMatrix] = useState(false);
  const [exportingAudit, setExportingAudit] = useState(false);

  // Agent config editing
  const [agentDrafts, setAgentDrafts] = useState<
    Record<number, { status: string; dataText: string; actionText: string }>
  >({});
  const [savingAgentId, setSavingAgentId] = useState<number | null>(null);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch('/api/settings');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memuat pengaturan organisasi.');
      const payload = json as SettingsPayload;
      setData(payload);

      setOrgName(payload.organization.name);
      setOrgIndustry(payload.organization.industry);
      setRetentionDays(payload.organization.retentionDays);
      setNotifyApprovals(payload.organization.notifyApprovals);
      setNotifyCriticalIssues(payload.organization.notifyCriticalIssues);
      setNotifyServiceIncidents(payload.organization.notifyServiceIncidents);
      setNotifyKnowledgeReviews(payload.organization.notifyKnowledgeReviews);

      const firstNonOwner = payload.members.find((m) => !m.isOwner) ?? payload.members[0] ?? null;
      if (firstNonOwner) {
        setSelectedMemberId((prev) => prev ?? firstNonOwner.id);
      }

      const nextMatrix: Record<number, string[]> = {};
      for (const m of payload.members) {
        nextMatrix[m.id] = [...m.permissions];
      }
      setMatrixDrafts(nextMatrix);

      const nextAgentDrafts: Record<number, { status: string; dataText: string; actionText: string }> = {};
      for (const ag of payload.agents) {
        nextAgentDrafts[ag.id] = {
          status: ag.status,
          dataText: ag.dataPermissions.join('\n'),
          actionText: ag.actionPermissions.join('\n'),
        };
      }
      setAgentDrafts(nextAgentDrafts);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat pengaturan.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const selectedMember = useMemo(
    () => data?.members.find((m) => m.id === selectedMemberId) ?? null,
    [data, selectedMemberId],
  );

  useEffect(() => {
    if (selectedMember) {
      setDraftMemberPerms(selectedMember.permissions);
    }
  }, [selectedMember]);

  const permissionGroups = useMemo(() => {
    const groups = new Map<string, typeof ALL_PERMISSION_KEYS>();
    for (const item of ALL_PERMISSION_KEYS) {
      const list = groups.get(item.group) ?? [];
      list.push(item);
      groups.set(item.group, list);
    }
    return Array.from(groups.entries());
  }, []);

  const handleSaveOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingOrg(true);
    setNotice(null);
    setError(null);
    try {
      const res = await authFetch('/api/settings/organization', {
        method: 'PATCH',
        body: JSON.stringify({
          name: orgName.trim(),
          industry: orgIndustry.trim(),
          retentionDays: Number(retentionDays),
          notifyApprovals,
          notifyCriticalIssues,
          notifyServiceIncidents,
          notifyKnowledgeReviews,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal menyimpan pengaturan organisasi.');
      setNotice('Pengaturan organisasi, retensi, dan preferensi notifikasi berhasil diperbarui.');
      onOrganizationUpdated();
      await loadSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan pengaturan.');
    } finally {
      setSavingOrg(false);
    }
  };

  const togglePerm = (key: PermissionKey) => {
    setDraftMemberPerms((prev) =>
      prev.includes(key) ? prev.filter((p) => p !== key) : [...prev, key],
    );
  };

  const handleSaveMemberPerms = async () => {
    if (!selectedMember || selectedMember.isOwner) return;
    setSavingMember(true);
    setNotice(null);
    setError(null);
    try {
      const res = await authFetch(`/api/settings/members/${selectedMember.id}/permissions`, {
        method: 'PATCH',
        body: JSON.stringify({ permissions: draftMemberPerms }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal menyimpan matriks izin karyawan.');
      setNotice(
        `Izin akses untuk ${selectedMember.fullName} diperbarui (${draftMemberPerms.length} izin aktif) dan dicatat pada jejak audit.`,
      );
      await loadSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memperbarui izin karyawan.');
    } finally {
      setSavingMember(false);
    }
  };

  const toggleMatrixCell = (memberId: number, permKey: PermissionKey) => {
    setMatrixDrafts((prev) => {
      const current = prev[memberId] ?? [];
      const next = current.includes(permKey)
        ? current.filter((p) => p !== permKey)
        : [...current, permKey];
      return { ...prev, [memberId]: next };
    });
  };

  const handleSaveMatrix = async () => {
    if (!data) return;
    setSavingMatrix(true);
    setNotice(null);
    setError(null);
    try {
      const updates = data.members
        .filter((m) => !m.isOwner)
        .map((m) => ({
          memberId: m.id,
          permissions: matrixDrafts[m.id] ?? m.permissions,
        }));
      const res = await authFetch('/api/permissions/matrix', {
        method: 'PATCH',
        body: JSON.stringify({ updates }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal menyimpan matriks izin satu layar.');
      setNotice(
        `Matriks izin akses diperbarui untuk ${updates.length} karyawan dan dicatat pada jejak audit.`,
      );
      await loadSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan matriks izin.');
    } finally {
      setSavingMatrix(false);
    }
  };

  const handleExportAuditCsv = async () => {
    setExportingAudit(true);
    setNotice(null);
    setError(null);
    try {
      const res = await authFetch('/api/activity');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal mengambil data jejak audit.');
      const audits = (json.audits ?? []) as Array<{
        createdAt: string;
        category: string;
        action: string;
        actorName: string;
        actorRole: string;
        targetType: string;
        targetLabel: string;
        detail: string;
      }>;
      downloadCsv(
        `jejak-audit-${new Date().toISOString().slice(0, 10)}.csv`,
        ['Waktu', 'Kategori', 'Tindakan', 'Aktor', 'Jabatan', 'Tipe Target', 'Target', 'Rincian'],
        audits.map((a) => [
          a.createdAt,
          a.category,
          a.action,
          a.actorName,
          a.actorRole,
          a.targetType,
          a.targetLabel,
          a.detail,
        ]),
      );
      setNotice(`Berhasil mengekspor ${audits.length} entri Jejak Audit ke file CSV.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengekspor jejak audit.');
    } finally {
      setExportingAudit(false);
    }
  };

  const handleSaveAgent = async (agentId: number) => {
    const draft = agentDrafts[agentId];
    if (!draft) return;
    setSavingAgentId(agentId);
    setNotice(null);
    setError(null);
    try {
      const dataPermissions = draft.dataText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      const actionPermissions = draft.actionText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);

      const res = await authFetch(`/api/settings/agents/${agentId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: draft.status,
          dataPermissions,
          actionPermissions,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memperbarui konfigurasi agen.');
      setNotice('Status dan izin data/tindakan agen berhasil disimpan secara terpisah dari skills.');
      await loadSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan pengaturan agen.');
    } finally {
      setSavingAgentId(null);
    }
  };

  if (loading) return <LoadingState label="Memuat pengaturan kendali Owner..." />;
  if (error && !data) return <ErrorState message={error} onRetry={loadSettings} />;
  if (!data) return null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#1C324A] pb-4">
        <div>
          <p className="text-xs font-medium text-teal-400">
            Kendali Khusus Owner · {session.organization.name}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-50">Pengaturan</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-400">
            Kelola profil perusahaan, kebijakan retensi data, notifikasi Owner, matriks izin
            karyawan deny-by-default, izin agen AI, dan preferensi aksesibilitas visual.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={exportingAudit}
            onClick={() => void handleExportAuditCsv()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#243E59] bg-[#0D1B2A] px-3 py-2 text-xs font-medium text-slate-200 hover:border-teal-500/60 hover:text-teal-300 disabled:opacity-50 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{exportingAudit ? 'Mengekspor...' : 'Ekspor Audit CSV'}</span>
          </button>
          <div className="flex flex-wrap items-center gap-1 rounded-lg border border-[#1C324A] bg-[#0D1B2A] p-1">
            {[
              { id: 'org' as const, label: 'Organisasi & Notifikasi', Icon: Building2 },
              { id: 'members' as const, label: 'Matriks Izin', Icon: Shield },
              { id: 'agents' as const, label: 'Izin Agen AI', Icon: Bot },
              { id: 'accessibility' as const, label: 'Aksesibilitas', Icon: Eye },
            ].map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === id
                    ? 'bg-teal-500 text-slate-950'
                    : 'text-slate-300 hover:text-slate-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>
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

      {error && (
        <div
          className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200"
          role="alert"
        >
          {error}
        </div>
      )}

      {/* TAB 1: Organization & Notifications */}
      {activeTab === 'org' && (
        <form onSubmit={handleSaveOrg} className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <section className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-6 lg:col-span-7 space-y-4">
            <div className="flex items-center gap-2 text-base font-semibold text-slate-100">
              <Sliders className="h-4 w-4 text-teal-400" aria-hidden="true" />
              <span>Profil Organisasi &amp; Kebijakan Retensi</span>
            </div>

            <div>
              <label htmlFor="org-name" className="block text-xs font-medium text-slate-300">
                Nama Organisasi
              </label>
              <input
                id="org-name"
                type="text"
                required
                value={orgName}
                onChange={(e) => setOrgName(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-[#243E59] bg-[#07111C] px-3.5 py-2.5 text-sm text-slate-100 focus:border-teal-500 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="org-industry" className="block text-xs font-medium text-slate-300">
                Bidang Industri
              </label>
              <input
                id="org-industry"
                type="text"
                required
                value={orgIndustry}
                onChange={(e) => setOrgIndustry(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-[#243E59] bg-[#07111C] px-3.5 py-2.5 text-sm text-slate-100 focus:border-teal-500 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="org-owner-email" className="block text-xs font-medium text-slate-300">
                  Akun Owner Utama
                </label>
                <input
                  id="org-owner-email"
                  type="text"
                  disabled
                  value={data.organization.ownerEmail}
                  className="mt-1.5 w-full rounded-lg border border-[#1C324A] bg-[#07111C]/60 px-3.5 py-2.5 font-mono text-xs text-slate-400"
                />
              </div>
              <div>
                <label htmlFor="org-retention" className="block text-xs font-medium text-slate-300">
                  Retensi Catatan Operasional (Hari)
                </label>
                <input
                  id="org-retention"
                  type="number"
                  min={30}
                  max={3650}
                  value={retentionDays}
                  onChange={(e) => setRetentionDays(Number(e.target.value))}
                  className="mt-1.5 w-full rounded-lg border border-[#243E59] bg-[#07111C] px-3.5 py-2.5 font-mono text-sm text-slate-100 tabular-nums focus:border-teal-500 focus:outline-none"
                />
                <p className="mt-1 text-xs text-slate-500">Rentang valid: 30 – 3650 hari.</p>
              </div>
            </div>
          </section>

          <section className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-6 lg:col-span-5 flex flex-col justify-between space-y-4">
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-base font-semibold text-slate-100">
                <Bell className="h-4 w-4 text-teal-400" aria-hidden="true" />
                <span>Notifikasi Penting Owner</span>
              </div>
              <p className="text-xs leading-relaxed text-slate-400">
                Office AI hanya mengirim notifikasi untuk peristiwa tata kelola yang relevan—tanpa
                peringatan bising.
              </p>

              <div className="space-y-3">
                {[
                  {
                    label: 'Permintaan Persetujuan Agen & Paket',
                    desc: 'Usulan tindakan berdampak dari agen AI spesialis.',
                    checked: notifyApprovals,
                    onChange: setNotifyApprovals,
                  },
                  {
                    label: 'Isu Penting & Hambatan Proyek',
                    desc: 'Isu berkeparahan Kritis/Tinggi atau proyek Terhambat.',
                    checked: notifyCriticalIssues,
                    onChange: setNotifyCriticalIssues,
                  },
                  {
                    label: 'Gangguan Layanan Server Pusat',
                    desc: 'Degradasi atau gangguan komponen layanan internal.',
                    checked: notifyServiceIncidents,
                    onChange: setNotifyServiceIncidents,
                  },
                  {
                    label: 'Tinjauan Draf Pengetahuan & Usulan AI',
                    desc: 'Draf pembelajaran baru dan usulan relasi Neural Network.',
                    checked: notifyKnowledgeReviews,
                    onChange: setNotifyKnowledgeReviews,
                  },
                ].map((item) => (
                  <label
                    key={item.label}
                    className="flex cursor-pointer items-start gap-3 rounded-lg border border-[#1C324A] bg-[#07111C]/70 p-3"
                  >
                    <input
                      type="checkbox"
                      checked={item.checked}
                      onChange={(e) => item.onChange(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-[#243E59] bg-[#07111C] accent-teal-500"
                    />
                    <span className="text-xs">
                      <span className="block font-semibold text-slate-100">{item.label}</span>
                      <span className="mt-0.5 block text-slate-400">{item.desc}</span>
                    </span>
                  </label>
                ))}
              </div>
            </div>

            <div className="border-t border-[#1C324A] pt-4">
              <button
                type="submit"
                disabled={savingOrg}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-teal-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-teal-400 disabled:opacity-60"
              >
                <Save className="h-4 w-4" aria-hidden="true" />
                <span>{savingOrg ? 'Menyimpan...' : 'Simpan Pengaturan Organisasi'}</span>
              </button>
            </div>
          </section>
        </form>
      )}

      {/* TAB 2: Member Permission Matrix */}
      {activeTab === 'members' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#1C324A] bg-[#0D1B2A] px-4 py-3">
            <div className="inline-flex items-center gap-1 rounded-lg border border-[#1C324A] bg-[#07111C] p-1">
              <button
                type="button"
                onClick={() => setMemberViewMode('matrix')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium ${
                  memberViewMode === 'matrix'
                    ? 'bg-teal-500 text-slate-950'
                    : 'text-slate-300 hover:text-slate-100'
                }`}
              >
                <Grid className="h-3.5 w-3.5" />
                <span>Matriks Satu Layar</span>
              </button>
              <button
                type="button"
                onClick={() => setMemberViewMode('single')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium ${
                  memberViewMode === 'single'
                    ? 'bg-teal-500 text-slate-950'
                    : 'text-slate-300 hover:text-slate-100'
                }`}
              >
                <Shield className="h-3.5 w-3.5" />
                <span>Detail Per Karyawan</span>
              </button>
            </div>

            {memberViewMode === 'matrix' && (
              <button
                type="button"
                disabled={savingMatrix}
                onClick={() => void handleSaveMatrix()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-400 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                <span>{savingMatrix ? 'Menyimpan Matriks...' : 'Simpan Seluruh Matriks Izin'}</span>
              </button>
            )}
          </div>

          {memberViewMode === 'matrix' ? (
            <section className="overflow-x-auto rounded-xl border border-[#1C324A] bg-[#0D1B2A]">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#1C324A] bg-[#091624] text-slate-300">
                  <tr>
                    <th className="sticky left-0 z-10 min-w-[200px] bg-[#091624] px-4 py-3 font-semibold">
                      Karyawan &amp; Jabatan
                    </th>
                    {ALL_PERMISSION_KEYS.map((p) => (
                      <th
                        key={p.key}
                        title={`${p.label} (${p.key})`}
                        className="min-w-[100px] px-2.5 py-3 text-center font-medium"
                      >
                        <div className="text-[10px] text-teal-400">{p.group}</div>
                        <div className="mt-0.5 text-[11px] leading-tight text-slate-200">
                          {p.label.split(' ').slice(0, 2).join(' ')}
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1C324A]">
                  {data.members
                    .filter((m) => !m.isOwner)
                    .map((m) => {
                      const activePerms = matrixDrafts[m.id] ?? m.permissions;
                      return (
                        <tr key={m.id} className="hover:bg-[#122436]/40">
                          <td className="sticky left-0 z-10 bg-[#0D1B2A] px-4 py-3">
                            <div className="font-semibold text-slate-100">{m.fullName}</div>
                            <div className="text-[11px] text-slate-400">
                              {m.jobRoleName} · {m.department}
                            </div>
                          </td>
                          {ALL_PERMISSION_KEYS.map((p) => {
                            const checked = activePerms.includes(p.key);
                            return (
                              <td key={`${m.id}-${p.key}`} className="px-2.5 py-3 text-center">
                                <input
                                  type="checkbox"
                                  aria-label={`${m.fullName} — ${p.label}`}
                                  checked={checked}
                                  onChange={() => toggleMatrixCell(m.id, p.key)}
                                  className="h-4 w-4 cursor-pointer rounded border-[#243E59] bg-[#07111C] accent-teal-500"
                                />
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </section>
          ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <aside className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-4 lg:col-span-4 space-y-2">
            <h2 className="px-2 text-sm font-semibold text-slate-100">Daftar Anggota Office Pusat</h2>
            <p className="px-2 pb-2 text-xs text-slate-400">
              Pilih karyawan untuk mengatur izin secara deny-by-default.
            </p>
            <div className="space-y-1.5">
              {data.members.map((m) => {
                const active = m.id === selectedMemberId;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setSelectedMemberId(m.id)}
                    className={`w-full rounded-lg border px-3 py-2.5 text-left transition-colors ${
                      active
                        ? 'border-teal-500/60 bg-teal-500/10'
                        : 'border-[#1C324A] bg-[#07111C]/60 hover:border-[#2A4969]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium text-slate-100">
                        {m.fullName}
                      </span>
                      {m.isOwner && (
                        <span className="font-mono text-[11px] text-teal-300">OWNER</span>
                      )}
                    </div>
                    <div className="mt-0.5 text-xs text-slate-400">
                      {m.jobRoleName} · {m.department}
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-slate-500 tabular-nums">
                      {m.isOwner ? 'Akses penuh organisasi' : `${m.permissions.length} izin aktif`}
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>

          <section className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-6 lg:col-span-8">
            {selectedMember ? (
              <div className="space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#1C324A] pb-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-100">
                      {selectedMember.fullName}
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-400">
                      {selectedMember.jobRoleName} · {selectedMember.department} ·{' '}
                      <span className="font-mono">{selectedMember.email}</span>
                    </p>
                  </div>
                  {!selectedMember.isOwner && (
                    <button
                      type="button"
                      onClick={handleSaveMemberPerms}
                      disabled={savingMember}
                      className="inline-flex items-center gap-2 rounded-lg bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-400 disabled:opacity-60"
                    >
                      <Save className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{savingMember ? 'Menyimpan...' : 'Simpan Izin Karyawan'}</span>
                    </button>
                  )}
                </div>

                {selectedMember.isOwner ? (
                  <div className="rounded-lg border border-teal-500/30 bg-teal-500/10 p-4 text-xs leading-relaxed text-teal-200">
                    Owner adalah satu-satunya pemilik akses penuh ke data kerja Office AI. Izin
                    Owner tidak dapat dicabut melalui matriks karyawan.
                  </div>
                ) : (
                  <div className="space-y-5">
                    {permissionGroups.map(([groupName, items]) => (
                      <div key={groupName}>
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                          {groupName}
                        </h3>
                        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                          {items.map((perm) => {
                            const checked = draftMemberPerms.includes(perm.key);
                            return (
                              <label
                                key={perm.key}
                                className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 text-xs transition-colors ${
                                  checked
                                    ? 'border-teal-500/40 bg-teal-500/10 text-slate-100'
                                    : 'border-[#1C324A] bg-[#07111C]/70 text-slate-300'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => togglePerm(perm.key)}
                                  className="mt-0.5 h-4 w-4 rounded border-[#243E59] bg-[#07111C] accent-teal-500"
                                />
                                <span>
                                  <span className="block font-medium">{perm.label}</span>
                                  <span className="font-mono text-[11px] text-slate-500">
                                    {perm.key}
                                  </span>
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : null}
          </section>
        </div>
          )}
        </div>
      )}

      {/* TAB 3: AI Agent Permissions (Strictly separated from skills) */}
      {activeTab === 'agents' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-[#1C324A] bg-[#0D1B2A] px-4 py-3 text-xs leading-relaxed text-slate-300">
            <strong className="text-teal-300">Prinsip Pemisahan Agen AI:</strong> Skills jabatan
            tidak otomatis memberikan akses data ataupun hak melakukan tindakan. Setiap perubahan
            izin agen di bawah ini ditetapkan secara eksplisit oleh Owner dan tercatat pada jejak
            audit.
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {data.agents.map((ag) => {
              const draft = agentDrafts[ag.id] ?? {
                status: ag.status,
                dataText: ag.dataPermissions.join('\n'),
                actionText: ag.actionPermissions.join('\n'),
              };
              const saving = savingAgentId === ag.id;
              return (
                <article
                  key={ag.id}
                  className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5 flex flex-col justify-between space-y-4"
                >
                  <div className="space-y-4">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-mono text-xs text-teal-400">{ag.code}</div>
                        <h3 className="text-base font-semibold text-slate-100">{ag.name}</h3>
                        <p className="text-xs text-slate-400">{ag.roleTitle}</p>
                      </div>
                      <StatusIndicator status={draft.status} />
                    </div>

                    <div>
                      <div className="text-xs font-medium text-slate-400">
                        Skills Jabatan (Tidak Memberi Izin Otomatis)
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-slate-300">
                        {ag.skills.join(' · ')}
                      </p>
                    </div>

                    <div>
                      <label
                        htmlFor={`agent-status-${ag.id}`}
                        className="block text-xs font-medium text-slate-300"
                      >
                        Status Operasional Agen
                      </label>
                      <select
                        id={`agent-status-${ag.id}`}
                        value={draft.status}
                        onChange={(e) =>
                          setAgentDrafts((prev) => ({
                            ...prev,
                            [ag.id]: { ...draft, status: e.target.value },
                          }))
                        }
                        className="mt-1 w-full rounded-lg border border-[#243E59] bg-[#07111C] px-3 py-2 text-xs text-slate-100 focus:border-teal-500 focus:outline-none"
                      >
                        <option value="Aktif">Aktif</option>
                        <option value="Dijeda">Dijeda</option>
                        <option value="Nonaktif">Nonaktif</option>
                      </select>
                    </div>

                    <div>
                      <label
                        htmlFor={`agent-data-${ag.id}`}
                        className="block text-xs font-medium text-slate-300"
                      >
                        Izin Sumber Data (1 baris per izin)
                      </label>
                      <textarea
                        id={`agent-data-${ag.id}`}
                        rows={3}
                        value={draft.dataText}
                        onChange={(e) =>
                          setAgentDrafts((prev) => ({
                            ...prev,
                            [ag.id]: { ...draft, dataText: e.target.value },
                          }))
                        }
                        className="mt-1 w-full rounded-lg border border-[#243E59] bg-[#07111C] px-3 py-2 text-xs text-slate-200 focus:border-teal-500 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor={`agent-action-${ag.id}`}
                        className="block text-xs font-medium text-slate-300"
                      >
                        Izin Tindakan (1 baris per izin)
                      </label>
                      <textarea
                        id={`agent-action-${ag.id}`}
                        rows={3}
                        value={draft.actionText}
                        onChange={(e) =>
                          setAgentDrafts((prev) => ({
                            ...prev,
                            [ag.id]: { ...draft, actionText: e.target.value },
                          }))
                        }
                        className="mt-1 w-full rounded-lg border border-[#243E59] bg-[#07111C] px-3 py-2 text-xs text-slate-200 focus:border-teal-500 focus:outline-none"
                      />
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleSaveAgent(ag.id)}
                    disabled={saving}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-teal-500/50 bg-teal-500/10 px-4 py-2 text-xs font-semibold text-teal-300 transition-colors hover:bg-teal-500 hover:text-slate-950 disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{saving ? 'Menyimpan...' : `Simpan Izin ${ag.name}`}</span>
                  </button>
                </article>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 4: Accessibility Preferences */}
      {activeTab === 'accessibility' && (
        <section className="max-w-2xl rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-6 space-y-4">
          <h2 className="text-base font-semibold text-slate-100">
            Preferensi Aksesibilitas Visual &amp; Gerakan
          </h2>
          <p className="text-xs leading-relaxed text-slate-400">
            Preferensi ini disimpan secara lokal di peramban Anda untuk kenyamanan membaca pada
            Live 2D/3D Office dan peta Neural Network.
          </p>

          <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-[#1C324A] bg-[#07111C]/70 p-4">
            <input
              type="checkbox"
              checked={reducedMotion}
              onChange={(e) =>
                onChangeAccessibility({ reducedMotion: e.target.checked, default2D })
              }
              className="mt-0.5 h-4 w-4 rounded border-[#243E59] bg-[#07111C] accent-teal-500"
            />
            <span className="text-xs">
              <span className="block text-sm font-semibold text-slate-100">
                Kurangi Gerakan (Reduced Motion)
              </span>
              <span className="mt-1 block text-slate-400">
                Menghentikan rotasi otomatis inti Neural Network dan memperlambat animasi pergerakan
                pada tampilan Live Office.
              </span>
            </span>
          </label>

          <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-[#1C324A] bg-[#07111C]/70 p-4">
            <input
              type="checkbox"
              checked={default2D}
              onChange={(e) =>
                onChangeAccessibility({ reducedMotion, default2D: e.target.checked })
              }
              className="mt-0.5 h-4 w-4 rounded border-[#243E59] bg-[#07111C] accent-teal-500"
            />
            <span className="text-xs">
              <span className="block text-sm font-semibold text-slate-100">
                Gunakan Tampilan 2D Sebagai Bawaan
              </span>
              <span className="mt-1 block text-slate-400">
                Membuka Live Office dan Neural Network langsung pada peta 2D beraksesibilitas tinggi
                (tetap dapat beralih ke 3D kapan saja).
              </span>
            </span>
          </label>
        </section>
      )}
    </div>
  );
}
