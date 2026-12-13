import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Bot,
  Building2,
  Check,
  CheckSquare,
  Download,
  FileText,
  FolderKanban,
  MessageSquare,
  Plus,
  Power,
  Send,
  Settings2,
  Shield,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { downloadCsv } from '../lib/csvExport.ts';
import { authFetch } from '../lib/firebase.ts';
import { realtimeClient } from '../lib/realtime-client.ts';
import {
  ACTIVE_PROJECT_STATUSES,
  ALL_ISSUE_STATUSES,
  ALL_PROJECT_STATUSES,
  ALL_TASK_STATUSES,
  OPEN_ISSUE_STATUSES,
  type CitationItem,
  type IssueStatus,
  type LiveOfficeActor,
  type OfficeBuildingOption,
  type ProjectStatus,
  type ProjectTaskItem,
  type SessionProfile,
  type StudioPreferences,
  type TaskStatus,
  type WhiteboardStats,
} from '../shared/types.ts';
import { LiveOfficeCanvas } from './LiveOfficeCanvas.tsx';
import {
  EmployeeFormModal,
  type EditableMemberRecord,
  type JobRoleOption,
} from './EmployeeFormModal.tsx';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  StaleDataBanner,
  StatusIndicator,
  formatShortTime,
} from './PageState.tsx';

export type OfficeTab = 'live' | 'members' | 'projects' | 'tasks' | 'issues' | 'documents' | 'agents';

interface OfficePusatPayload {
  office: {
    id: number;
    code: string;
    name: string;
    city: string;
    country: string;
    address: string;
  };
  buildings?: OfficeBuildingOption[];
  branches: Array<{
    id: number;
    branchCode: string;
    name: string;
    city: string;
    country: string;
    picName: string | null;
    status: string;
    activatedOfficeId?: number | null;
    createdByName: string;
    createdAt: string;
  }>;
  jobRoles: JobRoleOption[];
  liveActors: LiveOfficeActor[];
  members: EditableMemberRecord[];
  tasks?: ProjectTaskItem[];
  studioPreferences?: StudioPreferences;
  whiteboardStats?: WhiteboardStats;
  projects: Array<{
    id: number;
    code: string;
    name: string;
    summary: string;
    status: ProjectStatus;
    ownerName: string;
    blockerNote: string | null;
    outcomeSummary: string | null;
    departmentScope: string;
    targetDate: string;
    channelId: number | null;
    team: Array<{
      memberId: number;
      fullName: string;
      department: string;
      domainRole: string;
      authorityScope: string;
    }>;
    transitions: Array<{
      id: number;
      fromStatus: string;
      toStatus: string;
      reason: string;
      actorName: string;
      createdAt: string;
    }>;
    updatedAt: string;
  }>;
  issues: Array<{
    id: number;
    projectId: number;
    projectCode: string;
    projectName: string;
    code: string;
    title: string;
    description: string;
    severity: string;
    status: IssueStatus;
    assigneeName: string;
    reporterName: string;
    duplicateOfCode: string | null;
    resolutionSummary: string | null;
    transitions: Array<{
      id: number;
      fromStatus: string;
      toStatus: string;
      reason: string;
      actorName: string;
      createdAt: string;
    }>;
    updatedAt: string;
  }>;
  documents: Array<{
    id: number;
    code: string;
    title: string;
    category: string;
    summary: string;
    contentText: string;
    ownerName: string;
    accessLevel: string;
    versionLabel: string;
    projectCode: string | null;
    updatedAt: string;
  }>;
  agents: Array<{
    id: number;
    code: string;
    name: string;
    roleTitle: string;
    description: string;
    status: string;
    skills: string[];
    dataPermissions: string[];
    actionPermissions: string[];
    requiresOwnerApprovalFor: string[];
    canInvoke: boolean;
  }>;
  agentRuns: Array<{
    id: number;
    agentId: number;
    agentName: string;
    callerName: string;
    prompt: string;
    responseText: string;
    sources: CitationItem[];
    status: string;
    createdAt: string;
  }>;
  agentPackets: Array<{
    id: number;
    fromAgentId: number;
    toAgentId: number;
    fromAgentName: string;
    toAgentName: string;
    purpose: string;
    summary: string;
    requestDetail: string;
    permissionScope: string;
    approvalStatus: string;
    sources: CitationItem[];
    reviewedByName: string | null;
    createdAt: string;
  }>;
  agentApprovals: Array<{
    id: number;
    agentName: string;
    title: string;
    actionType: string;
    summary: string;
    requestedByName: string;
    status: string;
    decisionNote: string | null;
    reviewedByName: string | null;
    createdAt: string;
  }>;
  lastUpdatedAt: string;
}

