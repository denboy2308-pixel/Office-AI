import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Bot,
  CheckSquare,
  ClipboardList,
  FileText,
  Hash,
  Lock,
  Plus,
  Reply,
  Search,
  Send,
  Shield,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { realtimeClient } from '../lib/realtime-client.ts';
import type { CitationItem, MeetingMinuteItem, SessionProfile } from '../shared/types.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  StatusIndicator,
  formatShortTime,
} from './PageState.tsx';

interface ChatChannelItem {
  id: number;
  slug: string;
  name: string;
  channelType: 'general' | 'project' | 'department';
  projectId: number | null;
  department: string | null;
  description: string;
  isPrivate: boolean;
  memberCount: number;
  members: Array<{
    memberId: number;
    fullName: string;
    jobRoleName: string;
    department: string;
    accentColor: string;
    isOwner: boolean;
  }>;
  projectContext: {
    id: number;
    code: string;
    name: string;
    status: string;
    summary: string;
    blockerNote: string | null;
    targetDate: string;
    team: Array<{
      memberId: number;
      fullName: string;
      jobRoleName: string;
      department: string;
      accentColor: string;
      domainRole: string;
      authorityScope: string;
    }>;
    openIssues: Array<{
      id: number;
      code: string;
      title: string;
      status: string;
      severity: string;
    }>;
    documents: Array<{
      id: number;
      code: string;
      title: string;
      versionLabel: string;
    }>;
  } | null;
}

interface ChatMessageItem {
  id: number;
  channelId: number;
  senderMemberId: number | null;
  senderAgentId: number | null;
  senderName: string;
  senderRoleLabel: string;
  content: string;
  replyToMessageId: number | null;
  isPrivate: boolean;
  isSensitive: boolean;
  citations: CitationItem[];
  promotedIssueId: number | null;
  promotedKnowledgeId: number | null;
  createdAt: string;
}

