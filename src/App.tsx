import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Activity,
  Bell,
  Building2,
  Cpu,
  Eye,
  GitBranchPlus,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Network,
  Search,
  Server,
  Settings,
  X,
} from 'lucide-react';
import {
  auth,
  authFetch,
  logOut,
  setPreviewMemberHeader,
} from './lib/firebase.ts';
import { realtimeClient } from './lib/realtime-client.ts';
import type { DashboardPayload, NavRoute, SessionProfile } from './shared/types.ts';
import { LoginScreen } from './components/LoginScreen.tsx';
import {
  DashboardView,
  type DashboardNavigationIntent,
} from './components/DashboardView.tsx';
import { OfficePusatView, type OfficeTab } from './components/OfficePusatView.tsx';
import { ChatGrupView } from './components/ChatGrupView.tsx';
import { NeuralNetworkView } from './components/NeuralNetworkView.tsx';
import { TambahCabangView } from './components/TambahCabangView.tsx';
import { AktivitasView } from './components/AktivitasView.tsx';
import { ServerPusatView } from './components/ServerPusatView.tsx';
import { PengaturanView } from './components/PengaturanView.tsx';
import { CommandCenterView } from './components/CommandCenterView.tsx';
import {
  AccessDeniedState,
  ErrorState,
  LoadingState,
  formatShortTime,
} from './components/PageState.tsx';

const NAV_ITEMS: Array<{
  route: NavRoute;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { route: 'dashboard', label: 'Dashboard', Icon: LayoutDashboard },
  { route: 'command-center', label: 'Command Center', Icon: Cpu },
  { route: 'neural-network', label: 'Neural Network', Icon: Network },
  { route: 'office-pusat', label: 'Office Pusat', Icon: Building2 },
  { route: 'chat-grup', label: 'Chat Grup', Icon: MessageSquare },
  { route: 'tambah-cabang', label: 'Tambah Cabang', Icon: GitBranchPlus },
  { route: 'aktivitas', label: 'Aktivitas', Icon: Activity },
  { route: 'server-pusat', label: 'Server Pusat', Icon: Server },
  { route: 'pengaturan', label: 'Pengaturan', Icon: Settings },
];

interface SearchResultItem {
  type: string;
  code: string;
  title: string;
  subtitle: string;
  route: NavRoute;
}

const PREFS_KEY = 'office_ai_a11y_prefs';