export function OfficePusatView({
  session,
  initialTab = 'live',
  initialFilter,
  default2D = false,
  reducedMotion = false,
  onOpenChatChannel,
}: {
  session: SessionProfile;
  initialTab?: OfficeTab;
  initialFilter?: string;
  default2D?: boolean;
  reducedMotion?: boolean;
  onOpenChatChannel: (channelId: number | null) => void;
}) {
  const [tab, setTab] = useState<OfficeTab>(initialTab);
  const [data, setData] = useState<OfficePusatPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters
  const [projectFilter, setProjectFilter] = useState<'all' | 'active' | 'planned' | 'done'>(
    initialFilter === 'active' ? 'active' : 'all',
  );
  const [issueFilter, setIssueFilter] = useState<'all' | 'open' | 'closed'>(
    initialFilter === 'open' ? 'open' : 'all',
  );

  // Modals & forms
  const [showNewProject, setShowNewProject] = useState(false);
  const [newPrjName, setNewPrjName] = useState('');
  const [newPrjSummary, setNewPrjSummary] = useState('');
  const [newPrjDept, setNewPrjDept] = useState('Teknologi · Proyek · Admin');
  const [newPrjTarget, setNewPrjTarget] = useState('2027-01-30');
  const [newPrjStatus, setNewPrjStatus] = useState<ProjectStatus>('Berjalan');

  const [transitionProject, setTransitionProject] = useState<OfficePusatPayload['projects'][0] | null>(null);
  const [prjToStatus, setPrjToStatus] = useState<ProjectStatus>('Berjalan');
  const [prjReason, setPrjReason] = useState('');
  const [prjBlocker, setPrjBlocker] = useState('');
  const [prjOutcome, setPrjOutcome] = useState('');

  const [showNewIssue, setShowNewIssue] = useState(false);
  const [newIssPrjId, setNewIssPrjId] = useState<string>('');
  const [newIssTitle, setNewIssTitle] = useState('');
  const [newIssDesc, setNewIssDesc] = useState('');
  const [newIssSeverity, setNewIssSeverity] = useState('Sedang');

  const [transitionIssue, setTransitionIssue] = useState<OfficePusatPayload['issues'][0] | null>(null);
  const [issToStatus, setIssToStatus] = useState<IssueStatus>('Sedang ditangani');
  const [issReason, setIssReason] = useState('');
  const [issResolution, setIssResolution] = useState('');
  const [issDuplicateOf, setIssDuplicateOf] = useState<string>('');

  const [selectedDoc, setSelectedDoc] = useState<OfficePusatPayload['documents'][0] | null>(null);
  const [showNewDoc, setShowNewDoc] = useState(false);
  const [docTitle, setDocTitle] = useState('');
  const [docCategory, setDocCategory] = useState('Proyek');
  const [docSummary, setDocSummary] = useState('');
  const [docContent, setDocContent] = useState('');
  const [docAccess, setDocAccess] = useState('office_pusat');

  // Agent Console + Inter-Agent Packet
  const [selectedAgentId, setSelectedAgentId] = useState<number | null>(null);
  const [agentPrompt, setAgentPrompt] = useState('');
  const [agentBusy, setAgentBusy] = useState(false);
  const [showPacketForm, setShowPacketForm] = useState(false);
  const [pktFromId, setPktFromId] = useState<string>('');
  const [pktToId, setPktToId] = useState<string>('');
  const [pktPurpose, setPktPurpose] = useState('');
  const [pktSummary, setPktSummary] = useState('');
  const [pktDetail, setPktDetail] = useState('');
  const [pktScope, setPktScope] = useState('Hanya ringkasan terizin tanpa percakapan penuh');

  const [submitting, setSubmitting] = useState(false);
  const [employeeModalMode, setEmployeeModalMode] = useState<'create' | 'edit' | null>(null);
  const [editingMember, setEditingMember] = useState<EditableMemberRecord | null>(null);
  const [selectedOfficeId, setSelectedOfficeId] = useState<number | null>(null);
  const [activatingBranchId, setActivatingBranchId] = useState<number | null>(null);

  // Kanban Task modal & filters
  const [taskProjectFilter, setTaskProjectFilter] = useState<string>('all');
  const [showNewTask, setShowNewTask] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskDesc, setNewTaskDesc] = useState('');
  const [newTaskProjectId, setNewTaskProjectId] = useState<string>('');
  const [newTaskAssigneeId, setNewTaskAssigneeId] = useState<string>('');
  const [newTaskPriority, setNewTaskPriority] = useState<'Rendah' | 'Sedang' | 'Tinggi'>('Sedang');
  const [newTaskDueDate, setNewTaskDueDate] = useState('');

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    else setRefreshing(true);
    setError(null);
    try {
      const qs = selectedOfficeId ? `?officeId=${selectedOfficeId}` : '';
      const res = await authFetch(`/api/office-pusat${qs}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memuat data Office Pusat.');
      const payload = json as OfficePusatPayload;
      setData(payload);
      if (payload.agents.length > 0 && selectedAgentId === null) {
        setSelectedAgentId(payload.agents[0].id);
      }
      if (payload.projects.length > 0 && !newIssPrjId) {
        setNewIssPrjId(String(payload.projects[0].id));
      }
      if (payload.agents.length >= 2 && !pktFromId) {
        setPktFromId(String(payload.agents[0].id));
        setPktToId(String(payload.agents[1].id));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data Office Pusat.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [selectedOfficeId, selectedAgentId, newIssPrjId, pktFromId]);

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  useEffect(() => {
    return realtimeClient.subscribe((evt) => {
      if (
        evt.type === 'project:updated' ||
        evt.type === 'issue:updated' ||
        evt.type === 'task:updated' ||
        evt.type === 'agent:updated' ||
        evt.type === 'member:updated' ||
        evt.type === 'studio:updated' ||
        evt.type === 'branch:created' ||
        evt.type === 'branch:updated' ||
        evt.type === 'message:created' ||
        evt.type === 'autonomous:task_updated' ||
        evt.type === 'autonomous:handoff_updated' ||
        evt.type === 'autonomous:command_updated'
      ) {
        void loadData(true);
      }
    });
  }, [loadData]);

  const canPerm = (perm: string) =>
    session.effectiveMember.isOwner || session.effectiveMember.permissions.includes(perm as never);

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setNotice(null);
    try {
      const res = await authFetch('/api/projects', {
        method: 'POST',
        body: JSON.stringify({
          name: newPrjName,
          summary: newPrjSummary,
          status: newPrjStatus,
          departmentScope: newPrjDept,
          targetDate: newPrjTarget,
          createChannel: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal membuat proyek.');
      setShowNewProject(false);
      setNewPrjName('');
      setNewPrjSummary('');
      setNotice('Proyek baru dan kanal koordinasi Chat Grup berhasil dibuat.');
      await loadData(true);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal membuat proyek.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTransitionProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transitionProject) return;
    setSubmitting(true);
    setNotice(null);
    try {
      const res = await authFetch(`/api/projects/${transitionProject.id}/transition`, {
        method: 'POST',
        body: JSON.stringify({
          toStatus: prjToStatus,
          reason: prjReason,
          blockerNote: prjBlocker,
          outcomeSummary: prjOutcome,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal mengubah status proyek.');
      setTransitionProject(null);
      setPrjReason('');
      setPrjBlocker('');
      setPrjOutcome('');
      setNotice(`Status proyek ${transitionProject.code} diperbarui menjadi ${prjToStatus}.`);
      await loadData(true);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal memperbarui status proyek.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setNotice(null);
    try {
      const res = await authFetch('/api/issues', {
        method: 'POST',
        body: JSON.stringify({
          projectId: Number(newIssPrjId),
          title: newIssTitle,
          description: newIssDesc,
          severity: newIssSeverity,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal mencatat isu.');
      setShowNewIssue(false);
      setNewIssTitle('');
      setNewIssDesc('');
      setNotice('Isu proyek baru berhasil dicatat.');
      await loadData(true);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal mencatat isu.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTransitionIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transitionIssue) return;
    setSubmitting(true);
    setNotice(null);
    try {
      const res = await authFetch(`/api/issues/${transitionIssue.id}/transition`, {
        method: 'POST',
        body: JSON.stringify({
          toStatus: issToStatus,
          reason: issReason,
          resolutionSummary: issResolution,
          duplicateOfIssueId: issToStatus === 'Duplikat' ? Number(issDuplicateOf) : null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memperbarui status isu.');
      setTransitionIssue(null);
      setIssReason('');
      setIssResolution('');
      setIssDuplicateOf('');
      setNotice(
        json.generatedDraftId
          ? `Isu ${transitionIssue.code} diperbarui menjadi ${issToStatus} dan draf pembelajaran baru telah dikirim ke antrean Tinjauan Owner.`
          : `Isu ${transitionIssue.code} diperbarui menjadi ${issToStatus}.`,
      );
      await loadData(true);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal memperbarui status isu.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setNotice(null);
    try {
      const res = await authFetch('/api/documents', {
        method: 'POST',
        body: JSON.stringify({
          title: docTitle,
          category: docCategory,
          summary: docSummary,
          contentText: docContent,
          accessLevel: docAccess,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal menyimpan dokumen.');
      setShowNewDoc(false);
      setDocTitle('');
      setDocSummary('');
      setDocContent('');
      setNotice('Dokumen baru tersimpan dengan kontrol izin yang dipilih.');
      await loadData(true);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal menyimpan dokumen.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleInvokeAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAgentId || !agentPrompt.trim()) return;
    setAgentBusy(true);
    setNotice(null);
    try {
      const res = await authFetch(`/api/agents/${selectedAgentId}/invoke`, {
        method: 'POST',
        body: JSON.stringify({ prompt: agentPrompt.trim() }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memanggil Agen AI.');
      setAgentPrompt('');
      setNotice(
        json.approval
          ? 'Jawaban agen diterima dengan sitasi sumber. Tindakan berdampak menunggu Persetujuan Owner.'
          : 'Jawaban agen diterima dengan sitasi sumber berizin.',
      );
      await loadData(true);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal memanggil Agen AI.');
    } finally {
      setAgentBusy(false);
    }
  };

  const handleCreatePacket = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setNotice(null);
    try {
      const res = await authFetch('/api/agents/packets', {
        method: 'POST',
        body: JSON.stringify({
          fromAgentId: Number(pktFromId),
          toAgentId: Number(pktToId),
          purpose: pktPurpose,
          summary: pktSummary,
          requestDetail: pktDetail,
          permissionScope: pktScope,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal mengajukan paket lintas agen.');
      setShowPacketForm(false);
      setPktPurpose('');
      setPktSummary('');
      setPktDetail('');
      setNotice('Paket informasi terstruktur antar agen diajukan ke antrean Persetujuan Owner.');
      await loadData(true);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal mengajukan paket lintas agen.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleApprovalDecision = async (approvalId: number, decision: 'Disetujui' | 'Ditolak') => {
    setSubmitting(true);
    setNotice(null);
    try {
      const res = await authFetch(`/api/approvals/${approvalId}/decide`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          note:
            decision === 'Disetujui'
              ? 'Disetujui setelah pemeriksaan izin sumber dan batas dampak.'
              : 'Ditolak oleh Owner untuk melindungi ruang lingkup akses.',
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal menyimpan keputusan.');
      setNotice(`Keputusan persetujuan disimpan: ${decision}.`);
      await loadData(true);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal memproses keputusan.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveStudioPreferences = async (prefs: StudioPreferences) => {
    setNotice(null);
    const res = await authFetch('/api/studio/preferences', {
      method: 'PUT',
      body: JSON.stringify(prefs),
    });
    const json = await res.json();
    if (!res.ok) {
      setNotice(json.error || 'Gagal menyimpan tema studio 3D.');
      return;
    }
    setNotice(`Tema 3D Studio "${prefs.themePreset}" tersimpan permanen untuk ${data?.office.name ?? 'gedung aktif'}.`);
    await loadData(true);
  };

  const handleUpdateMemberStyle = async (
    memberId: number,
    patch: { deskSlot?: number; avatarStyle?: string },
  ) => {
    setNotice(null);
    const res = await authFetch(`/api/members/${memberId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    const json = await res.json();
    if (!res.ok) {
      setNotice(json.error || 'Gagal memperbarui meja atau tampilan karakter.');
      return;
    }
    setNotice('Tata letak meja / tampilan karakter 3D diperbarui.');
    await loadData(true);
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    setSubmitting(true);
    setNotice(null);
    try {
      const res = await authFetch('/api/tasks', {
        method: 'POST',
        body: JSON.stringify({
          officeId: data?.office.id,
          projectId: newTaskProjectId ? Number(newTaskProjectId) : null,
          title: newTaskTitle.trim(),
          description: newTaskDesc.trim(),
          assigneeMemberId: newTaskAssigneeId ? Number(newTaskAssigneeId) : null,
          priority: newTaskPriority,
          dueDate: newTaskDueDate || null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal membuat tugas baru.');
      setShowNewTask(false);
      setNewTaskTitle('');
      setNewTaskDesc('');
      setNewTaskDueDate('');
      setNotice(`Tugas ${json.task?.code ?? ''} berhasil ditambahkan ke Papan Kanban.`);
      await loadData(true);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal membuat tugas baru.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleMoveTaskStatus = async (task: ProjectTaskItem, nextStatus: TaskStatus) => {
    setNotice(null);
    try {
      const res = await authFetch(`/api/tasks/${task.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memperbarui status tugas.');
      setNotice(`Status tugas ${task.code} dipindahkan ke "${nextStatus}".`);
      await loadData(true);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal memperbarui status tugas.');
    }
  };

  const handleDeleteTask = async (task: ProjectTaskItem) => {
    setNotice(null);
    try {
      const res = await authFetch(`/api/tasks/${task.id}`, { method: 'DELETE' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal menghapus tugas.');
      setNotice(`Tugas ${task.code} telah dihapus dari Papan Kanban.`);
      await loadData(true);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal menghapus tugas.');
    }
  };

  const handleActivateBranch = async (branchId: number) => {
    setActivatingBranchId(branchId);
    setNotice(null);
    try {
      const res = await authFetch(`/api/branches/${branchId}/activate`, {
        method: 'PATCH',
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal mengaktifkan cabang.');
      setNotice(json.message || 'Operasional cabang berhasil diaktifkan!');
      if (json.office?.id) {
        setSelectedOfficeId(json.office.id);
      } else {
        await loadData(true);
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal mengaktifkan cabang.');
    } finally {
      setActivatingBranchId(null);
    }
  };

  const handleExportProjectsCsv = () => {
    if (!data) return;
    downloadCsv(
      `proyek-${data.office.code.toLowerCase()}.csv`,
      ['Kode', 'Nama Proyek', 'Status', 'Penanggung Jawab', 'Bidang', 'Target', 'Hambatan', 'Ringkasan'],
      data.projects.map((p) => [
        p.code,
        p.name,
        p.status,
        p.ownerName,
        p.departmentScope,
        p.targetDate,
        p.blockerNote ?? '',
        p.summary,
      ]),
    );
  };

  const handleExportTasksCsv = () => {
    if (!data) return;
    const tasks = data.tasks ?? [];
    downloadCsv(
      `kanban-tugas-${data.office.code.toLowerCase()}.csv`,
      ['Kode', 'Judul Tugas', 'Status', 'Prioritas', 'Proyek', 'Penanggung Jawab', 'Bidang', 'Tenggat', 'Deskripsi'],
      tasks.map((t) => [
        t.code,
        t.title,
        t.status,
        t.priority,
        t.projectCode ?? 'Umum',
        t.assigneeName,
        t.department,
        t.dueDate ?? '',
        t.description,
      ]),
    );
  };

  if (loading && !data) return <LoadingState label="Memuat operasional Office Pusat..." />;
  if (error && !data) return <ErrorState message={error} onRetry={() => void loadData(false)} />;
  if (!data) return null;

  const filteredProjects = data.projects.filter((p) => {
    if (projectFilter === 'active') return ACTIVE_PROJECT_STATUSES.includes(p.status);
    if (projectFilter === 'planned') return p.status === 'Direncanakan' || p.status === 'Draft';
    if (projectFilter === 'done') return p.status === 'Selesai' || p.status === 'Diarsipkan';
    return true;
  });

  const filteredIssues = data.issues.filter((i) => {
    if (issueFilter === 'open') return OPEN_ISSUE_STATUSES.includes(i.status);
    if (issueFilter === 'closed') return i.status === 'Ditutup' || i.status === 'Duplikat';
    return true;
  });

  const selectedAgent = data.agents.find((a) => a.id === selectedAgentId) ?? data.agents[0];

  return (
    <div className="space-y-6">
      {/* Header & Office Unit Info */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-xs font-medium text-teal-400">
            {data.office.code} · {data.office.city}, {data.office.country}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-50">
            {data.office.name}
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Live 2D/3D Office AI, direktori karyawan &amp; jabatan, proyek, isu, dokumen berizin, dan
            agen AI spesialis.
          </p>
        </div>

        {/* Segmented Sub-Navigation */}
        <div
          className="flex flex-wrap items-center gap-1 rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-1"
          role="tablist"
          aria-label="Bagian Office Pusat"
        >
          {(
            [
              { id: 'live', label: 'Live 2D/3D Office', icon: Building2 },
              { id: 'members', label: `Karyawan (${data.members.length})`, icon: Users },
              { id: 'projects', label: `Proyek (${data.projects.length})`, icon: FolderKanban },
              { id: 'tasks', label: `Kanban (${(data.tasks ?? []).length})`, icon: CheckSquare },
              { id: 'issues', label: `Isu (${data.issues.length})`, icon: AlertCircle },
              { id: 'documents', label: `Dokumen (${data.documents.length})`, icon: FileText },
              { id: 'agents', label: `Agen AI (${data.agents.length})`, icon: Bot },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  active ? 'bg-teal-500 text-slate-950' : 'text-slate-300 hover:text-slate-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <StaleDataBanner
        lastUpdatedAt={data.lastUpdatedAt}
        onRefresh={() => void loadData(true)}
        refreshing={refreshing}
      />

      {notice && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-teal-500/35 bg-teal-500/10 px-4 py-2.5 text-xs text-teal-200">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Tutup pemberitahuan">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* TAB 1: LIVE 2D/3D OFFICE AI */}
      {tab === 'live' && (
        <div className="space-y-6">
          <LiveOfficeCanvas
            actors={data.liveActors}
            default2D={default2D}
            reducedMotion={reducedMotion}
            isOwner={session.effectiveMember.isOwner}
            canWriteChat={canPerm('chat:write')}
            currentMemberId={session.effectiveMember.id}
            officeCity={data.office.city}
            whiteboardStats={data.whiteboardStats}
            agentPackets={data.agentPackets}
            studioPreferences={data.studioPreferences}
            buildings={data.buildings ?? []}
            activeOfficeId={data.office.id}
            onSelectOffice={(officeId) => setSelectedOfficeId(officeId)}
            onSaveStudioPreferences={handleSaveStudioPreferences}
            onUpdateMemberStyle={handleUpdateMemberStyle}
            onOpenChatChannel={(chId) => onOpenChatChannel(chId)}
            onAddEmployee={() => {
              setEditingMember(null);
              setEmployeeModalMode('create');
            }}
            onManageEmployee={(memberId) => {
              const found = data.members.find((m) => m.id === memberId) ?? null;
              if (found) {
                setEditingMember(found);
                setEmployeeModalMode('edit');
              }
            }}
          />

          {/* Organization Units Summary: Multi-Branch Buildings + Planned Branches */}
          <section className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1C324A] pb-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  Jaringan Gedung &amp; Cabang Operasional
                </h2>
                <p className="text-xs text-slate-400">
                  Beralih langsung antar gedung aktif (Office Pusat &amp; Cabang) atau aktifkan cabang baru sebagai studio 3D operasional.
                </p>
              </div>
              <span className="font-mono text-xs text-slate-400">
                {(data.buildings ?? []).length || 1} Gedung Aktif · {data.branches.filter((b) => b.status !== 'Aktif').length} Direncanakan
              </span>
            </div>
            <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
              {(data.buildings ?? []).map((bldg) => {
                const isCurrent = bldg.id === data.office.id;
                return (
                  <div
                    key={`bldg-${bldg.id}`}
                    className={`rounded-lg border p-4 transition-colors ${
                      isCurrent
                        ? 'border-teal-500/60 bg-[#0A1E2B]'
                        : 'border-[#1C324A] bg-[#07111C]'
                    }`}
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono text-teal-400">{bldg.code}</span>
                      <StatusIndicator status={isCurrent ? 'Sedang Dibuka' : 'Aktif'} />
                    </div>
                    <div className="mt-1.5 text-sm font-semibold text-slate-100">{bldg.name}</div>
                    <p className="mt-1 text-xs text-slate-400">
                      {bldg.city}, {bldg.country} · {bldg.memberCount} anggota · {bldg.projectCount} proyek
                    </p>
                    {!isCurrent && (
                      <button
                        type="button"
                        onClick={() => setSelectedOfficeId(bldg.id)}
                        className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-teal-500/40 bg-teal-500/10 px-2.5 py-1 text-[11px] font-medium text-teal-300 hover:bg-teal-500/20"
                      >
                        <Building2 className="h-3 w-3" />
                        <span>Masuk Studio Gedung Ini</span>
                      </button>
                    )}
                  </div>
                );
              })}

              {data.branches
                .filter((br) => br.status !== 'Aktif')
                .map((br) => (
                  <div key={br.id} className="rounded-lg border border-[#1C324A] bg-[#07111C] p-4">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono text-slate-400">{br.branchCode}</span>
                      <StatusIndicator status={br.status} />
                    </div>
                    <div className="mt-1.5 text-sm font-semibold text-slate-100">{br.name}</div>
                    <p className="mt-1 text-xs text-slate-400">
                      {br.city}, {br.country}
                      {br.picName ? ` · PJ: ${br.picName}` : ''}
                    </p>
                    {session.effectiveMember.isOwner && (
                      <button
                        type="button"
                        disabled={activatingBranchId === br.id}
                        onClick={() => void handleActivateBranch(br.id)}
                        className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-teal-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-teal-400 disabled:opacity-50"
                      >
                        <Power className="h-3 w-3" />
                        <span>
                          {activatingBranchId === br.id ? 'Mengaktifkan...' : 'Aktifkan Operasional Cabang'}
                        </span>
                      </button>
                    )}
                  </div>
                ))}
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: KARYAWAN & JABATAN (Zero employee ranking/scoring) */}
      {tab === 'members' && (
        <section className="space-y-4">
          <div className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1C324A] pb-3.5">
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  Karyawan, Jabatan, Skills &amp; Agen AI Khusus
                </h2>
                <p className="text-xs text-slate-400">
                  Kelola daftar karyawan Office Pusat beserta jabatan, kompetensi, meja kerja 3D,
                  dan agen AI khusus—tanpa skor atau pemeringkatan karyawan.
                </p>
              </div>
              <div className="flex items-center gap-3">
                <span className="font-mono text-xs text-slate-400 tabular-nums">
                  {data.members.length} anggota terdaftar
                </span>
                {session.effectiveMember.isOwner && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingMember(null);
                      setEmployeeModalMode('create');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-400 whitespace-nowrap"
                  >
                    <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Tambah Karyawan</span>
                  </button>
                )}
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {data.members.map((m) => (
                <div
                  key={m.id}
                  className="flex flex-col justify-between rounded-lg border border-[#1C324A] bg-[#07111C] p-4"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium" style={{ color: m.accentColor }}>
                        {m.department}
                      </span>
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                        {m.isOwner ? 'Ruang Owner' : `Meja #${m.deskSlot ?? m.id}`}
                      </span>
                    </div>
                    <h3 className="mt-1.5 text-sm font-semibold text-slate-100">{m.fullName}</h3>
                    <p className="text-xs text-slate-300">{m.jobRoleName}</p>
                    <p className="mt-1 font-mono text-[11px] text-slate-500">{m.email}</p>

                    <div className="mt-3 border-t border-[#1C324A] pt-2.5 text-xs text-slate-400">
                      <span className="font-medium text-slate-300">Skills: </span>
                      {m.skills.length > 0 ? m.skills.join(' · ') : 'Belum ditambahkan'}
                    </div>

                    <div className="mt-2 flex items-center gap-1.5 text-xs">
                      <Bot className="h-3.5 w-3.5 shrink-0 text-teal-400" aria-hidden="true" />
                      <span className="text-slate-400">Agen Khusus: </span>
                      <span className="truncate font-medium text-teal-300">
                        {m.assignedAgentName ?? 'Belum ada'}
                      </span>
                    </div>
                  </div>

                  <div className="mt-3 flex items-center justify-between gap-2 border-t border-[#1C324A] pt-3 text-xs">
                    <span className="text-slate-400">
                      {m.isOwner ? 'Akses Penuh Owner' : `${m.permissions.length} izin aktif`}
                    </span>
                    {session.effectiveMember.isOwner && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingMember(m);
                          setEmployeeModalMode('edit');
                        }}
                        className="inline-flex items-center gap-1.5 rounded-md border border-[#243E59] bg-[#122436] px-2.5 py-1 text-xs font-medium text-slate-200 transition-colors hover:border-teal-500/60 hover:text-teal-300"
                      >
                        <Settings2 className="h-3 w-3" aria-hidden="true" />
                        <span>Kelola</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* TAB 3: PROYEK */}
      {tab === 'projects' && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-lg border border-[#1C324A] bg-[#0D1B2A] p-1">
              {(
                [
                  { id: 'all', label: 'Semua' },
                  { id: 'active', label: 'Aktif (Berjalan/Terhambat/Ditinjau)' },
                  { id: 'planned', label: 'Direncanakan & Draft' },
                  { id: 'done', label: 'Selesai & Arsip' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setProjectFilter(f.id)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    projectFilter === f.id ? 'bg-teal-500 text-slate-950' : 'text-slate-300 hover:text-slate-100'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleExportProjectsCsv}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#274563] bg-[#0D1B2A] px-3 py-2 text-xs font-medium text-slate-200 hover:border-teal-500/60 hover:text-teal-300 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Ekspor Proyek CSV</span>
              </button>
              {canPerm('projects:write') && (
                <button
                  type="button"
                  onClick={() => setShowNewProject(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-400 whitespace-nowrap"
                >
                  <Plus className="h-4 w-4" />
                  <span>Buat Proyek &amp; Kanal Chat</span>
                </button>
              )}
            </div>
          </div>

          {filteredProjects.length === 0 ? (
            <EmptyState
              title="Tidak ada proyek pada filter ini"
              description="Belum ada proyek berizin yang cocok dengan filter status terpilih."
            />
          ) : (
            <div className="space-y-4">
              {filteredProjects.map((prj) => (
                <div key={prj.id} className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5">
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                        <span className="font-mono text-teal-400">{prj.code}</span>
                        <span aria-hidden="true">·</span>
                        <span>{prj.departmentScope}</span>
                        <span aria-hidden="true">·</span>
                        <span>PJ: {prj.ownerName}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">Target {prj.targetDate}</span>
                      </div>
                      <h3 className="mt-1.5 text-base font-semibold text-slate-100">{prj.name}</h3>
                      <p className="mt-1 text-sm text-slate-300">{prj.summary}</p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <StatusIndicator status={prj.status} />
                      {prj.channelId && (
                        <button
                          type="button"
                          onClick={() => onOpenChatChannel(prj.channelId)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#274563] bg-[#122436] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-teal-500/60 hover:text-teal-300 whitespace-nowrap"
                        >
                          <MessageSquare className="h-3.5 w-3.5" />
                          <span>Chat Proyek</span>
                        </button>
                      )}
                      {canPerm('projects:write') && (
                        <button
                          type="button"
                          onClick={() => {
                            setTransitionProject(prj);
                            setPrjToStatus(prj.status);
                            setPrjBlocker(prj.blockerNote ?? '');
                            setPrjOutcome(prj.outcomeSummary ?? '');
                          }}
                          className="rounded-lg border border-teal-500/40 bg-teal-500/10 px-3 py-1.5 text-xs font-medium text-teal-300 hover:bg-teal-500/20 whitespace-nowrap"
                        >
                          Ubah Status
                        </button>
                      )}
                    </div>
                  </div>

                  {prj.blockerNote && (
                    <div className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/5 px-3.5 py-2.5 text-xs text-rose-200">
                      <span className="font-semibold">Keterangan Hambatan: </span>
                      {prj.blockerNote}
                    </div>
                  )}

                  {prj.outcomeSummary && (
                    <div className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3.5 py-2.5 text-xs text-emerald-200">
                      <span className="font-semibold">Ringkasan Hasil Akhir: </span>
                      {prj.outcomeSummary}
                    </div>
                  )}

                  {prj.team.length > 0 && (
                    <div className="mt-4 border-t border-[#1C324A] pt-3">
                      <div className="text-xs font-semibold text-slate-300">
                        Pembagian Bidang &amp; Wewenang Tim
                      </div>
                      <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                        {prj.team.map((tm) => (
                          <div key={`${prj.id}-${tm.memberId}`} className="rounded-lg border border-[#1C324A] bg-[#07111C] p-2.5 text-xs">
                            <div className="font-medium text-slate-100">{tm.fullName}</div>
                            <div className="text-teal-400">{tm.domainRole}</div>
                            <div className="mt-1 text-[11px] text-slate-400">{tm.authorityScope}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {prj.transitions.length > 0 && (
                    <div className="mt-3 border-t border-[#1C324A] pt-3 text-xs text-slate-400">
                      Riwayat transisi terbaru: {prj.transitions[0].fromStatus} → {prj.transitions[0].toStatus} oleh{' '}
                      {prj.transitions[0].actorName} ({formatShortTime(prj.transitions[0].createdAt)}) — &ldquo;
                      {prj.transitions[0].reason}&rdquo;
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB 3B: PAPAN TUGAS KANBAN TERHUBUNG KE CHAT GRUP */}
      {tab === 'tasks' && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={taskProjectFilter}
                onChange={(e) => setTaskProjectFilter(e.target.value)}
                aria-label="Filter proyek Kanban"
                className="rounded-lg border border-[#1C324A] bg-[#0D1B2A] px-3 py-2 text-xs text-slate-100"
              >
                <option value="all">Semua Proyek &amp; Tugas Umum</option>
                {data.projects.map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.code} — {p.name}
                  </option>
                ))}
              </select>
              <span className="font-mono text-xs text-slate-400">
                {(data.tasks ?? []).length} tugas tercatat
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleExportTasksCsv}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#274563] bg-[#0D1B2A] px-3 py-2 text-xs font-medium text-slate-200 hover:border-teal-500/60 hover:text-teal-300 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Ekspor Kanban CSV</span>
              </button>
              {(canPerm('projects:write') || canPerm('issues:write') || canPerm('chat:write')) && (
                <button
                  type="button"
                  onClick={() => setShowNewTask(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-400 whitespace-nowrap"
                >
                  <Plus className="h-4 w-4" />
                  <span>Tambah Tugas</span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
            {ALL_TASK_STATUSES.map((colStatus, colIndex) => {
              const colTasks = (data.tasks ?? []).filter((t) => {
                if (t.status !== colStatus) return false;
                if (taskProjectFilter !== 'all' && String(t.projectId ?? '') !== taskProjectFilter) {
                  return false;
                }
                return true;
              });
              const accentClass =
                colStatus === 'Baru'
                  ? 'border-t-slate-400'
                  : colStatus === 'Dikerjakan'
                    ? 'border-t-sky-400'
                    : colStatus === 'Ditinjau'
                      ? 'border-t-amber-400'
                      : 'border-t-emerald-400';

              return (
                <div
                  key={colStatus}
                  className={`flex flex-col rounded-xl border border-[#1C324A] border-t-2 ${accentClass} bg-[#0D1B2A] p-3.5`}
                >
                  <div className="flex items-center justify-between border-b border-[#1C324A] pb-2.5">
                    <h3 className="text-xs font-semibold text-slate-100">{colStatus}</h3>
                    <span className="font-mono text-[11px] tabular-nums text-slate-400">
                      {colTasks.length}
                    </span>
                  </div>

                  <div className="mt-3 flex-1 space-y-2.5">
                    {colTasks.length === 0 ? (
                      <p className="py-6 text-center text-[11px] text-slate-500">
                        Belum ada tugas di kolom {colStatus}.
                      </p>
                    ) : (
                      colTasks.map((task) => {
                        const prevStatus = colIndex > 0 ? ALL_TASK_STATUSES[colIndex - 1] : null;
                        const nextStatus =
                          colIndex < ALL_TASK_STATUSES.length - 1
                            ? ALL_TASK_STATUSES[colIndex + 1]
                            : null;
                        const priorityTone =
                          task.priority === 'Tinggi'
                            ? 'text-rose-300'
                            : task.priority === 'Rendah'
                              ? 'text-slate-400'
                              : 'text-amber-300';

                        return (
                          <div
                            key={task.id}
                            className="rounded-lg border border-[#1C324A] bg-[#07111C] p-3 text-xs"
                          >
                            <div className="flex items-center justify-between gap-2 text-[10px]">
                              <span className="inline-flex items-center gap-1.5 font-mono text-teal-400">
                                <span>
                                  {task.code}
                                  {task.projectCode ? ` · ${task.projectCode}` : ''}
                                </span>
                                {task.autonomousTaskId && (
                                  <span className="inline-flex items-center gap-0.5 rounded border border-teal-500/40 bg-teal-500/10 px-1 py-0.2 text-[9px] font-semibold text-teal-300">
                                    <Bot className="h-2.5 w-2.5" aria-hidden="true" />
                                    AI
                                  </span>
                                )}
                              </span>
                              <span className={`font-medium ${priorityTone}`}>{task.priority}</span>
                            </div>
                            <h4 className="mt-1.5 text-xs font-semibold leading-snug text-slate-100">
                              {task.title}
                            </h4>
                            {task.description && (
                              <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-slate-400">
                                {task.description}
                              </p>
                            )}
                            <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[10px] text-slate-400">
                              <span>
                                {task.assignedAgentName
                                  ? `Agen AI: ${task.assignedAgentName}`
                                  : `PJ: ${task.assigneeName}`}
                              </span>
                              {task.dueDate && (
                                <span className="font-mono tabular-nums text-slate-500">
                                  {task.dueDate}
                                </span>
                              )}
                            </div>

                            <div className="mt-2.5 flex items-center justify-between gap-1 border-t border-[#1C324A] pt-2">
                              <div className="flex items-center gap-1">
                                {prevStatus && (
                                  <button
                                    type="button"
                                    onClick={() => void handleMoveTaskStatus(task, prevStatus)}
                                    title={`Pindahkan ke ${prevStatus}`}
                                    className="inline-flex items-center gap-0.5 rounded border border-[#243E59] bg-[#122436] px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-teal-500/60 hover:text-teal-300"
                                  >
                                    <ArrowLeft className="h-3 w-3" />
                                    <span>{prevStatus}</span>
                                  </button>
                                )}
                                {nextStatus && (
                                  <button
                                    type="button"
                                    onClick={() => void handleMoveTaskStatus(task, nextStatus)}
                                    title={`Pindahkan ke ${nextStatus}`}
                                    className="inline-flex items-center gap-0.5 rounded border border-teal-500/40 bg-teal-500/10 px-1.5 py-0.5 text-[10px] font-medium text-teal-300 hover:bg-teal-500/20"
                                  >
                                    <span>{nextStatus}</span>
                                    <ArrowRight className="h-3 w-3" />
                                  </button>
                                )}
                              </div>

                              {(session.effectiveMember.isOwner || canPerm('projects:write')) && (
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteTask(task)}
                                  title="Hapus tugas"
                                  aria-label={`Hapus tugas ${task.code}`}
                                  className="rounded p-1 text-slate-500 hover:text-rose-400"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* TAB 4: ISU */}
      {tab === 'issues' && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-lg border border-[#1C324A] bg-[#0D1B2A] p-1">
              {(
                [
                  { id: 'all', label: 'Semua Isu' },
                  { id: 'open', label: 'Terbuka (4 Status)' },
                  { id: 'closed', label: 'Ditutup & Duplikat' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setIssueFilter(f.id)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    issueFilter === f.id ? 'bg-teal-500 text-slate-950' : 'text-slate-300 hover:text-slate-100'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {canPerm('issues:write') && data.projects.length > 0 && (
              <button
                type="button"
                onClick={() => setShowNewIssue(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-400 whitespace-nowrap"
              >
                <Plus className="h-4 w-4" />
                <span>Catat Isu Proyek</span>
              </button>
            )}
          </div>

          {filteredIssues.length === 0 ? (
            <EmptyState
              title="Tidak ada isu pada filter ini"
              description="Belum ada catatan isu yang cocok dengan filter status terpilih."
            />
          ) : (
            <div className="space-y-3">
              {filteredIssues.map((iss) => (
                <div key={iss.id} className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                        <span className="font-mono text-teal-400">{iss.code}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">{iss.projectCode}</span>
                        <span aria-hidden="true">·</span>
                        <span>Prioritas {iss.severity}</span>
                        <span aria-hidden="true">·</span>
                        <span>Penanggung jawab: {iss.assigneeName}</span>
                        {iss.duplicateOfCode && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-amber-300">Duplikat dari {iss.duplicateOfCode}</span>
                          </>
                        )}
                      </div>
                      <h3 className="mt-1.5 text-sm font-semibold text-slate-100">{iss.title}</h3>
                      <p className="mt-1 text-xs leading-relaxed text-slate-300">{iss.description}</p>
                      {iss.resolutionSummary && (
                        <p className="mt-2 rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-3 py-2 text-xs text-emerald-200">
                          <span className="font-semibold">Penyelesaian: </span>
                          {iss.resolutionSummary}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <StatusIndicator status={iss.status} />
                      {canPerm('issues:write') && (
                        <button
                          type="button"
                          onClick={() => {
                            setTransitionIssue(iss);
                            setIssToStatus(iss.status);
                            setIssResolution(iss.resolutionSummary ?? '');
                          }}
                          className="rounded-lg border border-teal-500/40 bg-teal-500/10 px-3 py-1.5 text-xs font-medium text-teal-300 hover:bg-teal-500/20 whitespace-nowrap"
                        >
                          Perbarui Status
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB 5: DOKUMEN */}
      {tab === 'documents' && (
        <section className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-slate-400">
              Menampilkan dokumen yang sesuai izin peran aktif Anda (deny-by-default).
            </p>
            {canPerm('documents:write') && (
              <button
                type="button"
                onClick={() => setShowNewDoc(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-400 whitespace-nowrap"
              >
                <Plus className="h-4 w-4" />
                <span>Tambah Dokumen</span>
              </button>
            )}
          </div>

          {data.documents.length === 0 ? (
            <EmptyState
              title="Belum ada dokumen berizin"
              description="Tidak ada dokumen yang tersedia untuk tingkat akses peran aktif Anda."
            />
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {data.documents.map((doc) => (
                <div key={doc.id} className="flex flex-col justify-between rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5">
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                      <span className="font-mono text-teal-400">
                        {doc.code} · {doc.versionLabel}
                      </span>
                      <span>
                        {doc.category} · Akses: {doc.accessLevel}
                      </span>
                    </div>
                    <h3 className="mt-1.5 text-sm font-semibold text-slate-100">{doc.title}</h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-300">{doc.summary}</p>
                  </div>

                  <div className="mt-4 flex items-center justify-between border-t border-[#1C324A] pt-3 text-xs text-slate-400">
                    <span>Pemilik: {doc.ownerName}</span>
                    <button
                      type="button"
                      onClick={() => setSelectedDoc(doc)}
                      className="font-medium text-teal-400 hover:text-teal-300"
                    >
                      Baca Isi Dokumen
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB 6: AGEN AI SPESIALIS, PAKET TERSTRUKTUR & PERSETUJUAN OWNER */}
      {tab === 'agents' && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          {/* Left 7 Cols: Specialist Agents + Interactive Gemini Console */}
          <div className="space-y-5 xl:col-span-7">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {data.agents.map((ag) => {
                const active = selectedAgent?.id === ag.id;
                return (
                  <button
                    key={ag.id}
                    type="button"
                    onClick={() => setSelectedAgentId(ag.id)}
                    className={`rounded-xl border p-4 text-left transition-colors ${
                      active
                        ? 'border-teal-500 bg-[#122436]'
                        : 'border-[#1C324A] bg-[#0D1B2A] hover:border-[#2C4D6E]'
                    }`}
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono text-teal-400">{ag.code}</span>
                      <StatusIndicator status={ag.status} />
                    </div>
                    <div className="mt-2 text-sm font-semibold text-slate-100">{ag.name}</div>
                    <p className="mt-1 line-clamp-2 text-xs text-slate-400">{ag.roleTitle}</p>
                  </button>
                );
              })}
            </div>

            {selectedAgent && (
              <div className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5">
                <div className="border-b border-[#1C324A] pb-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-base font-semibold text-slate-100">
                      {selectedAgent.name} — {selectedAgent.roleTitle}
                    </h2>
                    <span className="font-mono text-xs text-teal-400">{selectedAgent.code}</span>
                  </div>
                  <p className="mt-1 text-xs text-slate-300">{selectedAgent.description}</p>

                  {/* Explicit Separation: Skills vs Data/Action Permissions */}
                  <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div className="rounded-lg border border-[#1C324A] bg-[#07111C] p-3">
                      <div className="text-xs font-semibold text-teal-300">
                        Skills &amp; Tanggung Jawab Jabatan
                      </div>
                      <p className="mt-1 text-xs text-slate-300">{selectedAgent.skills.join(' · ')}</p>
                    </div>
                    <div className="rounded-lg border border-[#1C324A] bg-[#07111C] p-3">
                      <div className="flex items-center gap-1 text-xs font-semibold text-amber-300">
                        <Shield className="h-3.5 w-3.5" />
                        <span>Izin Data &amp; Tindakan (Ditetapkan Owner)</span>
                      </div>
                      <p className="mt-1 text-xs text-slate-400">
                        {selectedAgent.dataPermissions.join(' · ')}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Invoke Agent Form */}
                <form onSubmit={handleInvokeAgent} className="mt-4 space-y-3">
                  <label htmlFor="agent-prompt" className="block text-xs font-medium text-slate-300">
                    Kirim Pertanyaan / Permintaan ke {selectedAgent.name}
                  </label>
                  <textarea
                    id="agent-prompt"
                    rows={3}
                    value={agentPrompt}
                    onChange={(e) => setAgentPrompt(e.target.value)}
                    disabled={!selectedAgent.canInvoke || agentBusy}
                    placeholder={
                      selectedAgent.canInvoke
                        ? `Contoh: Ringkas hambatan proyek aktif atau rujukan dokumen resmi sesuai izin ${selectedAgent.name}...`
                        : `Peran aktif Anda tidak memiliki izin memanggil ${selectedAgent.name}.`
                    }
                    className="w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 disabled:opacity-60"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-slate-400">
                      Jawaban menggunakan konteks sumber berizin dan menyertakan sitasi eksplisit.
                    </span>
                    <button
                      type="submit"
                      disabled={!selectedAgent.canInvoke || agentBusy || !agentPrompt.trim()}
                      className="inline-flex items-center gap-2 rounded-lg bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-400 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>{agentBusy ? 'Memproses dengan Sumber...' : `Panggil ${selectedAgent.name}`}</span>
                    </button>
                  </div>
                </form>

                {/* Recent Agent Runs */}
                <div className="mt-6 border-t border-[#1C324A] pt-4">
                  <h3 className="text-xs font-semibold text-slate-300">Riwayat Pemanggilan &amp; Sumber</h3>
                  {data.agentRuns.length === 0 ? (
                    <p className="mt-2 text-xs text-slate-400">Belum ada pemanggilan agen tercatat.</p>
                  ) : (
                    <div className="mt-3 space-y-3">
                      {data.agentRuns.slice(0, 6).map((run) => (
                        <div key={run.id} className="rounded-lg border border-[#1C324A] bg-[#07111C] p-3.5">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                            <span>
                              <span className="font-medium text-teal-400">{run.agentName}</span> · Pemanggil:{' '}
                              {run.callerName}
                            </span>
                            <div className="flex items-center gap-2">
                              <StatusIndicator status={run.status} />
                              <span className="font-mono tabular-nums">{formatShortTime(run.createdAt)}</span>
                            </div>
                          </div>
                          <p className="mt-1.5 text-xs font-medium text-slate-200">
                            Permintaan: {run.prompt}
                          </p>
                          <p className="mt-2 whitespace-pre-line text-xs leading-relaxed text-slate-300">
                            {run.responseText}
                          </p>
                          {run.sources.length > 0 && (
                            <div className="mt-2.5 border-t border-[#1C324A] pt-2 text-[11px] text-slate-400">
                              <span className="font-medium text-slate-300">Sumber digunakan: </span>
                              {run.sources.map((s, idx) => (
                                <span key={`${run.id}-${idx}`}>
                                  {idx > 0 ? ' · ' : ''}
                                  <span className="font-mono text-teal-400">{s.code ?? s.sourceType}</span> {s.title}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Right 5 Cols: Owner Approval Queue + Structured Inter-Agent Packets */}
          <div className="space-y-5 xl:col-span-5">
            {/* Approval Queue */}
            <section className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5">
              <div className="border-b border-[#1C324A] pb-3">
                <h2 className="text-sm font-semibold text-slate-100">Antrean Persetujuan Owner</h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Tindakan berdampak dan pertukaran paket lintas agen wajib disetujui Owner.
                </p>
              </div>
              {data.agentApprovals.length === 0 ? (
                <p className="py-4 text-xs text-slate-400">
                  Tidak ada antrean persetujuan yang dapat diakses peran aktif Anda.
                </p>
              ) : (
                <div className="mt-3 space-y-3">
                  {data.agentApprovals.map((ap) => (
                    <div key={ap.id} className="rounded-lg border border-[#1C324A] bg-[#07111C] p-3.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-teal-400">{ap.actionType}</span>
                        <StatusIndicator status={ap.status} />
                      </div>
                      <p className="mt-1.5 text-xs font-semibold text-slate-100">{ap.title}</p>
                      <p className="mt-1 text-xs text-slate-300">{ap.summary}</p>
                      <p className="mt-1.5 text-[11px] text-slate-400">
                        Diajukan oleh {ap.requestedByName} · {formatShortTime(ap.createdAt)}
                      </p>
                      {ap.status === 'Menunggu' && canPerm('agents:approve') && (
                        <div className="mt-3 flex items-center gap-2">
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => void handleApprovalDecision(ap.id, 'Disetujui')}
                            className="inline-flex items-center gap-1 rounded-lg bg-teal-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-teal-400"
                          >
                            <Check className="h-3.5 w-3.5" />
                            <span>Setujui</span>
                          </button>
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => void handleApprovalDecision(ap.id, 'Ditolak')}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
                          >
                            <X className="h-3.5 w-3.5" />
                            <span>Tolak</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Structured Inter-Agent Packets */}
            <section className="rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5">
              <div className="flex items-center justify-between gap-2 border-b border-[#1C324A] pb-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-100">
                    Paket Kolaborasi Lintas Agen
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Agen bertukar paket terstruktur berizin, bukan membuka riwayat percakapan penuh.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowPacketForm(true)}
                  className="rounded-lg border border-[#274563] bg-[#122436] px-2.5 py-1.5 text-xs font-medium text-teal-300 hover:border-teal-500/60 whitespace-nowrap"
                >
                  Ajukan Paket
                </button>
              </div>
              <div className="mt-3 space-y-3">
                {data.agentPackets.map((pkt) => (
                  <div key={pkt.id} className="rounded-lg border border-[#1C324A] bg-[#07111C] p-3.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-teal-400">
                        {pkt.fromAgentName} → {pkt.toAgentName}
                      </span>
                      <StatusIndicator status={pkt.approvalStatus} />
                    </div>
                    <p className="mt-1.5 font-medium text-slate-100">{pkt.purpose}</p>
                    <p className="mt-1 text-slate-300">{pkt.summary}</p>
                    <p className="mt-1.5 text-[11px] text-slate-400">
                      Batas Izin: {pkt.permissionScope}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* MODAL: Create New Project */}
      {showNewProject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
          <form
            onSubmit={handleCreateProject}
            className="w-full max-w-lg space-y-4 rounded-xl border border-[#274563] bg-[#0D1B2A] p-6"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-100">Buat Proyek &amp; Kanal Chat Grup</h3>
              <button type="button" onClick={() => setShowNewProject(false)} aria-label="Tutup">
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300">Nama Proyek</label>
              <input
                required
                value={newPrjName}
                onChange={(e) => setNewPrjName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-sm text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300">Ringkasan Tujuan</label>
              <textarea
                required
                rows={3}
                value={newPrjSummary}
                onChange={(e) => setNewPrjSummary(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-sm text-slate-100"
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="block text-xs font-medium text-slate-300">Status Awal</label>
                <select
                  value={newPrjStatus}
                  onChange={(e) => setNewPrjStatus(e.target.value as ProjectStatus)}
                  className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-2.5 py-2 text-xs text-slate-100"
                >
                  {ALL_PROJECT_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300">Lingkup Bidang</label>
                <input
                  value={newPrjDept}
                  onChange={(e) => setNewPrjDept(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-2.5 py-2 text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300">Target Selesai</label>
                <input
                  type="date"
                  value={newPrjTarget}
                  onChange={(e) => setNewPrjTarget(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-2.5 py-2 text-xs text-slate-100"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowNewProject(false)}
                className="rounded-lg border border-[#274563] px-4 py-2 text-xs text-slate-300"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-400"
              >
                {submitting ? 'Menyimpan...' : 'Simpan Proyek'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Transition Project Status */}
      {transitionProject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
          <form
            onSubmit={handleTransitionProject}
            className="w-full max-w-lg space-y-4 rounded-xl border border-[#274563] bg-[#0D1B2A] p-6"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-100">
                Ubah Status {transitionProject.code}
              </h3>
              <button type="button" onClick={() => setTransitionProject(null)} aria-label="Tutup">
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300">Status Tujuan</label>
              <select
                value={prjToStatus}
                onChange={(e) => setPrjToStatus(e.target.value as ProjectStatus)}
                className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-sm text-slate-100"
              >
                {ALL_PROJECT_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300">
                Alasan Perubahan Status (Wajib)
              </label>
              <textarea
                required
                rows={2}
                value={prjReason}
                onChange={(e) => setPrjReason(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-sm text-slate-100"
              />
            </div>
            {prjToStatus === 'Terhambat' && (
              <div>
                <label className="block text-xs font-medium text-rose-300">
                  Keterangan Hambatan (Wajib untuk status Terhambat)
                </label>
                <textarea
                  required
                  rows={2}
                  value={prjBlocker}
                  onChange={(e) => setPrjBlocker(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-rose-500/40 bg-[#07111C] px-3 py-2 text-sm text-slate-100"
                />
              </div>
            )}
            {prjToStatus === 'Selesai' && (
              <div>
                <label className="block text-xs font-medium text-emerald-300">
                  Ringkasan Hasil Akhir (Wajib untuk status Selesai)
                </label>
                <textarea
                  required
                  rows={2}
                  value={prjOutcome}
                  onChange={(e) => setPrjOutcome(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-emerald-500/40 bg-[#07111C] px-3 py-2 text-sm text-slate-100"
                />
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setTransitionProject(null)}
                className="rounded-lg border border-[#274563] px-4 py-2 text-xs text-slate-300"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-400"
              >
                {submitting ? 'Memperbarui...' : 'Simpan Transisi'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Create Issue */}
      {showNewIssue && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
          <form
            onSubmit={handleCreateIssue}
            className="w-full max-w-lg space-y-4 rounded-xl border border-[#274563] bg-[#0D1B2A] p-6"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-100">Catat Isu Proyek</h3>
              <button type="button" onClick={() => setShowNewIssue(false)} aria-label="Tutup">
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-300">Proyek Terkait</label>
                <select
                  value={newIssPrjId}
                  onChange={(e) => setNewIssPrjId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-xs text-slate-100"
                >
                  {data.projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} — {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300">Tingkat Prioritas</label>
                <select
                  value={newIssSeverity}
                  onChange={(e) => setNewIssSeverity(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-xs text-slate-100"
                >
                  {['Rendah', 'Sedang', 'Tinggi', 'Kritis'].map((sv) => (
                    <option key={sv} value={sv}>
                      {sv}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300">Judul Isu</label>
              <input
                required
                value={newIssTitle}
                onChange={(e) => setNewIssTitle(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-sm text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300">Deskripsi Masalah</label>
              <textarea
                required
                rows={3}
                value={newIssDesc}
                onChange={(e) => setNewIssDesc(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-sm text-slate-100"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowNewIssue(false)}
                className="rounded-lg border border-[#274563] px-4 py-2 text-xs text-slate-300"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-400"
              >
                Simpan Isu
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Transition Issue Status */}
      {transitionIssue && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
          <form
            onSubmit={handleTransitionIssue}
            className="w-full max-w-lg space-y-4 rounded-xl border border-[#274563] bg-[#0D1B2A] p-6"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-100">
                Perbarui Status {transitionIssue.code}
              </h3>
              <button type="button" onClick={() => setTransitionIssue(null)} aria-label="Tutup">
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300">Status Baru</label>
              <select
                value={issToStatus}
                onChange={(e) => setIssToStatus(e.target.value as IssueStatus)}
                className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-sm text-slate-100"
              >
                {ALL_ISSUE_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
              {(issToStatus === 'Terselesaikan' || issToStatus === 'Ditutup') && (
                <p className="mt-1.5 text-xs text-teal-300">
                  Sistem akan otomatis menyusun Draf Pembelajaran untuk ditinjau Owner di Neural Network.
                </p>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300">
                Alasan Transisi (Wajib)
              </label>
              <textarea
                required
                rows={2}
                value={issReason}
                onChange={(e) => setIssReason(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-sm text-slate-100"
              />
            </div>
            {(issToStatus === 'Terselesaikan' || issToStatus === 'Ditutup') && (
              <div>
                <label className="block text-xs font-medium text-emerald-300">
                  Ringkasan Langkah Penyelesaian
                </label>
                <textarea
                  rows={2}
                  value={issResolution}
                  onChange={(e) => setIssResolution(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-emerald-500/40 bg-[#07111C] px-3 py-2 text-sm text-slate-100"
                />
              </div>
            )}
            {issToStatus === 'Duplikat' && (
              <div>
                <label className="block text-xs font-medium text-amber-300">
                  Merujuk ke Isu Utama (Wajib)
                </label>
                <select
                  required
                  value={issDuplicateOf}
                  onChange={(e) => setIssDuplicateOf(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-amber-500/40 bg-[#07111C] px-3 py-2 text-xs text-slate-100"
                >
                  <option value="">Pilih isu utama...</option>
                  {data.issues
                    .filter((x) => x.id !== transitionIssue.id && x.status !== 'Duplikat')
                    .map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.code} — {x.title}
                      </option>
                    ))}
                </select>
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setTransitionIssue(null)}
                className="rounded-lg border border-[#274563] px-4 py-2 text-xs text-slate-300"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-400"
              >
                {submitting ? 'Memproses...' : 'Simpan Status Isu'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Document Reader */}
      {selectedDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
          <div className="w-full max-w-xl space-y-4 rounded-xl border border-[#274563] bg-[#0D1B2A] p-6">
            <div className="flex items-start justify-between gap-4 border-b border-[#1C324A] pb-3">
              <div>
                <div className="font-mono text-xs text-teal-400">
                  {selectedDoc.code} · {selectedDoc.versionLabel} · {selectedDoc.category}
                </div>
                <h3 className="mt-1 text-base font-semibold text-slate-100">{selectedDoc.title}</h3>
              </div>
              <button type="button" onClick={() => setSelectedDoc(null)} aria-label="Tutup">
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <p className="text-xs text-slate-400">{selectedDoc.summary}</p>
            <div className="rounded-lg border border-[#1C324A] bg-[#07111C] p-4 text-sm leading-relaxed text-slate-200 whitespace-pre-line">
              {selectedDoc.contentText}
            </div>
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Pemilik: {selectedDoc.ownerName} · Tingkat akses: {selectedDoc.accessLevel}</span>
              <button
                type="button"
                onClick={() => setSelectedDoc(null)}
                className="rounded-lg bg-teal-500 px-3.5 py-1.5 font-semibold text-slate-950"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: New Document */}
      {showNewDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
          <form
            onSubmit={handleCreateDoc}
            className="w-full max-w-lg space-y-4 rounded-xl border border-[#274563] bg-[#0D1B2A] p-6"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-100">Tambah Dokumen Office Pusat</h3>
              <button type="button" onClick={() => setShowNewDoc(false)} aria-label="Tutup">
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300">Judul Dokumen</label>
              <input
                required
                value={docTitle}
                onChange={(e) => setDocTitle(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-sm text-slate-100"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-300">Kategori</label>
                <select
                  value={docCategory}
                  onChange={(e) => setDocCategory(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-xs text-slate-100"
                >
                  {['HR', 'Proyek', 'Administrasi', 'Operasional'].map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300">Tingkat Akses</label>
                <select
                  value={docAccess}
                  onChange={(e) => setDocAccess(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-xs text-slate-100"
                >
                  <option value="office_pusat">Office Pusat</option>
                  <option value="department">Khusus Bidang</option>
                  <option value="owner_only">Khusus Owner</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300">Ringkasan</label>
              <input
                required
                value={docSummary}
                onChange={(e) => setDocSummary(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-sm text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300">Isi Dokumen</label>
              <textarea
                required
                rows={4}
                value={docContent}
                onChange={(e) => setDocContent(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-sm text-slate-100"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewDoc(false)}
                className="rounded-lg border border-[#274563] px-4 py-2 text-xs text-slate-300"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950"
              >
                Simpan Dokumen
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: New Structured Inter-Agent Packet */}
      {showPacketForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
          <form
            onSubmit={handleCreatePacket}
            className="w-full max-w-lg space-y-4 rounded-xl border border-[#274563] bg-[#0D1B2A] p-6"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-100">
                Ajukan Paket Informasi Terstruktur Lintas Agen
              </h3>
              <button type="button" onClick={() => setShowPacketForm(false)} aria-label="Tutup">
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-300">Agen Pengirim</label>
                <select
                  value={pktFromId}
                  onChange={(e) => setPktFromId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-xs text-slate-100"
                >
                  {data.agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300">Agen Penerima</label>
                <select
                  value={pktToId}
                  onChange={(e) => setPktToId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-xs text-slate-100"
                >
                  {data.agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300">Tujuan Pertukaran</label>
              <input
                required
                value={pktPurpose}
                onChange={(e) => setPktPurpose(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-sm text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300">Ringkasan Paket</label>
              <textarea
                required
                rows={2}
                value={pktSummary}
                onChange={(e) => setPktSummary(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-sm text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300">Permintaan Spesifik</label>
              <input
                required
                value={pktDetail}
                onChange={(e) => setPktDetail(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-sm text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300">Batas Izin Informasi</label>
              <input
                required
                value={pktScope}
                onChange={(e) => setPktScope(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-xs text-slate-100"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowPacketForm(false)}
                className="rounded-lg border border-[#274563] px-4 py-2 text-xs text-slate-300"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950"
              >
                Kirim ke Tinjauan Owner
              </button>
            </div>
          </form>
        </div>
      )}
      {/* MODAL: New Kanban Task */}
      {showNewTask && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
          <form
            onSubmit={handleCreateTask}
            className="w-full max-w-lg space-y-4 rounded-xl border border-[#274563] bg-[#0D1B2A] p-6"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-100">Tambah Tugas Kanban Baru</h3>
              <button type="button" onClick={() => setShowNewTask(false)} aria-label="Tutup">
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300">Judul Tugas</label>
              <input
                required
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                placeholder="Contoh: Finalisasi jadwal audit Q4 bersama tim admin"
                className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-sm text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300">Deskripsi Singkat</label>
              <textarea
                rows={2}
                value={newTaskDesc}
                onChange={(e) => setNewTaskDesc(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-sm text-slate-100"
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-300">Proyek Terkait</label>
                <select
                  value={newTaskProjectId}
                  onChange={(e) => setNewTaskProjectId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-xs text-slate-100"
                >
                  <option value="">Tugas Operasional Umum</option>
                  {data.projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} — {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300">Penanggung Jawab</label>
                <select
                  value={newTaskAssigneeId}
                  onChange={(e) => setNewTaskAssigneeId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-xs text-slate-100"
                >
                  <option value="">Saya sendiri ({session.effectiveMember.fullName})</option>
                  {data.members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.fullName} — {m.jobRoleName}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-300">Prioritas</label>
                <select
                  value={newTaskPriority}
                  onChange={(e) =>
                    setNewTaskPriority(e.target.value as 'Rendah' | 'Sedang' | 'Tinggi')
                  }
                  className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-xs text-slate-100"
                >
                  <option value="Rendah">Rendah</option>
                  <option value="Sedang">Sedang</option>
                  <option value="Tinggi">Tinggi</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300">Tenggat (Opsional)</label>
                <input
                  type="date"
                  value={newTaskDueDate}
                  onChange={(e) => setNewTaskDueDate(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-xs text-slate-100"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowNewTask(false)}
                className="rounded-lg border border-[#274563] px-4 py-2 text-xs text-slate-300"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-400"
              >
                {submitting ? 'Menyimpan...' : 'Simpan Tugas'}
              </button>
            </div>
          </form>
        </div>
      )}

      {employeeModalMode && (
        <EmployeeFormModal
          mode={employeeModalMode}
          member={editingMember}
          jobRoles={data.jobRoles ?? []}
          onClose={() => {
            setEmployeeModalMode(null);
            setEditingMember(null);
          }}
          onSaved={(msg) => {
            setEmployeeModalMode(null);
            setEditingMember(null);
            setNotice(msg);
            void loadData(true);
          }}
        />
      )}
    </div>
  );
}
