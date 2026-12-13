import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  CheckSquare,
  ExternalLink,
  FileText,
  Hash,
  Lock,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Send,
  X,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { realtimeClient } from '../lib/realtime-client.ts';
import type { CitationItem, MeetingMinuteItem } from '../shared/types.ts';
import { formatShortTime } from './PageState.tsx';

interface CompactChannel {
  id: number;
  name: string;
  channelType: 'general' | 'project' | 'department';
  isPrivate: boolean;
  memberCount: number;
  description: string;
}

interface CompactMessage {
  id: number;
  channelId: number;
  senderMemberId: number | null;
  senderAgentId: number | null;
  senderName: string;
  senderRoleLabel: string;
  messageType?: string;
  content: string;
  isPrivate: boolean;
  isSensitive: boolean;
  citations: CitationItem[];
  createdAt: string;
}

export function StudioChatDrawer({
  isOpen,
  onToggleOpen,
  canWrite,
  currentMemberId,
  onOpenFullChat,
}: {
  isOpen: boolean;
  onToggleOpen: () => void;
  canWrite: boolean;
  currentMemberId: number;
  onOpenFullChat: (channelId: number | null) => void;
}) {
  const [channels, setChannels] = useState<CompactChannel[]>([]);
  const [onlineCount, setOnlineCount] = useState(0);
  const [selectedChannelId, setSelectedChannelId] = useState<number | null>(null);
  const [messages, setMessages] = useState<CompactMessage[]>([]);
  const [loadingChannels, setLoadingChannels] = useState(true);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [msgText, setMsgText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [typingLabel, setTypingLabel] = useState<string | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [generatingMinutes, setGeneratingMinutes] = useState(false);
  const [latestMinute, setLatestMinute] = useState<MeetingMinuteItem | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const typingTimeoutRef = useRef<number | null>(null);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;

  const loadChannels = useCallback(async () => {
    setLoadingChannels(true);
    setError(null);
    try {
      const res = await authFetch('/api/chat/channels');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memuat kanal chat.');
      const list = (json.channels ?? []) as CompactChannel[];
      setChannels(list);
      setOnlineCount(((json.onlineMemberIds ?? []) as number[]).length);
      setSelectedChannelId((prev) => {
        if (prev && list.some((c) => c.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat kanal chat.');
    } finally {
      setLoadingChannels(false);
    }
  }, []);

  const loadMessages = useCallback(async (chId: number) => {
    setLoadingMsgs(true);
    setError(null);
    try {
      const res = await authFetch(`/api/chat/channels/${chId}/messages`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memuat pesan.');
      setMessages((json.messages ?? []) as CompactMessage[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat pesan.');
    } finally {
      setLoadingMsgs(false);
    }
  }, []);

  useEffect(() => {
    void loadChannels();
  }, [loadChannels]);

  useEffect(() => {
    if (selectedChannelId !== null) {
      void loadMessages(selectedChannelId);
      realtimeClient.send({ type: 'channel:join', channelId: selectedChannelId });
    }
  }, [selectedChannelId, loadMessages]);

  useEffect(() => {
    if (isOpen) {
      setUnreadCount(0);
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [isOpen, messages.length, selectedChannelId]);

  useEffect(() => {
    return realtimeClient.subscribe((evt) => {
      if (evt.type === 'message:created') {
        const chId = evt.payload['channelId'] as number | undefined;
        const incoming = evt.payload['message'] as CompactMessage | undefined;
        if (chId === selectedChannelId) {
          if (incoming) {
            setMessages((prev) => {
              if (prev.some((m) => m.id === incoming.id)) return prev;
              return [...prev, incoming];
            });
          } else {
            void loadMessages(chId);
          }
          if (!isOpenRef.current) {
            setUnreadCount((c) => c + 1);
          }
        }
      } else if (evt.type === 'autonomous:command_updated' || evt.type === 'project:updated') {
        void loadChannels();
      } else if (evt.type === 'presence:updated') {
        const ids = evt.payload['onlineMemberIds'] as number[] | undefined;
        if (Array.isArray(ids)) setOnlineCount(ids.length);
      } else if (evt.type === 'typing:updated') {
        const chId = evt.payload['channelId'] as number | undefined;
        const mId = evt.payload['memberId'] as number | undefined;
        const mName = evt.payload['memberName'] as string | undefined;
        const isTyping = Boolean(evt.payload['isTyping']);
        if (chId === selectedChannelId && mId !== currentMemberId) {
          setTypingLabel(isTyping && mName ? `${mName} sedang mengetik...` : null);
        }
      }
    });
  }, [selectedChannelId, currentMemberId, loadChannels, loadMessages]);

  const activeChannel = useMemo(
    () => channels.find((c) => c.id === selectedChannelId) ?? null,
    [channels, selectedChannelId],
  );

  const handleInputChange = (val: string) => {
    setMsgText(val);
    if (selectedChannelId) {
      realtimeClient.send({ type: 'typing', channelId: selectedChannelId, isTyping: val.length > 0 });
      if (typingTimeoutRef.current) window.clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = window.setTimeout(() => {
        realtimeClient.send({ type: 'typing', channelId: selectedChannelId, isTyping: false });
      }, 2200);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedChannelId || !msgText.trim() || sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await authFetch(`/api/chat/channels/${selectedChannelId}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          content: msgText.trim(),
          isSensitive: false,
          isPrivate: false,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal mengirim pesan.');
      const sent = json.message as CompactMessage;
      const aiReply = json.agentMessage as CompactMessage | null;
      setMessages((prev) => {
        const next = [...prev];
        if (sent && !next.some((m) => m.id === sent.id)) next.push(sent);
        if (aiReply && !next.some((m) => m.id === aiReply.id)) next.push(aiReply);
        return next;
      });
      setMsgText('');
      realtimeClient.send({ type: 'typing', channelId: selectedChannelId, isTyping: false });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengirim pesan.');
    } finally {
      setSending(false);
    }
  };

  const handleGenerateMinutes = async () => {
    if (!selectedChannelId || generatingMinutes) return;
    setGeneratingMinutes(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(`/api/chat/channels/${selectedChannelId}/minutes`, {
        method: 'POST',
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal menyusun notulen rapat AI.');
      setLatestMinute(json.minute as MeetingMinuteItem);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyusun notulen.');
    } finally {
      setGeneratingMinutes(false);
    }
  };

  const handleCreateTaskFromMessage = async (msg: CompactMessage) => {
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/tasks', {
        method: 'POST',
        body: JSON.stringify({
          title: msg.content.slice(0, 95),
          description: `Dibuat dari pesan ${msg.senderName} di ${activeChannel?.name ?? 'Chat Grup'}:\n${msg.content}`,
          priority: 'Sedang',
          status: 'Baru',
          sourceMessageId: msg.id,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal membuat tugas Kanban.');
      setNotice(`Tugas ${json.task?.code ?? ''} ditambahkan ke Papan Kanban.`);
      window.setTimeout(() => setNotice(null), 3500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membuat tugas.');
    }
  };

  // Minimized floating restore pill on top-left edge of fullscreen studio
  if (!isOpen) {
    return (
      <div className="pointer-events-none absolute left-3 top-3 z-30">
        <button
          type="button"
          onClick={onToggleOpen}
          className="pointer-events-auto inline-flex items-center gap-2 rounded-lg border border-[#243E59] bg-[#07111C]/95 px-3 py-2 text-xs font-semibold text-slate-100 shadow-lg transition-colors hover:border-teal-500/70 hover:text-teal-300"
          aria-label="Tampilkan panel Chat Grup"
        >
          <PanelLeftOpen className="h-4 w-4 text-teal-400" aria-hidden="true" />
          <span>Chat Grup</span>
          {unreadCount > 0 && (
            <span className="rounded bg-teal-500 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950">
              {unreadCount}
            </span>
          )}
        </button>
      </div>
    );
  }

  return (
    <aside
      aria-label="Panel Live Chat Grup"
      className="z-30 flex h-full w-[330px] shrink-0 flex-col border-r border-[#1C324A] bg-[#091522] sm:w-[365px]"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[#1C324A] px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <MessageSquare className="h-4 w-4 shrink-0 text-teal-400" aria-hidden="true" />
          <div className="min-w-0">
            <h3 className="truncate text-xs font-bold text-slate-100">Chat Grup Karyawan</h3>
            <p className="font-mono text-[10px] text-teal-400">{onlineCount} anggota daring</p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void handleGenerateMinutes()}
            disabled={generatingMinutes || !activeChannel}
            title="Susun Notulen Rapat AI dari kanal ini"
            className="inline-flex items-center gap-1 rounded-md border border-teal-500/40 bg-teal-500/10 px-2 py-1.5 text-[11px] font-medium text-teal-200 transition-colors hover:bg-teal-500/20 disabled:opacity-50"
          >
            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{generatingMinutes ? '...' : 'Notulen'}</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenFullChat(selectedChannelId)}
            title="Buka halaman Chat Grup lengkap"
            aria-label="Buka halaman Chat Grup lengkap"
            className="rounded-md border border-[#1C324A] bg-[#0D1B2A] p-1.5 text-slate-300 transition-colors hover:border-teal-500/60 hover:text-teal-300"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onToggleOpen}
            title="Perkecil panel Chat Grup"
            aria-label="Perkecil panel Chat Grup"
            className="inline-flex items-center gap-1 rounded-md border border-[#1C324A] bg-[#0D1B2A] px-2 py-1.5 text-[11px] font-medium text-slate-300 transition-colors hover:border-teal-500/60 hover:text-teal-300"
          >
            <PanelLeftClose className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Compact Channel Switcher */}
      <div className="border-b border-[#1C324A] bg-[#07111C] px-3 py-2">
        {loadingChannels ? (
          <p className="text-[11px] text-slate-400">Memuat kanal...</p>
        ) : (
          <div className="flex gap-1.5 overflow-x-auto pb-0.5">
            {channels.map((ch) => {
              const active = ch.id === selectedChannelId;
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => setSelectedChannelId(ch.id)}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-teal-500 text-slate-950 font-semibold'
                      : 'border border-[#1C324A] bg-[#0D1B2A] text-slate-300 hover:text-slate-100'
                  }`}
                >
                  {ch.isPrivate ? (
                    <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                  ) : (
                    <Hash className="h-3 w-3 shrink-0" aria-hidden="true" />
                  )}
                  <span className="max-w-[125px] truncate">{ch.name}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {error && (
        <div className="border-b border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-[11px] text-rose-200">
          {error}
        </div>
      )}
      {notice && (
        <div className="border-b border-teal-500/30 bg-teal-500/10 px-3 py-1.5 text-[11px] text-teal-200">
          {notice}
        </div>
      )}
      {latestMinute && (
        <div className="border-b border-teal-500/40 bg-[#0D2333] p-3 text-[11px] text-slate-200 space-y-1.5">
          <div className="flex items-start justify-between gap-2">
            <span className="font-bold text-teal-300">{latestMinute.title}</span>
            <button
              type="button"
              onClick={() => setLatestMinute(null)}
              aria-label="Tutup notulen"
              className="text-slate-400 hover:text-slate-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="leading-relaxed text-slate-300">{latestMinute.summary}</p>
          {latestMinute.decisions.length > 0 && (
            <ul className="list-disc pl-4 text-slate-300 space-y-0.5">
              {latestMinute.decisions.slice(0, 3).map((d, i) => (
                <li key={i}>{d}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Messages Stream */}
      <div className="flex-1 space-y-2.5 overflow-y-auto bg-[#07111C] p-3">
        {loadingMsgs ? (
          <p className="py-6 text-center text-xs text-slate-400">Memuat pesan...</p>
        ) : messages.length === 0 ? (
          <p className="py-8 text-center text-xs text-slate-400">
            Belum ada pesan di kanal ini. Mulai koordinasi tim sekarang.
          </p>
        ) : (
          messages.map((msg) => {
            const isAgent = msg.senderAgentId !== null;
            return (
              <div
                key={msg.id}
                className={`rounded-lg border p-2.5 text-xs ${
                  isAgent
                    ? 'border-teal-500/35 bg-[#0E2233]'
                    : 'border-[#1C324A] bg-[#0D1B2A]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {isAgent && <Bot className="h-3 w-3 shrink-0 text-teal-400" aria-hidden="true" />}
                    <span className="truncate font-semibold text-slate-100">{msg.senderName}</span>
                    {msg.messageType && msg.messageType !== 'text' && (
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase ${
                          msg.messageType === 'handoff'
                            ? 'bg-sky-500/20 text-sky-300'
                            : msg.messageType === 'artifact'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : msg.messageType === 'approval'
                                ? 'bg-orange-500/20 text-orange-300'
                                : 'bg-violet-500/20 text-violet-300'
                        }`}
                      >
                        {msg.messageType}
                      </span>
                    )}
                  </div>
                  <span className="shrink-0 font-mono text-[10px] text-slate-500 tabular-nums">
                    {formatShortTime(msg.createdAt)}
                  </span>
                </div>
                <div className="text-[10px] text-slate-400">{msg.senderRoleLabel}</div>
                <p className="mt-1.5 whitespace-pre-line text-xs leading-relaxed text-slate-200">
                  {msg.content}
                </p>
                {msg.citations && msg.citations.length > 0 && (
                  <div className="mt-1.5 border-t border-[#1C324A] pt-1 text-[10px] text-teal-300">
                    Sumber: {msg.citations.map((c) => c.code ?? c.title).join(', ')}
                  </div>
                )}
                {canWrite && !msg.isPrivate && !msg.isSensitive && (
                  <div className="mt-1.5 flex justify-end">
                    <button
                      type="button"
                      onClick={() => void handleCreateTaskFromMessage(msg)}
                      className="inline-flex items-center gap-1 rounded border border-[#1C324A] bg-[#07111C] px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-teal-500/50 hover:text-teal-300"
                    >
                      <CheckSquare className="h-2.5 w-2.5" aria-hidden="true" />
                      <span>Jadikan Tugas</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Composer */}
      <form onSubmit={handleSend} className="border-t border-[#1C324A] bg-[#091522] p-3 space-y-2">
        {typingLabel && <div className="text-[10px] text-teal-400">{typingLabel}</div>}

        <div className="flex flex-wrap items-center gap-1">
          {['@AI-Chief-Coordinator', '@Agen-Proyek', '@Agen-HR', '@Agen-Admin'].map((mention) => (
            <button
              key={mention}
              type="button"
              onClick={() =>
                handleInputChange(msgText ? `${msgText} ${mention} ` : `${mention} `)
              }
              className="rounded border border-[#1C324A] bg-[#07111C] px-1.5 py-0.5 font-mono text-[10px] text-teal-300 hover:border-teal-500/60"
            >
              {mention}
            </button>
          ))}
        </div>

        <div className="flex gap-1.5">
          <input
            value={msgText}
            onChange={(e) => handleInputChange(e.target.value)}
            disabled={!canWrite || sending || !activeChannel}
            placeholder={
              canWrite
                ? `Kirim pesan ke ${activeChannel?.name ?? 'grup'}...`
                : 'Hanya izin baca'
            }
            className="min-w-0 flex-1 rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={!canWrite || sending || !msgText.trim()}
            aria-label="Kirim pesan"
            className="inline-flex shrink-0 items-center justify-center rounded-lg bg-teal-500 px-3 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-400 disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </form>
    </aside>
  );
}