function loadA11yPrefs(): { reducedMotion: boolean; default2D: boolean } {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) {
      return {
        reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
        default2D: false,
      };
    }
    const parsed = JSON.parse(raw) as { reducedMotion?: boolean; default2D?: boolean };
    return {
      reducedMotion: Boolean(parsed.reducedMotion),
      default2D: Boolean(parsed.default2D),
    };
  } catch {
    return { reducedMotion: false, default2D: false };
  }
}

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);

  const [session, setSession] = useState<SessionProfile | null>(null);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [previewMemberId, setPreviewMemberId] = useState<number | null>(null);

  const [activeRoute, setActiveRoute] = useState<NavRoute>('dashboard');
  const [officeTab, setOfficeTab] = useState<OfficeTab>('live');
  const [officeFilter, setOfficeFilter] = useState<string | undefined>(undefined);
  const [neuralFilter, setNeuralFilter] = useState<string | undefined>(undefined);
  const [focusedChannelId, setFocusedChannelId] = useState<number | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Scoped header search
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResultItem[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);

  // Notifications popover
  const [notifications, setNotifications] = useState<DashboardPayload['notifications']>([]);
  const [notifOpen, setNotifOpen] = useState(false);
  const notifRef = useRef<HTMLDivElement | null>(null);

  // Accessibility prefs
  const [a11y, setA11y] = useState(loadA11yPrefs);

  const updateA11y = (next: { reducedMotion: boolean; default2D: boolean }) => {
    setA11y(next);
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  };

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
      if (!user) {
        setSession(null);
        setPreviewMemberId(null);
        setPreviewMemberHeader(null);
        realtimeClient.disconnect();
      }
    });
    return unsub;
  }, []);

  const fetchSession = useCallback(async () => {
    if (!auth.currentUser) return;
    setSessionLoading(true);
    setSessionError(null);
    try {
      const res = await authFetch('/api/session');
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || 'Gagal memuat sesi Office AI.');
      }
      const profile = json as SessionProfile;
      setSession(profile);
      setActiveRoute((prev) => {
        if (profile.allowedRoutes.includes(prev)) return prev;
        return profile.allowedRoutes[0] ?? 'office-pusat';
      });
    } catch (err) {
      setSessionError(err instanceof Error ? err.message : 'Gagal terhubung ke server Office AI.');
    } finally {
      setSessionLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!firebaseUser) return;
    setPreviewMemberHeader(previewMemberId);
    void fetchSession();
    void realtimeClient.connect();
    return () => {
      realtimeClient.disconnect();
    };
  }, [firebaseUser, previewMemberId, fetchSession]);

  // Close popovers on outside click
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  // Debounced scoped search
  useEffect(() => {
    if (!session) return;
    const trimmed = searchQuery.trim();
    if (trimmed.length < 2) {
      setSearchResults([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const res = await authFetch(`/api/search?q=${encodeURIComponent(trimmed)}`);
        if (!res.ok) return;
        const json = await res.json();
        setSearchResults((json.results ?? []) as SearchResultItem[]);
        setSearchOpen(true);
      } catch {
        // ignore transient search errors
      }
    }, 260);
    return () => window.clearTimeout(timer);
  }, [searchQuery, session]);

  const visibleNavItems = useMemo(() => {
    if (!session) return [];
    const allowed = new Set(session.allowedRoutes);
    return NAV_ITEMS.filter((item) => allowed.has(item.route));
  }, [session]);

  const handleDashboardNavigate = useCallback((intent: DashboardNavigationIntent) => {
    if (intent.route === 'office-pusat') {
      setOfficeTab(intent.officeTab ?? 'live');
      setOfficeFilter(intent.filter);
    } else if (intent.route === 'neural-network') {
      setNeuralFilter(intent.filter);
    }
    setActiveRoute(intent.route);
    setMobileNavOpen(false);
  }, []);

  const handleOpenChatChannel = useCallback((channelId: number | null) => {
    setFocusedChannelId(channelId);
    setActiveRoute('chat-grup');
    setMobileNavOpen(false);
  }, []);

  const handleSearchSelect = (item: SearchResultItem) => {
    setSearchOpen(false);
    setSearchQuery('');
    if (item.route === 'office-pusat') {
      if (item.type === 'Proyek') setOfficeTab('projects');
      else if (item.type === 'Isu') setOfficeTab('issues');
      else if (item.type === 'Dokumen') setOfficeTab('documents');
    }
    setActiveRoute(item.route);
  };

  const handleRolePreviewChange = (rawVal: string) => {
    if (!rawVal) {
      setPreviewMemberId(null);
      setPreviewMemberHeader(null);
    } else {
      const id = Number(rawVal);
      setPreviewMemberId(id);
      setPreviewMemberHeader(id);
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#07111C] px-6 py-10">
        <div className="mx-auto max-w-5xl">
          <LoadingState label="Menyiapkan sesi autentikasi Office AI..." />
        </div>
      </div>
    );
  }

  if (!firebaseUser) {
    return <LoginScreen />;
  }

  if (sessionLoading && !session) {
    return (
      <div className="min-h-screen bg-[#07111C] px-6 py-10">
        <div className="mx-auto max-w-5xl">
          <LoadingState label="Memuat ruang kerja Office Pusat dan hak akses..." />
        </div>
      </div>
    );
  }

  if (sessionError && !session) {
    return (
      <div className="min-h-screen bg-[#07111C] px-6 py-12">
        <div className="mx-auto max-w-xl space-y-4">
          <ErrorState
            title="Tidak dapat memuat sesi Office AI"
            message={sessionError}
            onRetry={fetchSession}
          />
          <button
            type="button"
            onClick={() => void logOut()}
            className="text-xs text-slate-400 underline hover:text-slate-200"
          >
            Keluar dari akun Google
          </button>
        </div>
      </div>
    );
  }

  if (!session) return null;

  const isRouteAllowed = session.allowedRoutes.includes(activeRoute);
  const currentNavMeta = NAV_ITEMS.find((n) => n.route === activeRoute);

  const renderMainContent = () => {
    if (!isRouteAllowed) {
      return (
        <AccessDeniedState
          resourceLabel={currentNavMeta?.label ?? activeRoute}
          roleLabel={`${session.effectiveMember.fullName} (${session.effectiveMember.jobRoleName})`}
          onReturnHome={() => setActiveRoute(session.allowedRoutes[0] ?? 'office-pusat')}
        />
      );
    }

    switch (activeRoute) {
      case 'dashboard':
        return (
          <DashboardView
            session={session}
            onNavigate={handleDashboardNavigate}
            onNotificationsLoaded={setNotifications}
          />
        );
      case 'command-center':
        return (
          <CommandCenterView
            session={session}
            onOpenChatChannel={handleOpenChatChannel}
          />
        );
      case 'neural-network':
        return (
          <NeuralNetworkView
            key={`nn-${session.effectiveMember.id}-${neuralFilter ?? 'all'}`}
            session={session}
            initialFilter={neuralFilter}
            default2D={a11y.default2D}
            reducedMotion={a11y.reducedMotion}
          />
        );
      case 'office-pusat':
        return (
          <OfficePusatView
            key={`office-${session.effectiveMember.id}-${officeTab}-${officeFilter ?? 'all'}`}
            session={session}
            initialTab={officeTab}
            initialFilter={officeFilter}
            default2D={a11y.default2D}
            reducedMotion={a11y.reducedMotion}
            onOpenChatChannel={handleOpenChatChannel}
          />
        );
      case 'chat-grup':
        return (
          <ChatGrupView
            key={`chat-${session.effectiveMember.id}-${focusedChannelId ?? 'default'}`}
            session={session}
            initialChannelId={focusedChannelId}
          />
        );
      case 'tambah-cabang':
        return <TambahCabangView session={session} />;
      case 'aktivitas':
        return <AktivitasView session={session} />;
      case 'server-pusat':
        return <ServerPusatView session={session} />;
      case 'pengaturan':
        return (
          <PengaturanView
            session={session}
            reducedMotion={a11y.reducedMotion}
            default2D={a11y.default2D}
            onChangeAccessibility={updateA11y}
            onOrganizationUpdated={fetchSession}
          />
        );
      default:
        return null;
    }
  };

  return (
    <div className="flex min-h-screen bg-[#07111C] text-slate-100">
      {/* Desktop Left Sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-[#1C324A] bg-[#0A1624] lg:flex">
        <div className="flex h-16 items-center gap-3 border-b border-[#1C324A] px-5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-teal-500/40 bg-teal-500/10 text-teal-400">
            <Network className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="truncate font-display text-sm font-bold tracking-tight text-slate-50">
              Office AI
            </div>
            <div className="truncate text-[11px] text-slate-400">
              {session.organization.name}
            </div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4" aria-label="Menu utama">
          {visibleNavItems.map(({ route, label, Icon }) => {
            const active = activeRoute === route;
            return (
              <button
                key={route}
                type="button"
                onClick={() => {
                  setOfficeFilter(undefined);
                  setNeuralFilter(undefined);
                  setActiveRoute(route);
                }}
                aria-current={active ? 'page' : undefined}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                  active
                    ? 'bg-teal-500/15 text-teal-300'
                    : 'text-slate-300 hover:bg-[#122436]/70 hover:text-slate-100'
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${active ? 'text-teal-400' : 'text-slate-400'}`}
                  aria-hidden="true"
                />
                <span className="truncate">{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-[#1C324A] p-4">
          <div className="text-xs font-semibold text-slate-100 truncate">
            {session.effectiveMember.fullName}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-400 truncate">
            {session.effectiveMember.jobRoleName} · {session.effectiveMember.department}
          </div>
          <button
            type="button"
            onClick={() => void logOut()}
            className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-[#243E59] bg-[#0D1B2A] px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-rose-500/40 hover:text-rose-300"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Keluar</span>
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-950/70"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 flex w-72 max-w-[82vw] flex-col border-r border-[#1C324A] bg-[#0A1624]">
            <div className="flex h-14 items-center justify-between border-b border-[#1C324A] px-4">
              <div className="flex items-center gap-2.5">
                <Network className="h-4 w-4 text-teal-400" aria-hidden="true" />
                <span className="font-display text-sm font-bold text-slate-50">Office AI</span>
              </div>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Tutup menu"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-[#122436] hover:text-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
              {visibleNavItems.map(({ route, label, Icon }) => {
                const active = activeRoute === route;
                return (
                  <button
                    key={route}
                    type="button"
                    onClick={() => {
                      setActiveRoute(route);
                      setMobileNavOpen(false);
                    }}
                    className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium ${
                      active
                        ? 'bg-teal-500/15 text-teal-300'
                        : 'text-slate-300 hover:bg-[#122436]/70'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="border-t border-[#1C324A] p-4">
              <button
                type="button"
                onClick={() => void logOut()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-[#243E59] bg-[#0D1B2A] px-3 py-2 text-xs font-medium text-slate-300"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Keluar</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-[#1C324A] bg-[#07111C]/95 px-4 lg:h-16 lg:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Buka navigasi"
              className="rounded-lg border border-[#1C324A] bg-[#0D1B2A] p-2 text-slate-300 hover:text-teal-300 lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>

            {/* Scoped Global Search */}
            <div ref={searchBoxRef} className="relative w-44 sm:w-72 md:w-80">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onFocus={() => {
                  if (searchResults.length > 0) setSearchOpen(true);
                }}
                placeholder="Cari proyek, isu, dokumen, pengetahuan..."
                className="w-full rounded-lg border border-[#1C324A] bg-[#0D1B2A] py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-teal-500 focus:outline-none"
              />
              {searchOpen && searchQuery.trim().length >= 2 && (
                <div className="absolute left-0 right-0 top-full z-40 mt-1.5 max-h-80 overflow-y-auto rounded-xl border border-[#243E59] bg-[#0D1B2A] p-1.5 shadow-xl">
                  {searchResults.length === 0 ? (
                    <div className="px-3 py-4 text-center text-xs text-slate-400">
                      Tidak ada hasil berizin untuk "{searchQuery.trim()}".
                    </div>
                  ) : (
                    searchResults.map((res, idx) => (
                      <button
                        key={`${res.code}-${idx}`}
                        type="button"
                        onClick={() => handleSearchSelect(res)}
                        className="flex w-full items-start justify-between gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-[#122436]"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-slate-100">
                            {res.title}
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-400">
                            {res.type} · <span className="font-mono text-teal-400">{res.code}</span>{' '}
                            · {res.subtitle}
                          </div>
                        </div>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Right Controls: Owner Role Preview + Notifications */}
          <div className="flex items-center gap-2.5">
            {session.actualUser.isOwner && (
              <div className="hidden items-center gap-1.5 rounded-lg border border-[#1C324A] bg-[#0D1B2A] px-2.5 py-1 sm:flex">
                <Eye className="h-3.5 w-3.5 text-teal-400" aria-hidden="true" />
                <label htmlFor="role-preview-select" className="sr-only">
                  Pratinjau Peran Karyawan
                </label>
                <select
                  id="role-preview-select"
                  value={previewMemberId === null ? '' : String(previewMemberId)}
                  onChange={(e) => handleRolePreviewChange(e.target.value)}
                  className="bg-transparent text-xs text-slate-200 focus:outline-none"
                >
                  <option value="" className="bg-[#0D1B2A]">
                    Mode Owner (Akses Penuh)
                  </option>
                  {session.previewableMembers
                    .filter((m) => !m.isOwner)
                    .map((m) => (
                      <option key={m.id} value={String(m.id)} className="bg-[#0D1B2A]">
                        Pratinjau: {m.fullName} ({m.jobRoleName})
                      </option>
                    ))}
                </select>
              </div>
            )}

            {/* Scoped Notifications Popover */}
            <div ref={notifRef} className="relative">
              <button
                type="button"
                onClick={() => setNotifOpen((prev) => !prev)}
                aria-label="Notifikasi penting"
                className="relative flex h-8 w-8 items-center justify-center rounded-lg border border-[#1C324A] bg-[#0D1B2A] text-slate-300 transition-colors hover:border-teal-500/50 hover:text-teal-300"
              >
                <Bell className="h-4 w-4" aria-hidden="true" />
                {notifications.length > 0 && (
                  <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-teal-500 px-1 font-mono text-[10px] font-bold text-slate-950 tabular-nums">
                    {notifications.length}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 top-full z-40 mt-2 w-80 max-w-[90vw] rounded-xl border border-[#243E59] bg-[#0D1B2A] shadow-xl">
                  <div className="flex items-center justify-between border-b border-[#1C324A] px-4 py-3">
                    <span className="text-xs font-semibold text-slate-100">
                      Notifikasi Tata Kelola
                    </span>
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                      {notifications.length} item
                    </span>
                  </div>
                  <div className="max-h-80 overflow-y-auto divide-y divide-[#1C324A]">
                    {notifications.length === 0 ? (
                      <div className="px-4 py-6 text-center text-xs text-slate-400">
                        Tidak ada persetujuan, isu kritis, atau gangguan yang tertunda.
                      </div>
                    ) : (
                      notifications.map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => {
                            setNotifOpen(false);
                            setActiveRoute(n.route);
                          }}
                          className="block w-full px-4 py-3 text-left transition-colors hover:bg-[#122436]"
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="font-medium text-teal-400">{n.category}</span>
                            <span className="font-mono text-slate-500 tabular-nums">
                              {formatShortTime(n.createdAt)}
                            </span>
                          </div>
                          <div className="mt-1 text-xs font-semibold text-slate-100">{n.title}</div>
                          <div className="mt-0.5 line-clamp-2 text-[11px] text-slate-400">
                            {n.detail}
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Active Role Preview Banner */}
        {session.isPreviewing && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-200 lg:px-6">
            <div>
              <strong>Mode Pratinjau Peran Aktif:</strong> Anda meninjau aplikasi sebagai{' '}
              <span className="font-semibold text-amber-100">
                {session.effectiveMember.fullName} ({session.effectiveMember.jobRoleName})
              </span>
              . Otorisasi server deny-by-default sedang diterapkan penuh.
            </div>
            <button
              type="button"
              onClick={() => handleRolePreviewChange('')}
              className="rounded-md bg-amber-400 px-3 py-1 font-semibold text-slate-950 transition-colors hover:bg-amber-300 whitespace-nowrap"
            >
              Kembali ke Mode Owner
            </button>
          </div>
        )}

        {/* Main Workspace Container */}
        <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-6 lg:px-6">
          {renderMainContent()}
        </main>
      </div>
    </div>
  );
}