export function ChatGrupView({
  session,
  initialChannelId,
}: {
  session: SessionProfile;
  initialChannelId?: number | null;
}) {
  const [channels, setChannels] = useState<ChatChannelItem[]>([]);
  const [onlineIds, setOnlineIds] = useState<number[]>([]);
  const [selectedChannelId, setSelectedChannelId] = useState<number | null>(initialChannelId ?? null);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [loadingChannels, setLoadingChannels] = useState(true);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [msgText, setMsgText] = useState('');
  const [markSensitive, setMarkSensitive] = useState(false);
  const [replyTo, setReplyTo] = useState<ChatMessageItem | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [sending, setSending] = useState(false);
  const [typingLabel, setTypingLabel] = useState<string | null>(null);
  const [showContextPanel, setShowContextPanel] = useState(true);

  // Create Project + Coordination Channel modal
  const [showNewProjModal, setShowNewProjModal] = useState(false);
  const [projName, setProjName] = useState('');
  const [projSummary, setProjSummary] = useState('');
  const [projDeptScope, setProjDeptScope] = useState('Proyek · Teknologi · HR · Admin');
  const [selectedAssignees, setSelectedAssignees] = useState<
    Record<number, { selected: boolean; domainRole: string; authorityScope: string }>
  >({});
  const [creatingProj, setCreatingProj] = useState(false);

  // AI Meeting Minutes & Message-to-Task Kanban
  const [minutes, setMinutes] = useState<MeetingMinuteItem[]>([]);
  const [showMinutesModal, setShowMinutesModal] = useState(false);
  const [generatingMinutes, setGeneratingMinutes] = useState(false);
  const [convertingMsgId, setConvertingMsgId] = useState<number | null>(null);
  const [convertedMsgIds, setConvertedMsgIds] = useState<Record<number, boolean>>({});
  const [addingActionKey, setAddingActionKey] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const typingTimeoutRef = useRef<number | null>(null);

  const loadChannels = useCallback(async () => {
    setLoadingChannels(true);
    setError(null);
    try {
      const res = await authFetch('/api/chat/channels');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memuat daftar kanal chat.');
      const list = (json.channels ?? []) as ChatChannelItem[];
      setChannels(list);
      setOnlineIds((json.onlineMemberIds ?? []) as number[]);
      setSelectedChannelId((prev) => {
        if (initialChannelId && list.some((c) => c.id === initialChannelId)) {
          return initialChannelId;
        }
        if (prev && list.some((c) => c.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat daftar kanal chat.');
    } finally {
      setLoadingChannels(false);
    }
  }, [initialChannelId]);

  const loadMessages = useCallback(async (chId: number) => {
    setLoadingMsgs(true);
    setError(null);
    try {
      const res = await authFetch(`/api/chat/channels/${chId}/messages`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memuat riwayat pesan.');
      setMessages((json.messages ?? []) as ChatMessageItem[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat riwayat pesan.');
    } finally {
      setLoadingMsgs(false);
    }
  }, []);

  const loadMinutes = useCallback(async (chId: number) => {
    try {
      const res = await authFetch(`/api/chat/channels/${chId}/minutes`);
      const json = await res.json();
      if (res.ok) {
        setMinutes((json.minutes ?? []) as MeetingMinuteItem[]);
      }
    } catch {
      // Ignore background fetch error
    }
  }, []);

  useEffect(() => {
    void loadChannels();
  }, [loadChannels]);

  useEffect(() => {
    if (initialChannelId && channels.some((c) => c.id === initialChannelId)) {
      setSelectedChannelId(initialChannelId);
    }
  }, [initialChannelId, channels]);

  useEffect(() => {
    if (selectedChannelId !== null) {
      void loadMessages(selectedChannelId);
      void loadMinutes(selectedChannelId);
      realtimeClient.send({ type: 'channel:join', channelId: selectedChannelId });
    }
  }, [selectedChannelId, loadMessages, loadMinutes]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, selectedChannelId]);

  // Realtime WebSocket delta subscription (idempotent message append!)
  useEffect(() => {
    return realtimeClient.subscribe((evt) => {
      if (evt.type === 'message:created') {
        const chId = evt.payload['channelId'] as number | undefined;
        const incoming = evt.payload['message'] as ChatMessageItem | undefined;
        if (incoming && chId === selectedChannelId) {
          setMessages((prev) => {
            if (prev.some((m) => m.id === incoming.id)) return prev;
            return [...prev, incoming];
          });
        } else if (chId === selectedChannelId && selectedChannelId !== null) {
          void loadMessages(selectedChannelId);
        }
      } else if (evt.type === 'presence:updated') {
        const ids = evt.payload['onlineMemberIds'] as number[] | undefined;
        if (Array.isArray(ids)) setOnlineIds(ids);
      } else if (evt.type === 'typing:updated') {
        const chId = evt.payload['channelId'] as number | undefined;
        const mId = evt.payload['memberId'] as number | undefined;
        const mName = evt.payload['memberName'] as string | undefined;
        const isTyping = Boolean(evt.payload['isTyping']);
        if (chId === selectedChannelId && mId !== session.effectiveMember.id) {
          setTypingLabel(isTyping && mName ? `${mName} sedang mengetik...` : null);
        }
      } else if (evt.type === 'project:updated' || evt.type === 'autonomous:command_updated') {
        void loadChannels();
      }
    });
  }, [selectedChannelId, session.effectiveMember.id, loadChannels, loadMessages]);

  const activeChannel = useMemo(
    () => channels.find((c) => c.id === selectedChannelId) ?? null,
    [channels, selectedChannelId],
  );

  const visibleMessages = useMemo(() => {
    if (!searchTerm.trim()) return messages;
    const q = searchTerm.toLowerCase();
    return messages.filter(
      (m) =>
        m.content.toLowerCase().includes(q) ||
        m.senderName.toLowerCase().includes(q),
    );
  }, [messages, searchTerm]);

  const canWrite =
    session.effectiveMember.isOwner ||
    session.effectiveMember.permissions.includes('chat:write');

  const canCreateProject =
    session.effectiveMember.isOwner ||
    session.effectiveMember.permissions.includes('projects:write');

  const handleInputChange = (val: string) => {
    setMsgText(val);
    if (selectedChannelId) {
      realtimeClient.send({ type: 'typing', channelId: selectedChannelId, isTyping: val.length > 0 });
      if (typingTimeoutRef.current) window.clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = window.setTimeout(() => {
        realtimeClient.send({ type: 'typing', channelId: selectedChannelId, isTyping: false });
      }, 2500);
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedChannelId || !msgText.trim() || sending) return;
    setSending(true);
    setNotice(null);
    try {
      const res = await authFetch(`/api/chat/channels/${selectedChannelId}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          content: msgText.trim(),
          replyToMessageId: replyTo?.id ?? null,
          isSensitive: markSensitive,
          isPrivate: markSensitive,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal mengirim pesan.');
      const sent = json.message as ChatMessageItem;
      const aiReply = json.agentMessage as ChatMessageItem | null;
      setMessages((prev) => {
        const next = [...prev];
        if (!next.some((m) => m.id === sent.id)) next.push(sent);
        if (aiReply && !next.some((m) => m.id === aiReply.id)) next.push(aiReply);
        return next;
      });
      setMsgText('');
      setReplyTo(null);
      setMarkSensitive(false);
      realtimeClient.send({ type: 'typing', channelId: selectedChannelId, isTyping: false });
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal mengirim pesan.');
    } finally {
      setSending(false);
    }
  };

  const handlePromoteMessage = async (msg: ChatMessageItem, targetType: 'issue' | 'knowledge') => {
    setNotice(null);
    try {
      const res = await authFetch(`/api/chat/messages/${msg.id}/promote`, {
        method: 'POST',
        body: JSON.stringify({ targetType }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal mempromosikan pesan.');
      setNotice(
        targetType === 'issue'
          ? 'Pesan berhasil dipromosikan menjadi Isu Proyek baru.'
          : 'Pesan berhasil diajukan sebagai Draf Keputusan/Pengetahuan ke Tinjauan Owner.',
      );
      if (selectedChannelId) {
        await loadMessages(selectedChannelId);
        await loadChannels();
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal mempromosikan pesan.');
    }
  };

  const handleConvertMessageToTask = async (msg: ChatMessageItem) => {
    if (!activeChannel) return;
    setConvertingMsgId(msg.id);
    setNotice(null);
    try {
      const cleanTitle = msg.content.replace(/\s+/g, ' ').trim().slice(0, 96);
      const res = await authFetch('/api/tasks', {
        method: 'POST',
        body: JSON.stringify({
          projectId: activeChannel.projectId,
          title: cleanTitle || `Tindak lanjut dari ${msg.senderName}`,
          description: `Dibuat dari pesan ${msg.senderName} di kanal ${activeChannel.name}:\n${msg.content}`,
          priority: 'Sedang',
          sourceMessageId: msg.id,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal membuat tugas Kanban.');
      setConvertedMsgIds((prev) => ({ ...prev, [msg.id]: true }));
      setNotice(`Tugas ${json.task?.code ?? ''} berhasil dibuat di Papan Kanban Office Pusat.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal mengubah pesan menjadi tugas.');
    } finally {
      setConvertingMsgId(null);
    }
  };

  const handleGenerateMinutes = async () => {
    if (!selectedChannelId || generatingMinutes) return;
    setGeneratingMinutes(true);
    setNotice(null);
    try {
      const res = await authFetch(`/api/chat/channels/${selectedChannelId}/minutes`, {
        method: 'POST',
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal menyusun notulen rapat AI.');
      const created = json.minute as MeetingMinuteItem;
      setMinutes((prev) => [created, ...prev.filter((m) => m.id !== created.id)]);
      setShowMinutesModal(true);
      setNotice('Notulen Rapat AI berhasil disusun dan disimpan.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal menyusun notulen rapat AI.');
    } finally {
      setGeneratingMinutes(false);
    }
  };

  const handleAddActionItemToKanban = async (
    minuteId: number,
    idx: number,
    item: { task: string; owner: string; priority: string },
  ) => {
    const key = `${minuteId}-${idx}`;
    setAddingActionKey(key);
    setNotice(null);
    try {
      const priority =
        item.priority === 'Tinggi' || item.priority === 'Rendah' ? item.priority : 'Sedang';
      const res = await authFetch('/api/tasks', {
        method: 'POST',
        body: JSON.stringify({
          projectId: activeChannel?.projectId ?? null,
          title: item.task.slice(0, 120),
          description: `Tindak lanjut dari Notulen Rapat (${activeChannel?.name ?? 'Chat Grup'}). Penanggung jawab usulan: ${item.owner}.`,
          priority,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal menambahkan tindak lanjut ke Kanban.');
      setNotice(`Tindak lanjut "${item.task.slice(0, 48)}" masuk ke Papan Kanban (${json.task?.code ?? ''}).`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal menambahkan ke Kanban.');
    } finally {
      setAddingActionKey(null);
    }
  };

  const handleCreateProjectChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingProj(true);
    setNotice(null);
    try {
      const assignments = Object.entries(selectedAssignees)
        .filter(([, cfg]) => cfg.selected)
        .map(([memberId, cfg]) => ({
          memberId: Number(memberId),
          domainRole: cfg.domainRole || 'Anggota Bidang',
          authorityScope: cfg.authorityScope || 'Pelaksanaan bagian sesuai bidang profesi',
        }));

      const res = await authFetch('/api/projects', {
        method: 'POST',
        body: JSON.stringify({
          name: projName,
          summary: projSummary,
          status: 'Berjalan',
          departmentScope: projDeptScope,
          createChannel: true,
          assignments,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal membuat proyek dan kanal chat.');
      setShowNewProjModal(false);
      setProjName('');
      setProjSummary('');
      setSelectedAssignees({});
      await loadChannels();
      if (json.channelId) setSelectedChannelId(json.channelId);
      setNotice('Proyek baru beserta ruang Live Chat Grup dan pembagian wewenang bidang berhasil dibuka.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal membuat proyek dan kanal chat.');
    } finally {
      setCreatingProj(false);
    }
  };

  if (loadingChannels && channels.length === 0) {
    return <LoadingState label="Menyiapkan ruang Live Chat Grup Office Pusat..." />;
  }
  if (error && channels.length === 0) {
    return <ErrorState message={error} onRetry={() => void loadChannels()} />;
  }

  const generalChannels = channels.filter((c) => c.channelType === 'general');
  const projectChannels = channels.filter((c) => c.channelType === 'project');
  const deptChannels = channels.filter((c) => c.channelType === 'department');
  const allOrgMembers =
    channels.find((c) => c.channelType === 'general')?.members ?? [];

  return (
    <div className="space-y-4">
      {/* Header Row */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-xs font-medium text-teal-400">
            Koordinasi Real-Time Office Pusat · Berbasis Wewenang &amp; Bidang
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-50">
            Live Chat Grup Karyawan
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Ruang kerja bersama untuk menyusun proyek sesuai bidang masing-masing. Pesan pribadi/sensitif
            terisolasi dan tidak otomatis masuk ke Neural Network.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canCreateProject && (
            <button
              type="button"
              onClick={() => setShowNewProjModal(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-400 whitespace-nowrap"
            >
              <Plus className="h-4 w-4" />
              <span>Buat Proyek &amp; Ruang Chat</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowContextPanel((v) => !v)}
            className="rounded-lg border border-[#274563] bg-[#0D1B2A] px-3 py-2 text-xs font-medium text-slate-200 hover:border-teal-500/60 whitespace-nowrap"
          >
            {showContextPanel ? 'Sembunyikan Panel Wewenang' : 'Tampilkan Panel Wewenang'}
          </button>
        </div>
      </div>

      {notice && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-teal-500/35 bg-teal-500/10 px-4 py-2.5 text-xs text-teal-200">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Tutup pemberitahuan">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* 3-Column Chat Workspace */}
      <div className="grid min-h-[620px] grid-cols-1 overflow-hidden rounded-xl border border-[#1C324A] bg-[#0D1B2A] lg:grid-cols-12">
        {/* Left Sidebar: Channels */}
        <aside className="flex flex-col border-b border-[#1C324A] bg-[#091522] p-3 lg:col-span-3 lg:border-b-0 lg:border-r">
          <div className="flex items-center justify-between px-2 pb-2 text-xs font-semibold text-slate-400">
            <span>Kanal Berizin ({channels.length})</span>
            <span className="font-mono text-teal-400">{onlineIds.length} daring</span>
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto">
            {generalChannels.length > 0 && (
              <div>
                <div className="px-2 pb-1 text-[11px] font-medium text-slate-500">
                  Seluruh Karyawan
                </div>
                {generalChannels.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setSelectedChannelId(c.id)}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                      selectedChannelId === c.id
                        ? 'bg-teal-500/15 font-semibold text-teal-200'
                        : 'text-slate-300 hover:bg-[#122436]'
                    }`}
                  >
                    <span className="flex items-center gap-2 truncate">
                      <Hash className="h-3.5 w-3.5 shrink-0 text-teal-400" />
                      <span className="truncate">{c.name}</span>
                    </span>
                    <span className="font-mono text-[11px] text-slate-500">{c.memberCount}</span>
                  </button>
                ))}
              </div>
            )}

            {projectChannels.length > 0 && (
              <div>
                <div className="px-2 pb-1 text-[11px] font-medium text-slate-500">
                  Koordinasi Proyek
                </div>
                <div className="space-y-0.5">
                  {projectChannels.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setSelectedChannelId(c.id)}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                        selectedChannelId === c.id
                          ? 'bg-teal-500/15 font-semibold text-teal-200'
                          : 'text-slate-300 hover:bg-[#122436]'
                      }`}
                    >
                      <span className="flex items-center gap-2 truncate">
                        <Hash className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                        <span className="truncate">{c.name}</span>
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">{c.memberCount}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {deptChannels.length > 0 && (
              <div>
                <div className="px-2 pb-1 text-[11px] font-medium text-slate-500">
                  Kanal Bidang Terbatas
                </div>
                <div className="space-y-0.5">
                  {deptChannels.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setSelectedChannelId(c.id)}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                        selectedChannelId === c.id
                          ? 'bg-teal-500/15 font-semibold text-teal-200'
                          : 'text-slate-300 hover:bg-[#122436]'
                      }`}
                    >
                      <span className="flex items-center gap-2 truncate">
                        <Lock className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                        <span className="truncate">{c.name}</span>
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">{c.memberCount}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </aside>

        {/* Center Stream: Live Messages */}
        <section
          className={`flex flex-col ${
            showContextPanel ? 'lg:col-span-6' : 'lg:col-span-9'
          }`}
        >
          {activeChannel ? (
            <>
              {/* Channel Header */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1C324A] px-4 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    {activeChannel.isPrivate ? (
                      <Lock className="h-4 w-4 text-rose-400" />
                    ) : (
                      <Hash className="h-4 w-4 text-teal-400" />
                    )}
                    <h2 className="truncate text-sm font-semibold text-slate-100">
                      {activeChannel.name}
                    </h2>
                  </div>
                  <p className="mt-0.5 truncate text-xs text-slate-400">
                    {activeChannel.description}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowMinutesModal(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-teal-500/40 bg-teal-500/10 px-3 py-1.5 text-xs font-medium text-teal-300 hover:bg-teal-500/20 whitespace-nowrap"
                  >
                    <ClipboardList className="h-3.5 w-3.5" />
                    <span>Notulen AI{minutes.length > 0 ? ` (${minutes.length})` : ''}</span>
                  </button>
                  <div className="relative w-full sm:w-48">
                    <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
                    <input
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      placeholder="Cari pesan di kanal..."
                      aria-label="Cari pesan di kanal"
                      className="w-full rounded-lg border border-[#1C324A] bg-[#07111C] py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500"
                    />
                  </div>
                </div>
              </div>

              {/* Message Feed */}
              <div className="flex-1 space-y-3 overflow-y-auto bg-[#07111C]/70 p-4 max-h-[460px]">
                {loadingMsgs ? (
                  <p className="py-8 text-center text-xs text-slate-400">Memuat percakapan...</p>
                ) : visibleMessages.length === 0 ? (
                  <EmptyState
                    title="Belum ada pesan di kanal ini"
                    description="Mulai koordinasi tim atau panggil @Agen-Proyek untuk membantu merangkum konteks."
                  />
                ) : (
                  visibleMessages.map((msg) => {
                    const isAgent = msg.senderAgentId !== null;
                    const replied = msg.replyToMessageId
                      ? messages.find((x) => x.id === msg.replyToMessageId)
                      : null;

                    return (
                      <div
                        key={msg.id}
                        className={`rounded-xl border p-3.5 ${
                          isAgent
                            ? 'border-teal-500/35 bg-[#0E2233]'
                            : msg.isSensitive || msg.isPrivate
                              ? 'border-amber-500/30 bg-[#141D2B]'
                              : 'border-[#1C324A] bg-[#0D1B2A]'
                        }`}
                      >
                        {replied && (
                          <div className="mb-2 border-b border-[#1C324A] pb-1.5 text-[11px] text-slate-400">
                            Membalas <span className="font-medium text-slate-300">{replied.senderName}</span>:{' '}
                            &ldquo;{replied.content.slice(0, 80)}&rdquo;
                          </div>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            {isAgent && <Bot className="h-3.5 w-3.5 text-teal-400" />}
                            <span className="font-semibold text-slate-100">{msg.senderName}</span>
                            <span className="text-slate-400">{msg.senderRoleLabel}</span>
                            {(msg.isSensitive || msg.isPrivate) && (
                              <span className="inline-flex items-center gap-1 text-[11px] text-amber-300">
                                <Lock className="h-3 w-3" />
                                Privat / Tidak Masuk Neural Network
                              </span>
                            )}
                          </div>
                          <span className="font-mono text-[11px] tabular-nums text-slate-500">
                            {formatShortTime(msg.createdAt)}
                          </span>
                        </div>

                        <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-slate-200">
                          {msg.content}
                        </p>

                        {msg.citations.length > 0 && (
                          <div className="mt-2.5 border-t border-[#1C324A] pt-2 text-[11px] text-slate-400">
                            <span className="font-medium text-teal-300">Sitasi sumber berizin: </span>
                            {msg.citations.map((c, idx) => (
                              <span key={`${msg.id}-c-${idx}`}>
                                {idx > 0 ? ' · ' : ''}
                                <span className="font-mono text-teal-400">{c.code ?? c.sourceType}</span>{' '}
                                {c.title}
                              </span>
                            ))}
                          </div>
                        )}

                        {/* Message Actions: Reply + Promote to Issue / Knowledge */}
                        <div className="mt-2.5 flex flex-wrap items-center gap-3 border-t border-[#1C324A]/60 pt-2 text-[11px] text-slate-400">
                          {canWrite && (
                            <button
                              type="button"
                              onClick={() => setReplyTo(msg)}
                              className="inline-flex items-center gap-1 hover:text-teal-300"
                            >
                              <Reply className="h-3 w-3" />
                              <span>Balas</span>
                            </button>
                          )}

                          {canWrite && !msg.isPrivate && !msg.isSensitive && activeChannel.projectId && !msg.promotedIssueId && (
                            <button
                              type="button"
                              onClick={() => void handlePromoteMessage(msg, 'issue')}
                              className="inline-flex items-center gap-1 hover:text-amber-300"
                            >
                              <AlertCircle className="h-3 w-3" />
                              <span>Promosikan ke Isu Proyek</span>
                            </button>
                          )}
                          {msg.promotedIssueId && (
                            <span className="text-amber-300">Sudah dipromosikan ke Isu</span>
                          )}

                          {canWrite && !msg.isPrivate && !msg.isSensitive && !convertedMsgIds[msg.id] && (
                            <button
                              type="button"
                              disabled={convertingMsgId === msg.id}
                              onClick={() => void handleConvertMessageToTask(msg)}
                              className="inline-flex items-center gap-1 hover:text-sky-300 disabled:opacity-50"
                            >
                              <CheckSquare className="h-3 w-3" />
                              <span>
                                {convertingMsgId === msg.id ? 'Menyimpan...' : 'Jadikan Tugas'}
                              </span>
                            </button>
                          )}
                          {convertedMsgIds[msg.id] && (
                            <span className="text-sky-300">Tersimpan di Kanban</span>
                          )}

                          {canWrite && !msg.isPrivate && !msg.isSensitive && !msg.promotedKnowledgeId && (
                            <button
                              type="button"
                              onClick={() => void handlePromoteMessage(msg, 'knowledge')}
                              className="inline-flex items-center gap-1 hover:text-teal-300"
                            >
                              <BookOpen className="h-3 w-3" />
                              <span>Ajukan ke Tinjauan Pengetahuan</span>
                            </button>
                          )}
                          {msg.promotedKnowledgeId && (
                            <span className="text-teal-300">Diajukan ke Tinjauan Owner</span>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Composer */}
              <form
                onSubmit={handleSendMessage}
                className="border-t border-[#1C324A] bg-[#0D1B2A] p-3.5"
              >
                {typingLabel && (
                  <div className="mb-1.5 text-[11px] text-teal-400">{typingLabel}</div>
                )}

                {replyTo && (
                  <div className="mb-2 flex items-center justify-between rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-1.5 text-xs text-slate-300">
                    <span className="truncate">
                      Membalas <span className="font-semibold">{replyTo.senderName}</span>: {replyTo.content}
                    </span>
                    <button type="button" onClick={() => setReplyTo(null)} aria-label="Batalkan balasan">
                      <X className="h-3.5 w-3.5 text-slate-400" />
                    </button>
                  </div>
                )}

                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span>Panggil agen berizin:</span>
                    {['@Agen-Proyek', '@Agen-HR', '@Agen-Admin'].map((mention) => (
                      <button
                        key={mention}
                        type="button"
                        onClick={() =>
                          handleInputChange(msgText ? `${msgText} ${mention} ` : `${mention} `)
                        }
                        className="rounded border border-[#274563] bg-[#07111C] px-2 py-0.5 font-mono text-teal-300 hover:border-teal-500/60"
                      >
                        {mention}
                      </button>
                    ))}
                  </div>

                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
                    <input
                      type="checkbox"
                      checked={markSensitive}
                      onChange={(e) => setMarkSensitive(e.target.checked)}
                      className="rounded border-[#274563] bg-[#07111C]"
                    />
                    <span>Pribadi / Sensitif (kecualikan dari Neural Network)</span>
                  </label>
                </div>

                <div className="flex gap-2">
                  <input
                    value={msgText}
                    onChange={(e) => handleInputChange(e.target.value)}
                    disabled={!canWrite || sending}
                    placeholder={
                      canWrite
                        ? `Tulis koordinasi di ${activeChannel.name}...`
                        : 'Peran aktif Anda hanya memiliki izin baca pada chat.'
                    }
                    className="flex-1 rounded-lg border border-[#1C324A] bg-[#07111C] px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 disabled:opacity-60"
                  />
                  <button
                    type="submit"
                    disabled={!canWrite || sending || !msgText.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500 px-4 py-2.5 text-xs font-semibold text-slate-950 hover:bg-teal-400 disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" />
                    <span>{sending ? 'Mengirim...' : 'Kirim'}</span>
                  </button>
                </div>
              </form>
            </>
          ) : (
            <div className="p-8">
              <EmptyState
                title="Pilih kanal obrolan"
                description="Pilih ruang obrolan di sebelah kiri untuk mulai berkoordinasi."
              />
            </div>
          )}
        </section>

        {/* Right Context Panel: Pembagian Wewenang per Bidang & Proyek */}
        {showContextPanel && activeChannel && (
          <aside className="flex flex-col gap-4 border-t border-[#1C324A] bg-[#091522] p-4 lg:col-span-3 lg:border-l lg:border-t-0">
            {activeChannel.projectContext ? (
              <>
                <div className="border-b border-[#1C324A] pb-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-mono text-teal-400">
                      {activeChannel.projectContext.code}
                    </span>
                    <StatusIndicator status={activeChannel.projectContext.status} />
                  </div>
                  <h3 className="mt-1 text-sm font-semibold text-slate-100">
                    {activeChannel.projectContext.name}
                  </h3>
                  <p className="mt-1 text-xs text-slate-400">
                    Target {activeChannel.projectContext.targetDate}
                  </p>
                  {activeChannel.projectContext.blockerNote && (
                    <p className="mt-2 rounded-lg border border-rose-500/30 bg-rose-500/5 p-2 text-[11px] text-rose-200">
                      Hambatan: {activeChannel.projectContext.blockerNote}
                    </p>
                  )}
                </div>

                <div>
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                    <Shield className="h-3.5 w-3.5 text-teal-400" />
                    <span>Pembagian Wewenang per Bidang</span>
                  </div>
                  <div className="mt-2 space-y-2">
                    {activeChannel.projectContext.team.map((tm) => (
                      <div
                        key={tm.memberId}
                        className="rounded-lg border border-[#1C324A] bg-[#0D1B2A] p-2.5 text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-slate-100">{tm.fullName}</span>
                          <span className="text-[11px]" style={{ color: tm.accentColor }}>
                            {tm.department}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] font-medium text-teal-300">
                          {tm.domainRole}
                        </div>
                        <p className="mt-1 text-[11px] leading-snug text-slate-400">
                          {tm.authorityScope}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>

                {activeChannel.projectContext.openIssues.length > 0 && (
                  <div className="border-t border-[#1C324A] pt-3">
                    <div className="text-xs font-semibold text-slate-200">
                      Isu Terbuka ({activeChannel.projectContext.openIssues.length})
                    </div>
                    <ul className="mt-2 space-y-1.5 text-xs">
                      {activeChannel.projectContext.openIssues.map((iss) => (
                        <li key={iss.id} className="rounded border border-[#1C324A] bg-[#0D1B2A] p-2">
                          <div className="font-mono text-[11px] text-amber-400">
                            {iss.code} · {iss.severity}
                          </div>
                          <div className="mt-0.5 text-slate-200">{iss.title}</div>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {activeChannel.projectContext.documents.length > 0 && (
                  <div className="border-t border-[#1C324A] pt-3">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                      <FileText className="h-3.5 w-3.5 text-teal-400" />
                      <span>Dokumen Berizin</span>
                    </div>
                    <ul className="mt-2 space-y-1 text-xs text-slate-300">
                      {activeChannel.projectContext.documents.map((d) => (
                        <li key={d.id}>
                          <span className="font-mono text-teal-400">{d.code}</span> · {d.title}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            ) : (
              <div>
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                  <Users className="h-3.5 w-3.5 text-teal-400" />
                  <span>Anggota Kanal ({activeChannel.members.length})</span>
                </div>
                <ul className="mt-3 space-y-2">
                  {activeChannel.members.map((m) => (
                    <li
                      key={m.memberId}
                      className="rounded-lg border border-[#1C324A] bg-[#0D1B2A] p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-slate-100">{m.fullName}</span>
                        <span className="text-[11px]" style={{ color: m.accentColor }}>
                          {m.department}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-400">{m.jobRoleName}</div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </aside>
        )}
      </div>

      {/* MODAL: Create New Project + Cross-Functional Coordination Channel */}
      {showNewProjModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
          <form
            onSubmit={handleCreateProjectChannel}
            className="max-h-[90vh] w-full max-w-2xl space-y-4 overflow-y-auto rounded-xl border border-[#274563] bg-[#0D1B2A] p-6"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-100">
                  Buat Proyek Baru &amp; Ruang Chat Koordinasi
                </h3>
                <p className="text-xs text-slate-400">
                  Tetapkan anggota lintas bidang beserta tanggung jawab &amp; wewenang masing-masing.
                </p>
              </div>
              <button type="button" onClick={() => setShowNewProjModal(false)} aria-label="Tutup">
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-300">Nama Proyek</label>
                <input
                  required
                  value={projName}
                  onChange={(e) => setProjName(e.target.value)}
                  placeholder="Contoh: Otomasi Laporan Bulanan Office Pusat"
                  className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-sm text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300">Bidang Terlibat</label>
                <input
                  value={projDeptScope}
                  onChange={(e) => setProjDeptScope(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-sm text-slate-100"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300">Ringkasan Tujuan Proyek</label>
              <textarea
                required
                rows={2}
                value={projSummary}
                onChange={(e) => setProjSummary(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-sm text-slate-100"
              />
            </div>

            <div>
              <div className="text-xs font-semibold text-slate-200">
                Pembagian Bagian &amp; Wewenang Karyawan
              </div>
              <div className="mt-2 space-y-2">
                {allOrgMembers.map((mem) => {
                  const cfg = selectedAssignees[mem.memberId] ?? {
                    selected: mem.memberId === session.effectiveMember.id,
                    domainRole: `Bagian ${mem.department}`,
                    authorityScope: `Koordinasi dan eksekusi tugas bidang ${mem.department}`,
                  };
                  return (
                    <div
                      key={mem.memberId}
                      className="rounded-lg border border-[#1C324A] bg-[#07111C] p-3 text-xs"
                    >
                      <label className="flex cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          checked={cfg.selected}
                          onChange={(e) =>
                            setSelectedAssignees((prev) => ({
                              ...prev,
                              [mem.memberId]: { ...cfg, selected: e.target.checked },
                            }))
                          }
                        />
                        <span className="font-semibold text-slate-100">{mem.fullName}</span>
                        <span className="text-slate-400">
                          ({mem.jobRoleName} · {mem.department})
                        </span>
                      </label>
                      {cfg.selected && (
                        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <input
                            value={cfg.domainRole}
                            onChange={(e) =>
                              setSelectedAssignees((prev) => ({
                                ...prev,
                                [mem.memberId]: { ...cfg, domainRole: e.target.value },
                              }))
                            }
                            placeholder="Peran dalam proyek"
                            className="rounded border border-[#1C324A] bg-[#0D1B2A] px-2.5 py-1.5 text-xs text-slate-100"
                          />
                          <input
                            value={cfg.authorityScope}
                            onChange={(e) =>
                              setSelectedAssignees((prev) => ({
                                ...prev,
                                [mem.memberId]: { ...cfg, authorityScope: e.target.value },
                              }))
                            }
                            placeholder="Batas wewenang"
                            className="rounded border border-[#1C324A] bg-[#0D1B2A] px-2.5 py-1.5 text-xs text-slate-100"
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowNewProjModal(false)}
                className="rounded-lg border border-[#274563] px-4 py-2 text-xs text-slate-300"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={creatingProj}
                className="rounded-lg bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-400"
              >
                {creatingProj ? 'Membuat Ruang...' : 'Buat Proyek & Buka Chat'}
              </button>
            </div>
          </form>
        </div>
      )}
      {/* MODAL: AI Meeting Minutes */}
      {showMinutesModal && activeChannel && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
          <div className="max-h-[88vh] w-full max-w-2xl space-y-4 overflow-y-auto rounded-xl border border-[#274563] bg-[#0D1B2A] p-6">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#1C324A] pb-3">
              <div>
                <h3 className="text-base font-semibold text-slate-100">
                  Notulen Rapat Otomatis (AI) — {activeChannel.name}
                </h3>
                <p className="mt-0.5 text-xs text-slate-400">
                  Merangkum pesan publik berizin di kanal ini menjadi keputusan &amp; daftar tindak lanjut (pesan privat/sensitif dikecualikan).
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={generatingMinutes}
                  onClick={() => void handleGenerateMinutes()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-teal-400 disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{generatingMinutes ? 'Menyusun...' : 'Susun Notulen Baru'}</span>
                </button>
                <button type="button" onClick={() => setShowMinutesModal(false)} aria-label="Tutup">
                  <X className="h-4 w-4 text-slate-400" />
                </button>
              </div>
            </div>

            {minutes.length === 0 ? (
              <EmptyState
                title="Belum ada notulen tersimpan"
                description="Klik 'Susun Notulen Baru' agar Gemini merangkum percakapan kanal ini menjadi notulen terstruktur."
              />
            ) : (
              <div className="space-y-4">
                {minutes.map((min) => (
                  <div
                    key={min.id}
                    className="space-y-3 rounded-xl border border-[#1C324A] bg-[#07111C] p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <h4 className="font-semibold text-teal-300">{min.title}</h4>
                      <span className="font-mono text-[11px] text-slate-400">
                        {min.createdByName} · {formatShortTime(min.createdAt)}
                      </span>
                    </div>
                    <p className="text-xs leading-relaxed text-slate-200">{min.summary}</p>

                    {min.decisions.length > 0 && (
                      <div>
                        <div className="text-[11px] font-semibold text-slate-300">
                          Keputusan Utama
                        </div>
                        <ul className="mt-1 list-disc space-y-1 pl-4 text-xs text-slate-300">
                          {min.decisions.map((d, i) => (
                            <li key={`${min.id}-d-${i}`}>{d}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {min.actionItems.length > 0 && (
                      <div>
                        <div className="text-[11px] font-semibold text-slate-300">
                          Daftar Tindak Lanjut
                        </div>
                        <div className="mt-1.5 space-y-1.5">
                          {min.actionItems.map((act, idx) => {
                            const key = `${min.id}-${idx}`;
                            return (
                              <div
                                key={key}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#1C324A] bg-[#0D1B2A] px-3 py-2 text-xs"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="font-medium text-slate-100">{act.task}</div>
                                  <div className="text-[11px] text-slate-400">
                                    PJ: {act.owner} · Prioritas: {act.priority}
                                  </div>
                                </div>
                                {canWrite && (
                                  <button
                                    type="button"
                                    disabled={addingActionKey === key}
                                    onClick={() => void handleAddActionItemToKanban(min.id, idx, act)}
                                    className="inline-flex items-center gap-1 rounded-md border border-teal-500/40 bg-teal-500/10 px-2.5 py-1 text-[11px] font-medium text-teal-300 hover:bg-teal-500/20 whitespace-nowrap"
                                  >
                                    <CheckSquare className="h-3 w-3" />
                                    <span>
                                      {addingActionKey === key ? 'Menambah...' : 'Ke Kanban'}
                                    </span>
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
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
  );
}
