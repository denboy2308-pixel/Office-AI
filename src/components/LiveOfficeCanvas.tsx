import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  Bell,
  Bot,
  Box,
  Building2,
  ChevronDown,
  ChevronUp,
  Clock,
  Map as MapIcon,
  Maximize2,
  MessageSquare,
  Minimize2,
  Palette,
  Pause,
  Play,
  RotateCcw,
  Save,
  Settings2,
  Shield,
  User,
  UserPlus,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { realtimeClient } from '../lib/realtime-client.ts';
import type {
  LiveOfficeActor,
  OfficeBuildingOption,
  StudioPreferences,
  WhiteboardStats,
} from '../shared/types.ts';
import { StudioChatDrawer } from './StudioChatDrawer.tsx';
import {
  AVATAR_STYLE_OPTIONS,
  ROOM_CAMERA_PRESETS,
  STUDIO_ANCHORS,
  STUDIO_THEME_PRESETS,
  buildAgentCompanionCharacter,
  buildArchitecturalOfficeDiorama,
  buildRealisticHumanCharacter,
  createOverheadLabelSprite,
  createSpeechBubbleSprite,
  getNextScheduleReminder,
  resolveAvatarShirtHex,
  resolveDeviceRoutine,
  type ActiveRoutine,
  type BuiltStudio,
  type RoomAnchor,
  type RoutineMode,
} from './office3d/officeStudioBuilder.ts';

interface SimActorState {
  id: string;
  kind: 'human' | 'agent';
  x: number;
  z: number;
  targetX: number;
  targetZ: number;
  targetFacing: number;
  facing: number;
  targetPose: RoomAnchor['pose'];
  activePose: RoomAnchor['pose'] | 'walking';
  swimOriginX: number;
  swimOriginZ: number;
  phaseOffset: number;
  walkPhase: number;
  isMoving: boolean;
}

function detectSoftwareGl(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function getActorRoutineAnchor(
  actor: LiveOfficeActor,
  humanIndex: number,
  agentIndex: number,
  routine: ActiveRoutine,
  humanDeskMap: Map<number, { x: number; z: number }>,
): { x: number; z: number; facing: number; pose: RoomAnchor['pose'] } {
  if (actor.kind === 'agent') {
    // Dedicated employee agent hovers cleanly beside their assigned employee's desk
    if (actor.assignedMemberId && humanDeskMap.has(actor.assignedMemberId)) {
      const ownerPos = humanDeskMap.get(actor.assignedMemberId)!;
      return {
        x: ownerPos.x + 1.05,
        z: ownerPos.z - 0.55,
        facing: -0.6,
        pose: 'standing',
      };
    }
    const station = STUDIO_ANCHORS.aiStations[agentIndex % STUDIO_ANCHORS.aiStations.length];
    return {
      x: station.x,
      z: station.z,
      facing: station.facing,
      pose: 'standing',
    };
  }

  // Human employee routine assignments
  if (routine === 'meeting') {
    const seat = STUDIO_ANCHORS.meetingSeats[humanIndex % STUDIO_ANCHORS.meetingSeats.length];
    return { x: seat.x, z: seat.z, facing: seat.facing, pose: 'seated' };
  }

  if (routine === 'sholat') {
    const mat = STUDIO_ANCHORS.musholaMats[humanIndex % STUDIO_ANCHORS.musholaMats.length];
    return { x: mat.x, z: mat.z, facing: mat.facing, pose: 'praying' };
  }

  if (routine === 'canteen') {
    const seat = STUDIO_ANCHORS.canteenSeats[humanIndex % STUDIO_ANCHORS.canteenSeats.length];
    return { x: seat.x, z: seat.z, facing: seat.facing, pose: 'seated' };
  }

  if (routine === 'swim') {
    const spot = STUDIO_ANCHORS.poolSpots[humanIndex % STUDIO_ANCHORS.poolSpots.length];
    return { x: spot.x, z: spot.z, facing: spot.facing, pose: spot.pose };
  }

  // Default: 'work' -> Owner sits in Ruang Owner, Reception/Admin at Reception or assigned cubicle desk
  if (actor.isOwner) {
    const d = STUDIO_ANCHORS.ownerDesk;
    return { x: d.seatX, z: d.seatZ, facing: d.facing, pose: 'seated' };
  }

  if (actor.deskSlot === 1 || actor.roleName.toLowerCase().includes('admin')) {
    // Place first admin/receptionist at reception desk if slot 1
    if (actor.deskSlot === 1) {
      const d = STUDIO_ANCHORS.receptionDesk;
      return { x: d.seatX, z: d.seatZ, facing: d.facing, pose: 'seated' };
    }
  }

  const slotIdx =
    typeof actor.deskSlot === 'number' && actor.deskSlot >= 2
      ? (actor.deskSlot - 2) % STUDIO_ANCHORS.workDesks.length
      : humanIndex % STUDIO_ANCHORS.workDesks.length;
  const desk = STUDIO_ANCHORS.workDesks[slotIdx];
  return { x: desk.seatX, z: desk.seatZ, facing: desk.facing, pose: 'seated' };
}

function describeActorLiveAction(
  actor: LiveOfficeActor,
  routine: ActiveRoutine,
  pose: RoomAnchor['pose'] | 'walking',
): string {
  if (actor.kind === 'agent') {
    const statePrefix = actor.liveState ? `[${actor.liveState}] ` : '';
    const taskSuffix = actor.activeTaskCode ? ` (${actor.activeTaskCode})` : '';
    return `${statePrefix}${actor.currentActivity}${taskSuffix}`;
  }
  if (pose === 'walking') return 'Berjalan menuju ruangan aktivitas berikutnya';
  if (routine === 'sholat') return 'Melaksanakan sholat tenang di Mushola';
  if (routine === 'meeting') return 'Berkumpul rapat koordinasi di Ruang Rapat';
  if (routine === 'canteen') return 'Istirahat dan bersantap bersama di Kantin';
  if (routine === 'swim') {
    return pose === 'swimming'
      ? 'Berenang santai di Kolam Renang Office Pusat'
      : 'Bersantai di kursi teras Kolam Renang';
  }
  if (actor.isOwner) return 'Memantau operasional dari meja kerja Ruang Owner';
  return `Bekerja fokus di meja komputer (${actor.roleName})`;
}

const ROUTINE_BUTTONS: Array<{ id: RoutineMode; label: string }> = [
  { id: 'auto', label: 'Otomatis Jam Nyata' },
  { id: 'work', label: 'Kerja' },
  { id: 'meeting', label: 'Rapat' },
  { id: 'sholat', label: 'Sholat' },
  { id: 'canteen', label: 'Kantin' },
  { id: 'swim', label: 'Berenang' },
];

export interface StudioAgentPacketLink {
  id: number;
  fromAgentId: number;
  toAgentId: number;
  purpose: string;
  approvalStatus: string;
}

export function LiveOfficeCanvas({
  actors,
  default2D = false,
  reducedMotion = false,
  isOwner = false,
  canWriteChat = true,
  currentMemberId = 0,
  officeCity = 'Jakarta',
  whiteboardStats,
  agentPackets = [],
  studioPreferences,
  buildings = [],
  activeOfficeId,
  onSelectOffice,
  onSaveStudioPreferences,
  onUpdateMemberStyle,
  onOpenChatChannel,
  onAddEmployee,
  onManageEmployee,
}: {
  actors: LiveOfficeActor[];
  default2D?: boolean;
  reducedMotion?: boolean;
  isOwner?: boolean;
  canWriteChat?: boolean;
  currentMemberId?: number;
  officeCity?: string;
  whiteboardStats?: WhiteboardStats;
  agentPackets?: StudioAgentPacketLink[];
  studioPreferences?: StudioPreferences;
  buildings?: OfficeBuildingOption[];
  activeOfficeId?: number;
  onSelectOffice?: (officeId: number) => void;
  onSaveStudioPreferences?: (prefs: StudioPreferences) => Promise<void>;
  onUpdateMemberStyle?: (memberId: number, patch: { deskSlot?: number; avatarStyle?: string }) => Promise<void>;
  onOpenChatChannel: (channelId: number | null) => void;
  onAddEmployee?: () => void;
  onManageEmployee?: (memberId: number) => void;
}) {
  const [mode, setMode] = useState<'3d' | '2d'>(default2D ? '2d' : '3d');
  const [paused, setPaused] = useState(false);
  const [routineMode, setRoutineMode] = useState<RoutineMode>('auto');
  const [activeCameraPreset, setActiveCameraPreset] = useState<string>('overview');
  const [dockExpanded, setDockExpanded] = useState(true);
  const [showLabels, setShowLabels] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [chatDrawerOpen, setChatDrawerOpen] = useState(true);
  const [showFsInspector, setShowFsInspector] = useState(false);
  const [showThemePanel, setShowThemePanel] = useState(false);
  const [savingTheme, setSavingTheme] = useState(false);
  const [savingStyle, setSavingStyle] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(actors[0]?.id ?? null);
  const [nowTick, setNowTick] = useState(() => new Date());
  const [positions2D, setPositions2D] = useState<
    Record<string, { x: number; z: number; pose: string }>
  >({});

  // Local live theme draft synced from persisted studioPreferences
  const [themeDraft, setThemeDraft] = useState<StudioPreferences>({
    officeId: studioPreferences?.officeId ?? activeOfficeId ?? 1,
    themePreset: studioPreferences?.themePreset ?? 'Ungu Muda & Abu',
    wallHex: studioPreferences?.wallHex ?? '#C8BDD8',
    floorHex: studioPreferences?.floorHex ?? '#D2D5DA',
    backdropHex: studioPreferences?.backdropHex ?? '#090B10',
    brightness: studioPreferences?.brightness ?? 0.82,
  });

  useEffect(() => {
    if (studioPreferences) {
      setThemeDraft({
        officeId: studioPreferences.officeId,
        themePreset: studioPreferences.themePreset,
        wallHex: studioPreferences.wallHex,
        floorHex: studioPreferences.floorHex,
        backdropHex: studioPreferences.backdropHex,
        brightness: studioPreferences.brightness,
      });
    }
  }, [studioPreferences]);

  const routineInfo = useMemo(
    () => resolveDeviceRoutine(nowTick, routineMode, officeCity),
    [nowTick, routineMode, officeCity],
  );

  const nextReminder = useMemo(
    () => getNextScheduleReminder(nowTick, officeCity),
    [nowTick, officeCity],
  );

  // Real device clock tick every 10 seconds
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(new Date()), 10000);
    return () => window.clearInterval(id);
  }, []);

  // Allow pressing Escape to exit fullscreen smoothly (when not typing in an input)
  useEffect(() => {
    if (!isFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const tag = (document.activeElement?.tagName ?? '').toLowerCase();
        if (tag !== 'input' && tag !== 'textarea') {
          setIsFullscreen(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullscreen]);

  // Refs for stable Three.js lifecycle
  const mountRef = useRef<HTMLDivElement | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const studioRef = useRef<BuiltStudio | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const desiredCamPosRef = useRef<THREE.Vector3 | null>(null);
  const desiredCamTargetRef = useRef<THREE.Vector3 | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;
  const showLabelsRef = useRef(showLabels);
  showLabelsRef.current = showLabels;
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const routineInfoRef = useRef(routineInfo);
  routineInfoRef.current = routineInfo;
  const themeDraftRef = useRef(themeDraft);
  themeDraftRef.current = themeDraft;
  const agentPacketsRef = useRef(agentPackets);
  agentPacketsRef.current = agentPackets;

  // Live 3D speech bubble queue: actorId -> { text, isAgent, expiresAt }
  const pendingBubblesRef = useRef<
    Map<string, { text: string; isAgent: boolean; expiresAt: number; version: number }>
  >(new Map());
  const bubbleCounterRef = useRef(0);

  // Subscribe to WebSocket chat & agent events to spawn floating 3D speech bubbles over characters (#1)
  useEffect(() => {
    return realtimeClient.subscribe((evt) => {
      if (evt.type === 'message:created') {
        const msg = evt.payload['message'] as
          | { senderMemberId?: number | null; senderAgentId?: number | null; content?: string }
          | undefined;
        if (!msg?.content) return;
        const actorId = msg.senderAgentId
          ? `agent-${msg.senderAgentId}`
          : msg.senderMemberId
            ? `human-${msg.senderMemberId}`
            : null;
        if (actorId) {
          bubbleCounterRef.current += 1;
          pendingBubblesRef.current.set(actorId, {
            text: msg.content,
            isAgent: Boolean(msg.senderAgentId),
            expiresAt: performance.now() + 12000,
            version: bubbleCounterRef.current,
          });
        }
      } else if (evt.type === 'agent:updated') {
        const aId = evt.payload['agentId'] as number | undefined;
        const liveState = evt.payload['liveState'] as string | undefined;
        const currentActivity = evt.payload['currentActivity'] as string | undefined;
        if (aId && (currentActivity || liveState)) {
          bubbleCounterRef.current += 1;
          pendingBubblesRef.current.set(`agent-${aId}`, {
            text: liveState ? `[${liveState}] ${currentActivity ?? ''}`.trim() : (currentActivity ?? ''),
            isAgent: true,
            expiresAt: performance.now() + 10000,
            version: bubbleCounterRef.current,
          });
        }
      } else if (evt.type === 'autonomous:handoff_updated') {
        const fromId = evt.payload['fromAgentId'] as number | undefined;
        const status = evt.payload['status'] as string | undefined;
        if (fromId) {
          bubbleCounterRef.current += 1;
          pendingBubblesRef.current.set(`agent-${fromId}`, {
            text: `[Communicating] Delegasi tugas (${status ?? 'ACTIVE'})`,
            isAgent: true,
            expiresAt: performance.now() + 10000,
            version: bubbleCounterRef.current,
          });
        }
      } else if (evt.type === 'studio:updated') {
        const prefs = evt.payload['preferences'] as StudioPreferences | undefined;
        if (prefs && (!activeOfficeId || prefs.officeId === activeOfficeId)) {
          setThemeDraft(prefs);
        }
      }
    });
  }, [activeOfficeId]);

  // Apply live whiteboard stats update whenever data changes (#6)
  useEffect(() => {
    if (whiteboardStats && studioRef.current) {
      studioRef.current.updateWhiteboard(whiteboardStats);
    }
  }, [whiteboardStats]);

  // Apply live studio wall/floor/exposure theme changes immediately (#9)
  useEffect(() => {
    if (studioRef.current) {
      studioRef.current.applyTheme(themeDraft.wallHex, themeDraft.floorHex);
    }
    if (rendererRef.current) {
      rendererRef.current.toneMappingExposure = themeDraft.brightness;
    }
  }, [themeDraft.wallHex, themeDraft.floorHex, themeDraft.brightness]);

  // Map each human's desk position so their dedicated agent can hover nearby
  const humanDeskMap = useMemo(() => {
    const map = new Map<number, { x: number; z: number }>();
    let hIdx = 0;
    actors.forEach((a) => {
      if (a.kind !== 'human') return;
      if (a.isOwner) {
        map.set(a.entityId, {
          x: STUDIO_ANCHORS.ownerDesk.seatX,
          z: STUDIO_ANCHORS.ownerDesk.seatZ,
        });
      } else {
        const slotIdx =
          typeof a.deskSlot === 'number' && a.deskSlot >= 2
            ? (a.deskSlot - 2) % STUDIO_ANCHORS.workDesks.length
            : hIdx % STUDIO_ANCHORS.workDesks.length;
        const desk = STUDIO_ANCHORS.workDesks[slotIdx];
        map.set(a.entityId, { x: desk.seatX, z: desk.seatZ });
      }
      hIdx += 1;
    });
    return map;
  }, [actors]);

  const simMapRef = useRef<Map<string, SimActorState>>(new Map());

  // Sync simulation targets whenever actors list or active routine changes
  useEffect(() => {
    const map = simMapRef.current;
    const activeIds = new Set(actors.map((a) => a.id));
    for (const existingKey of Array.from(map.keys())) {
      if (!activeIds.has(existingKey)) map.delete(existingKey);
    }

    let humanIdx = 0;
    let agentIdx = 0;
    actors.forEach((actor, i) => {
      const anchor = getActorRoutineAnchor(
        actor,
        humanIdx,
        agentIdx,
        routineInfo.routine,
        humanDeskMap,
      );
      if (actor.kind === 'human') humanIdx += 1;
      else agentIdx += 1;

      const existing = map.get(actor.id);
      if (existing) {
        existing.targetX = anchor.x;
        existing.targetZ = anchor.z;
        existing.targetFacing = anchor.facing;
        existing.targetPose = anchor.pose;
        existing.swimOriginX = anchor.x;
        existing.swimOriginZ = anchor.z;
      } else {
        map.set(actor.id, {
          id: actor.id,
          kind: actor.kind,
          x: anchor.x,
          z: anchor.z,
          targetX: anchor.x,
          targetZ: anchor.z,
          targetFacing: anchor.facing,
          facing: anchor.facing,
          targetPose: anchor.pose,
          activePose: anchor.pose,
          swimOriginX: anchor.x,
          swimOriginZ: anchor.z,
          phaseOffset: i * 1.17,
          walkPhase: 0,
          isMoving: false,
        });
      }
    });

    const snap: Record<string, { x: number; z: number; pose: string }> = {};
    map.forEach((st, key) => {
      snap[key] = { x: st.x, z: st.z, pose: st.activePose };
    });
    setPositions2D(snap);

    if (selectedId && !activeIds.has(selectedId)) {
      setSelectedId(actors[0]?.id ?? null);
    }
  }, [actors, routineInfo.routine, humanDeskMap, selectedId]);

  // Helper to smoothly step actor simulation (used by both 3D and 2D loops)
  const stepSimulation = (dt: number, elapsed: number) => {
    const map = simMapRef.current;
    map.forEach((st) => {
      const dx = st.targetX - st.x;
      const dz = st.targetZ - st.z;
      const dist = Math.hypot(dx, dz);

      if (dist > 0.14) {
        st.isMoving = true;
        st.activePose = 'walking';
        const speed = st.kind === 'agent' ? 2.8 : 2.3;
        const step = Math.min(dist, speed * dt);
        st.x += (dx / dist) * step;
        st.z += (dz / dist) * step;
        const desiredYaw = Math.atan2(dx, dz);
        let diff = desiredYaw - st.facing;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        st.facing += diff * Math.min(1, dt * 8);
        st.walkPhase += dt * 7.5;
      } else {
        st.isMoving = false;
        st.activePose = st.targetPose;
        if (st.targetPose === 'swimming') {
          // Gentle horizontal swim lap inside pool basin (x: 4.3..8.5)
          const swimOsc = Math.sin(elapsed * 0.65 + st.phaseOffset);
          const swimVel = Math.cos(elapsed * 0.65 + st.phaseOffset);
          st.x = THREE.MathUtils.clamp(st.swimOriginX + swimOsc * 1.1, 4.2, 8.7);
          st.z = THREE.MathUtils.clamp(st.swimOriginZ + Math.cos(elapsed * 0.4 + st.phaseOffset) * 0.25, 5.1, 7.5);
          st.facing = swimVel >= 0 ? Math.PI / 2 : -Math.PI / 2;
        } else {
          st.x = st.targetX;
          st.z = st.targetZ;
          let diff = st.targetFacing - st.facing;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          st.facing += diff * Math.min(1, dt * 6);
        }
      }
    });
  };

  // 2D Mode Simulation Timer
  useEffect(() => {
    if (mode !== '2d') return;
    let last = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const dt = Math.min(0.15, (now - last) / 1000);
      last = now;
      if (!pausedRef.current && !reducedMotionRef.current) {
        stepSimulation(dt, now / 1000);
        const snap: Record<string, { x: number; z: number; pose: string }> = {};
        simMapRef.current.forEach((st, key) => {
          snap[key] = { x: st.x, z: st.z, pose: st.activePose };
        });
        setPositions2D(snap);
      }
    }, 110);
    return () => window.clearInterval(timer);
  }, [mode]);

  // ============================================================================
  // THREE.JS 3D ARCHITECTURAL STUDIO SCENE
  // ============================================================================
  const actorsSignature = useMemo(
    () =>
      actors
        .map((a) => `${a.id}:${a.name}:${a.roleName}:${a.accentColor}:${a.avatarStyle ?? ''}`)
        .join('|'),
    [actors],
  );

  useEffect(() => {
    if (mode !== '3d') return;
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();
    const width = container.clientWidth || 960;
    const height = container.clientHeight || 580;

    const scene = new THREE.Scene();
    const initialBg = new THREE.Color(themeDraftRef.current.backdropHex || '#090B10');
    scene.background = initialBg;
    scene.fog = new THREE.Fog(initialBg.getHex(), 44, 84);

    const camera = new THREE.PerspectiveCamera(34, width / height, 0.2, 120);
    camera.position.set(19.5, 19.5, 20.5);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = themeDraftRef.current.brightness || 0.82;
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;
    pmrem.dispose();

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.5, 0.2);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.maxPolarAngle = Math.PI / 2.25;
    controls.minPolarAngle = 0.28;
    controls.minDistance = 8.5;
    controls.maxDistance = 38;
    controls.update();
    controlsRef.current = controls;

    // Cancel scripted camera transition when user interacts manually
    const onControlStart = () => {
      desiredCamPosRef.current = null;
      desiredCamTargetRef.current = null;
    };
    controls.addEventListener('start', onControlStart);

    // Dimmed, Soft Architectural Lighting Rig (Zero harsh glare / gentle contrast)
    const hemiLight = new THREE.HemisphereLight(0xedeae4, 0x9b969f, 0.78);
    scene.add(hemiLight);

    const sunLight = new THREE.DirectionalLight(0xf7efe4, 0.86);
    sunLight.position.set(14, 22, 12);
    if (!isSoftwareGl) {
      sunLight.castShadow = true;
      sunLight.shadow.mapSize.set(2048, 2048);
      sunLight.shadow.camera.left = -16;
      sunLight.shadow.camera.right = 16;
      sunLight.shadow.camera.top = 14;
      sunLight.shadow.camera.bottom = -14;
      sunLight.shadow.camera.near = 2;
      sunLight.shadow.camera.far = 52;
      sunLight.shadow.bias = -0.0004;
      sunLight.shadow.normalBias = 0.025;
    }
    scene.add(sunLight);

    const rimLight = new THREE.DirectionalLight(0xc4d0dc, 0.26);
    rimLight.position.set(-15, 11, -14);
    scene.add(rimLight);

    // Build 7-Room Cutaway Office Diorama with Live Whiteboard & Theme
    const maxAnisotropy = isSoftwareGl ? 1 : Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const studio = buildArchitecturalOfficeDiorama(maxAnisotropy, isSoftwareGl, whiteboardStats);
    studio.applyTheme(themeDraftRef.current.wallHex, themeDraftRef.current.floorHex);
    studioRef.current = studio;
    scene.add(studio.group);

    // Build Characters + Crisp Overhead Nameplate Sprites
    const actorMeshes = new Map<string, THREE.Group>();
    const labelSprites = new Map<string, THREE.Sprite>();
    const activeBubbleSprites = new Map<string, { sprite: THREE.Sprite; version: number }>();
    const clickableMeshes: THREE.Object3D[] = [];

    actors.forEach((actor, idx) => {
      const resolvedShirtHex =
        actor.kind === 'human'
          ? resolveAvatarShirtHex(actor.avatarStyle, actor.accentColor)
          : actor.accentColor;

      const charGroup =
        actor.kind === 'agent'
          ? buildAgentCompanionCharacter(resolvedShirtHex)
          : buildRealisticHumanCharacter(resolvedShirtHex, Boolean(actor.isOwner), idx);

      const labelSprite = createOverheadLabelSprite(
        actor.name,
        actor.roleName,
        actor.accentColor,
        actor.kind === 'agent',
        maxAnisotropy,
      );
      charGroup.add(labelSprite);
      labelSprites.set(actor.id, labelSprite);

      // Attach actorId to meshes for click raycasting
      charGroup.traverse((child) => {
        if ((child as THREE.Mesh).isMesh) {
          child.userData['actorId'] = actor.id;
          clickableMeshes.push(child);
        }
      });

      const sim = simMapRef.current.get(actor.id);
      if (sim) {
        charGroup.position.set(sim.x, 0, sim.z);
        charGroup.rotation.y = sim.facing;
      }

      scene.add(charGroup);
      actorMeshes.set(actor.id, charGroup);
    });

    // Build Animated 3D Inter-Agent Collaboration Arcs (#2)
    const arcGroup = new THREE.Group();
    scene.add(arcGroup);
    const arcEntries: Array<{
      curve: THREE.QuadraticBezierCurve3;
      pulse: THREE.Mesh;
      speed: number;
      offset: number;
    }> = [];
    const arcDisposables: { geos: THREE.BufferGeometry[]; mats: THREE.Material[] } = {
      geos: [],
      mats: [],
    };
    const pulseGeo = new THREE.SphereGeometry(0.14, 12, 12);
    arcDisposables.geos.push(pulseGeo);

    agentPacketsRef.current.slice(0, 6).forEach((pkt, idx) => {
      const fromMesh = actorMeshes.get(`agent-${pkt.fromAgentId}`);
      const toMesh = actorMeshes.get(`agent-${pkt.toAgentId}`);
      if (!fromMesh || !toMesh) return;
      const start = new THREE.Vector3(fromMesh.position.x, 1.55, fromMesh.position.z);
      const end = new THREE.Vector3(toMesh.position.x, 1.55, toMesh.position.z);
      const mid = start.clone().lerp(end, 0.5);
      mid.y += 1.65 + (idx % 3) * 0.35;

      const curve = new THREE.QuadraticBezierCurve3(start, mid, end);
      const tubeGeo = new THREE.TubeGeometry(curve, 28, 0.032, 6, false);
      const colorHex =
        pkt.approvalStatus === 'Disetujui'
          ? 0x2dd4bf
          : pkt.approvalStatus === 'Ditolak'
            ? 0xf43f5e
            : 0xfbbf24;
      const tubeMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.55,
      });
      const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
      arcGroup.add(tubeMesh);

      const pulseMat = new THREE.MeshBasicMaterial({ color: colorHex });
      const pulse = new THREE.Mesh(pulseGeo, pulseMat);
      arcGroup.add(pulse);

      arcDisposables.geos.push(tubeGeo);
      arcDisposables.mats.push(tubeMat, pulseMat);
      arcEntries.push({
        curve,
        pulse,
        speed: 0.34 + (idx % 3) * 0.08,
        offset: idx * 0.27,
      });
    });

    // Raycaster for selecting characters
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const onPointerDown = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(clickableMeshes, false);
      if (hits.length > 0) {
        const hitId = hits[0].object.userData['actorId'] as string | undefined;
        if (hitId) setSelectedId(hitId);
      }
    };
    renderer.domElement.addEventListener('pointerdown', onPointerDown);

    // Resize Observer
    const onResize = () => {
      if (!container) return;
      const w = container.clientWidth || 960;
      const h = container.clientHeight || 580;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(container);

    // Pre-warm shaders on hardware GPUs
    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    // Water geometry baseline heights
    const waterPosAttr = studio.waterMesh.geometry.attributes.position as THREE.BufferAttribute;
    const waterBaseX = new Float32Array(waterPosAttr.count);
    const waterBaseZ = new Float32Array(waterPosAttr.count);
    for (let i = 0; i < waterPosAttr.count; i++) {
      waterBaseX[i] = waterPosAttr.getX(i);
      waterBaseZ[i] = waterPosAttr.getZ(i);
    }

    // Reusable lighting target colors (Zero GC in loop)
    const _bgTarget = new THREE.Color();
    const _sunTarget = new THREE.Color();
    let frameId = 0;
    let disposed = false;
    let lastTime = performance.now();
    const startTime = lastTime;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 6);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 6);
    }

    function applyDynamicTimeLighting(dt: number) {
      const phase = routineInfoRef.current.dayPhase;
      const customBgHex = themeDraftRef.current.backdropHex || '#090B10';
      let targetSunIntensity = 0.86;
      let targetHemiIntensity = 0.78;
      let targetLampIntensity = 0.14;

      if (phase === 'morning') {
        _bgTarget.set(customBgHex);
        _sunTarget.setHex(0xf6efe4);
        targetSunIntensity = 0.82;
        targetHemiIntensity = 0.8;
        targetLampIntensity = 0.12;
      } else if (phase === 'day') {
        _bgTarget.set(customBgHex);
        _sunTarget.setHex(0xf7efe4);
        targetSunIntensity = 0.86;
        targetHemiIntensity = 0.78;
        targetLampIntensity = 0.14;
      } else if (phase === 'golden') {
        _bgTarget.set(customBgHex);
        _sunTarget.setHex(0xf0d6b8);
        targetSunIntensity = 0.78;
        targetHemiIntensity = 0.7;
        targetLampIntensity = 0.38;
      } else {
        _bgTarget.set(customBgHex).multiplyScalar(0.72);
        _sunTarget.setHex(0x7c97b5);
        targetSunIntensity = 0.46;
        targetHemiIntensity = 0.5;
        targetLampIntensity = 0.95;
      }

      const alpha = Math.min(1, dt * 2.2);
      if (scene.background instanceof THREE.Color) {
        scene.background.lerp(_bgTarget, alpha);
        if (scene.fog instanceof THREE.Fog) scene.fog.color.copy(scene.background);
      }
      sunLight.color.lerp(_sunTarget, alpha);
      sunLight.intensity = THREE.MathUtils.lerp(sunLight.intensity, targetSunIntensity, alpha);
      hemiLight.intensity = THREE.MathUtils.lerp(hemiLight.intensity, targetHemiIntensity, alpha);
      studio.interiorLamps.forEach((lamp) => {
        lamp.intensity = THREE.MathUtils.lerp(lamp.intensity, targetLampIntensity, alpha);
      });
    }

    function animatePose(charGroup: THREE.Group, st: SimActorState, elapsed: number) {
      const ud = charGroup.userData;
      const bodyRoot = ud.bodyRoot as THREE.Group | undefined;
      if (!bodyRoot) return;

      const label = labelSprites.get(st.id);
      if (label) {
        label.visible = showLabelsRef.current;
      }

      const ring = ud.selectRing as THREE.Mesh | undefined;
      if (ring) {
        ring.visible = selectedIdRef.current === st.id;
      }

      if (ud.isAgent) {
        // Gentle AI hover & halo rotation
        bodyRoot.position.y = Math.sin(elapsed * 2.4 + st.phaseOffset) * 0.08;
        const halo = ud.halo as THREE.Mesh | undefined;
        if (halo) halo.rotation.z = elapsed * 1.4 + st.phaseOffset;
        if (label) label.position.y = 2.25;
        return;
      }

      const upperBody = ud.upperBody as THREE.Group;
      const leftHip = ud.leftHip as THREE.Group;
      const rightHip = ud.rightHip as THREE.Group;
      const leftShoulder = ud.leftShoulder as THREE.Group;
      const rightShoulder = ud.rightShoulder as THREE.Group;

      // Reset baseline transforms before applying contextual pose
      bodyRoot.rotation.set(0, 0, 0);
      bodyRoot.position.set(0, 0, 0);
      upperBody.rotation.set(0, 0, 0);
      leftHip.rotation.set(0, 0, 0);
      rightHip.rotation.set(0, 0, 0);
      leftShoulder.rotation.set(0, 0, 0);
      rightShoulder.rotation.set(0, 0, 0);

      if (st.activePose === 'walking') {
        const swing = Math.sin(st.walkPhase) * 0.55;
        leftHip.rotation.x = swing;
        rightHip.rotation.x = -swing;
        leftShoulder.rotation.x = -swing * 0.65;
        rightShoulder.rotation.x = swing * 0.65;
        bodyRoot.position.y = Math.abs(Math.sin(st.walkPhase)) * 0.05;
        if (label) label.position.y = 2.38;
      } else if (st.activePose === 'seated') {
        // Seated comfortably on swivel chair, typing/conversing
        bodyRoot.position.y = -0.22;
        leftHip.rotation.x = -1.35;
        rightHip.rotation.x = -1.35;
        const typeCycle = Math.sin(elapsed * 4.5 + st.phaseOffset) * 0.14;
        leftShoulder.rotation.x = -1.05 + typeCycle;
        rightShoulder.rotation.x = -1.05 - typeCycle;
        upperBody.rotation.x = 0.08;
        if (label) label.position.y = 2.15;
      } else if (st.activePose === 'praying') {
        // Calm prayer sequence on Sajadah (Qiyam -> Ruku -> Sujud -> Sitting gently)
        const cycle = (elapsed * 0.28 + st.phaseOffset * 0.3) % 4;
        if (cycle < 1.2) {
          // Standing Qiyam with folded hands
          leftShoulder.rotation.x = -0.75;
          rightShoulder.rotation.x = -0.75;
          leftShoulder.rotation.z = 0.35;
          rightShoulder.rotation.z = -0.35;
          if (label) label.position.y = 2.35;
        } else if (cycle < 2.1) {
          // Ruku bowing calmly
          upperBody.rotation.x = 0.95;
          leftShoulder.rotation.x = -0.7;
          rightShoulder.rotation.x = -0.7;
          if (label) label.position.y = 2.05;
        } else if (cycle < 3.1) {
          // Sujud kneeling calmly on prayer mat
          bodyRoot.position.y = -0.45;
          leftHip.rotation.x = -1.6;
          rightHip.rotation.x = -1.6;
          upperBody.rotation.x = 1.22;
          leftShoulder.rotation.x = -1.2;
          rightShoulder.rotation.x = -1.2;
          if (label) label.position.y = 1.72;
        } else {
          // Seated Tahiyat / calm dhikr
          bodyRoot.position.y = -0.42;
          leftHip.rotation.x = -1.55;
          rightHip.rotation.x = -1.55;
          leftShoulder.rotation.x = -0.55;
          rightShoulder.rotation.x = -0.55;
          if (label) label.position.y = 1.92;
        }
      } else if (st.activePose === 'swimming') {
        // Buoyant horizontal swim right in the brimming blue pool water!
        bodyRoot.position.y = 0.02 + Math.sin(elapsed * 2.6 + st.phaseOffset) * 0.03;
        bodyRoot.rotation.x = Math.PI / 2.2;
        const stroke = elapsed * 3.8 + st.phaseOffset;
        leftShoulder.rotation.x = Math.sin(stroke) * 1.45 - 0.6;
        rightShoulder.rotation.x = Math.sin(stroke + Math.PI) * 1.45 - 0.6;
        leftHip.rotation.x = Math.sin(stroke * 1.6) * 0.35;
        rightHip.rotation.x = -Math.sin(stroke * 1.6) * 0.35;
        if (label) label.position.y = 1.48;
      } else if (st.activePose === 'lounging') {
        // Reclined on wooden sun lounger by the pool
        bodyRoot.position.y = 0.14;
        bodyRoot.rotation.x = -0.75;
        leftHip.rotation.x = 0.45;
        rightHip.rotation.x = 0.45;
        leftShoulder.rotation.z = 0.25;
        rightShoulder.rotation.z = -0.25;
        if (label) label.position.y = 1.9;
      } else {
        if (label) label.position.y = 2.42;
      }
    }

    function tick() {
      if (disposed) return;
      const now = performance.now();
      const dt = Math.min(0.08, (now - lastTime) / 1000);
      lastTime = now;
      const elapsed = (now - startTime) / 1000;

      // Smooth damped camera preset transitions
      if (desiredCamPosRef.current && desiredCamTargetRef.current) {
        camera.position.x = THREE.MathUtils.damp(camera.position.x, desiredCamPosRef.current.x, 5, dt);
        camera.position.y = THREE.MathUtils.damp(camera.position.y, desiredCamPosRef.current.y, 5, dt);
        camera.position.z = THREE.MathUtils.damp(camera.position.z, desiredCamPosRef.current.z, 5, dt);
        controls.target.x = THREE.MathUtils.damp(controls.target.x, desiredCamTargetRef.current.x, 5, dt);
        controls.target.y = THREE.MathUtils.damp(controls.target.y, desiredCamTargetRef.current.y, 5, dt);
        controls.target.z = THREE.MathUtils.damp(controls.target.z, desiredCamTargetRef.current.z, 5, dt);

        if (
          camera.position.distanceTo(desiredCamPosRef.current) < 0.08 &&
          controls.target.distanceTo(desiredCamTargetRef.current) < 0.08
        ) {
          desiredCamPosRef.current = null;
          desiredCamTargetRef.current = null;
        }
      }

      applyDynamicTimeLighting(dt);

      if (!pausedRef.current) {
        const simDt = reducedMotionRef.current ? dt * 0.25 : dt;
        stepSimulation(simDt, elapsed);

        // Animate swimming pool water ripples
        for (let i = 0; i < waterPosAttr.count; i++) {
          const wx = waterBaseX[i];
          const wz = waterBaseZ[i];
          const ripple =
            Math.sin(wx * 2.2 + elapsed * 2.0) * 0.01 +
            Math.cos(wz * 2.6 + elapsed * 1.6) * 0.008;
          waterPosAttr.setY(i, ripple);
        }
        waterPosAttr.needsUpdate = true;
      }

      simMapRef.current.forEach((st, id) => {
        const mesh = actorMeshes.get(id);
        if (!mesh) return;
        mesh.position.set(st.x, 0, st.z);
        mesh.rotation.y = st.facing;
        animatePose(mesh, st, elapsed);

        // Sync live floating 3D speech/activity bubbles (#1)
        const pending = pendingBubblesRef.current.get(id);
        const existingBubble = activeBubbleSprites.get(id);
        if (pending && pending.expiresAt > now) {
          if (!existingBubble || existingBubble.version !== pending.version) {
            if (existingBubble) {
              mesh.remove(existingBubble.sprite);
              existingBubble.sprite.material.map?.dispose();
              existingBubble.sprite.material.dispose();
            }
            const sp = createSpeechBubbleSprite(pending.text, pending.isAgent, maxAnisotropy);
            mesh.add(sp);
            activeBubbleSprites.set(id, { sprite: sp, version: pending.version });
          } else {
            // Gentle float animation
            existingBubble.sprite.position.y = 3.25 + Math.sin(elapsed * 2.5) * 0.05;
          }
        } else if (existingBubble) {
          mesh.remove(existingBubble.sprite);
          existingBubble.sprite.material.map?.dispose();
          existingBubble.sprite.material.dispose();
          activeBubbleSprites.delete(id);
          pendingBubblesRef.current.delete(id);
        }
      });

      // Animate traveling data pulse spheres along inter-agent collaboration arcs (#2)
      if (!pausedRef.current) {
        for (const arc of arcEntries) {
          const t = (elapsed * arc.speed + arc.offset) % 1;
          arc.curve.getPoint(t, arc.pulse.position);
        }
      }

      controls.update();
      renderer.render(scene, camera);

      if (isSoftwareGl) afterDraw(tick);
      else frameId = requestAnimationFrame(tick);
    }

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      ro.disconnect();
      controls.removeEventListener('start', onControlStart);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      controls.dispose();
      envTarget.dispose();
      studioRef.current = null;
      rendererRef.current = null;
      studio.disposables.geometries.forEach((g) => g.dispose());
      studio.disposables.materials.forEach((m) => m.dispose());
      studio.disposables.textures.forEach((t) => t.dispose());
      arcDisposables.geos.forEach((g) => g.dispose());
      arcDisposables.mats.forEach((m) => m.dispose());
      labelSprites.forEach((sp) => {
        sp.material.map?.dispose();
        sp.material.dispose();
      });
      activeBubbleSprites.forEach(({ sprite }) => {
        sprite.material.map?.dispose();
        sprite.material.dispose();
      });
      renderer.dispose();
    };
  }, [mode, actorsSignature, agentPackets.length]);

  const handleFocusPreset = (presetId: string) => {
    setActiveCameraPreset(presetId);
    const preset = ROOM_CAMERA_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    desiredCamPosRef.current = new THREE.Vector3(...preset.pos);
    desiredCamTargetRef.current = new THREE.Vector3(...preset.target);
  };

  const handleZoom = (factor: number) => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    const offset = cam.position.clone().sub(ctrl.target);
    offset.multiplyScalar(factor);
    const len = offset.length();
    if (len >= 8.5 && len <= 38) {
      cam.position.copy(ctrl.target).add(offset);
      ctrl.update();
    }
  };

  const selectedActor = actors.find((a) => a.id === selectedId) ?? actors[0] ?? null;
  const selectedSim = selectedActor ? simMapRef.current.get(selectedActor.id) : null;

  const toggleFullscreen = () => {
    setIsFullscreen((prev) => {
      const next = !prev;
      if (next) {
        setChatDrawerOpen(true);
        setShowFsInspector(false);
      }
      return next;
    });
  };

  return (
    <div
      className={
        isFullscreen
          ? 'fixed inset-0 z-50 flex flex-col bg-[#07111C]'
          : 'space-y-4'
      }
    >
      {/* Compact Header Strip Above Studio Viewport */}
      <div
        className={
          isFullscreen
            ? 'flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[#1C324A] bg-[#091522] px-4 py-2.5'
            : 'flex flex-wrap items-center justify-between gap-3'
        }
      >
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          {/* Multi-Branch Building Switcher (#10) */}
          {buildings.length > 1 && onSelectOffice && (
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-teal-500/40 bg-[#0D1B2A] px-2 py-1">
              <Building2 className="h-3.5 w-3.5 text-teal-400" aria-hidden="true" />
              <select
                value={activeOfficeId ?? buildings[0]?.id}
                onChange={(e) => onSelectOffice(Number(e.target.value))}
                aria-label="Pilih gedung kantor"
                className="bg-transparent text-xs font-semibold text-slate-100 focus:outline-none"
              >
                {buildings.map((b) => (
                  <option key={b.id} value={b.id} className="bg-[#0D1B2A] text-slate-100">
                    {b.name} ({b.city})
                  </option>
                ))}
              </select>
            </div>
          )}

          <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-teal-300 tabular-nums">
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{routineInfo.clockText}</span>
          </span>
          <span className="text-slate-600">·</span>
          <span className="font-semibold text-slate-100">{routineInfo.label}</span>
          <span className="hidden text-slate-500 xl:inline">·</span>
          {/* City-aware Next Prayer & Meeting Reminder (#7) */}
          <span className="hidden items-center gap-1.5 rounded-md border border-[#1C324A] bg-[#0D1B2A] px-2 py-0.5 text-[11px] text-amber-200 xl:inline-flex">
            <Bell className="h-3 w-3 text-amber-400" aria-hidden="true" />
            <span>
              Berikutnya: <strong>{nextReminder.title}</strong> ({nextReminder.timeText} · {nextReminder.countdownText})
            </span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Studio Theme Customizer Trigger (#9) */}
          <button
            type="button"
            onClick={() => setShowThemePanel((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              showThemePanel
                ? 'border-teal-500/60 bg-teal-500/15 text-teal-200'
                : 'border-[#1C324A] bg-[#0D1B2A] text-slate-200 hover:border-teal-500/60 hover:text-teal-300'
            }`}
          >
            <Palette className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Tema Studio</span>
          </button>

          {isOwner && onAddEmployee && (
            <button
              type="button"
              onClick={onAddEmployee}
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-400 whitespace-nowrap"
            >
              <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Tambah Karyawan</span>
            </button>
          )}
          <div className="flex items-center gap-1 rounded-lg border border-[#1C324A] bg-[#0D1B2A] p-0.5">
            <button
              type="button"
              onClick={() => setMode('3d')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                mode === '3d' ? 'bg-teal-500 text-slate-950' : 'text-slate-300 hover:text-slate-100'
              }`}
            >
              <Box className="h-3.5 w-3.5" aria-hidden="true" />
              <span>3D Studio</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('2d')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                mode === '2d' ? 'bg-teal-500 text-slate-950' : 'text-slate-300 hover:text-slate-100'
              }`}
            >
              <MapIcon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Denah 2D</span>
            </button>
          </div>

          {isFullscreen && selectedActor && (
            <button
              type="button"
              onClick={() => setShowFsInspector((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                showFsInspector
                  ? 'border-teal-500/60 bg-teal-500/15 text-teal-300'
                  : 'border-[#1C324A] bg-[#0D1B2A] text-slate-300 hover:text-slate-100'
              }`}
            >
              <User className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Detail Karakter</span>
            </button>
          )}

          {/* Fullscreen Toggle Icon Button */}
          <button
            type="button"
            onClick={toggleFullscreen}
            title={isFullscreen ? 'Keluar dari Layar Penuh (Esc)' : 'Tampilkan Studio Layar Penuh'}
            aria-label={isFullscreen ? 'Keluar dari Layar Penuh' : 'Tampilkan Studio Layar Penuh'}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              isFullscreen
                ? 'border-teal-500/60 bg-teal-500/15 text-teal-200 hover:bg-teal-500/25'
                : 'border-[#1C324A] bg-[#0D1B2A] text-slate-200 hover:border-teal-500/60 hover:text-teal-300'
            }`}
          >
            {isFullscreen ? (
              <>
                <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Keluar Penuh</span>
              </>
            ) : (
              <>
                <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Layar Penuh</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Main Split: In Fullscreen -> Left Collapsible Chat Grup + Full-bleed Studio; Normal -> 9-Col Studio + 3-Col Inspector */}
      <div
        className={
          isFullscreen
            ? 'relative flex min-h-0 flex-1 overflow-hidden'
            : 'grid grid-cols-1 gap-4 xl:grid-cols-12 items-stretch'
        }
      >
        {/* Left Collapsible Live Group Chat Panel (Shown in Fullscreen Studio Mode) */}
        {isFullscreen && (
          <StudioChatDrawer
            isOpen={chatDrawerOpen}
            onToggleOpen={() => setChatDrawerOpen((v) => !v)}
            canWrite={canWriteChat}
            currentMemberId={currentMemberId}
            onOpenFullChat={(chId) => {
              setIsFullscreen(false);
              onOpenChatChannel(chId);
            }}
          />
        )}

        {/* Studio Viewport with Collapsible Bottom Control Dock (Zero Center Occlusion) */}
        <div
          className={
            isFullscreen
              ? 'relative min-w-0 flex-1 overflow-hidden bg-[#090B10]'
              : 'relative overflow-hidden rounded-xl border border-[#1C324A] bg-[#090B10] xl:col-span-9 min-h-[540px] lg:min-h-[600px]'
          }
        >
          {/* Floating Studio Theme & Lighting Customizer Popover (#9 — solid dark, zero backdrop-blur) */}
          {showThemePanel && (
            <div className="absolute right-3 top-14 z-30 w-72 rounded-xl border border-[#243E59] bg-[#091522] p-3.5 text-xs text-slate-200 shadow-2xl space-y-3">
              <div className="flex items-center justify-between border-b border-[#1C324A] pb-2">
                <span className="font-bold text-slate-100">Tema &amp; Cahaya Studio 3D</span>
                <button
                  type="button"
                  onClick={() => setShowThemePanel(false)}
                  aria-label="Tutup panel tema"
                  className="text-slate-400 hover:text-slate-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {STUDIO_THEME_PRESETS.map((preset) => (
                  <button
                    key={preset.name}
                    type="button"
                    onClick={() =>
                      setThemeDraft((prev) => ({
                        ...prev,
                        themePreset: preset.name,
                        wallHex: preset.wallHex,
                        floorHex: preset.floorHex,
                        backdropHex: preset.backdropHex,
                        brightness: preset.brightness,
                      }))
                    }
                    className={`rounded-lg border px-2 py-1.5 text-left text-[11px] transition-colors ${
                      themeDraft.themePreset === preset.name
                        ? 'border-teal-500 bg-teal-500/15 text-teal-200 font-semibold'
                        : 'border-[#1C324A] bg-[#0D1B2A] text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <span
                        className="h-2.5 w-2.5 rounded-full border border-white/20"
                        style={{ backgroundColor: preset.wallHex }}
                      />
                      <span className="truncate">{preset.name}</span>
                    </div>
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-3 gap-2">
                <label className="space-y-1">
                  <span className="text-[10px] text-slate-400">Tembok</span>
                  <input
                    type="color"
                    value={themeDraft.wallHex}
                    onChange={(e) =>
                      setThemeDraft((p) => ({ ...p, themePreset: 'Kustom Studio', wallHex: e.target.value }))
                    }
                    className="h-7 w-full cursor-pointer rounded border border-[#1C324A] bg-[#07111C]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[10px] text-slate-400">Lantai</span>
                  <input
                    type="color"
                    value={themeDraft.floorHex}
                    onChange={(e) =>
                      setThemeDraft((p) => ({ ...p, themePreset: 'Kustom Studio', floorHex: e.target.value }))
                    }
                    className="h-7 w-full cursor-pointer rounded border border-[#1C324A] bg-[#07111C]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[10px] text-slate-400">Latar</span>
                  <input
                    type="color"
                    value={themeDraft.backdropHex}
                    onChange={(e) =>
                      setThemeDraft((p) => ({ ...p, themePreset: 'Kustom Studio', backdropHex: e.target.value }))
                    }
                    className="h-7 w-full cursor-pointer rounded border border-[#1C324A] bg-[#07111C]"
                  />
                </label>
              </div>

              <div>
                <div className="flex justify-between text-[11px]">
                  <span className="text-slate-400">Tingkat Kecerahan</span>
                  <span className="font-mono text-teal-300">{Math.round(themeDraft.brightness * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.55}
                  max={1.15}
                  step={0.02}
                  value={themeDraft.brightness}
                  onChange={(e) =>
                    setThemeDraft((p) => ({ ...p, brightness: Number(e.target.value) }))
                  }
                  className="mt-1 w-full accent-teal-400"
                />
              </div>

              {onSaveStudioPreferences && (
                <button
                  type="button"
                  disabled={savingTheme}
                  onClick={async () => {
                    setSavingTheme(true);
                    try {
                      await onSaveStudioPreferences(themeDraft);
                      setShowThemePanel(false);
                    } finally {
                      setSavingTheme(false);
                    }
                  }}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-teal-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-teal-400 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{savingTheme ? 'Menyimpan...' : 'Simpan Tema Studio'}</span>
                </button>
              )}
            </div>
          )}

          {/* Floating Quick Fullscreen Icon on Top-Right of Viewport (Normal Mode) */}
          {!isFullscreen && (
            <button
              type="button"
              onClick={toggleFullscreen}
              title="Layar Penuh Studio"
              aria-label="Layar Penuh Studio"
              className="absolute right-3 top-3 z-20 inline-flex items-center justify-center rounded-lg border border-[#243E59] bg-[#07111C]/90 p-2 text-slate-200 shadow-md transition-colors hover:border-teal-500/70 hover:text-teal-300"
            >
              <Maximize2 className="h-4 w-4" aria-hidden="true" />
            </button>
          )}

          {mode === '3d' ? (
            <div
              ref={mountRef}
              className={
                isFullscreen
                  ? 'h-full w-full cursor-grab active:cursor-grabbing'
                  : 'h-[540px] w-full cursor-grab active:cursor-grabbing lg:h-[600px]'
              }
              aria-label="Visualisasi 3D Studio Office Pusat"
            />
          ) : (
            /* Accessible 2D Architectural Floorplan with Light Purple Walls & Light Gray Patterned Floors */
            <div
              className={
                isFullscreen
                  ? 'flex h-full w-full items-center justify-center bg-[#090B10] p-4'
                  : 'flex h-[540px] w-full items-center justify-center bg-[#090B10] p-3 lg:h-[600px]'
              }
            >
              <svg
                viewBox="-13.4 -10.4 26.8 20.8"
                className="h-full w-full max-w-5xl"
                role="img"
                aria-label="Denah 2D Interaktif 7 Ruangan Office Pusat"
              >
                <defs>
                  <pattern id="carpetGrid2D" width="0.9" height="0.9" patternUnits="userSpaceOnUse">
                    <rect width="0.9" height="0.9" fill="#D2D5DA" />
                    <path d="M 0.9 0 L 0 0 0 0.9" fill="none" stroke="#BDC2CA" strokeWidth="0.05" />
                  </pattern>
                  <pattern id="woodPlank2D" width="1.2" height="0.45" patternUnits="userSpaceOnUse">
                    <rect width="1.2" height="0.45" fill="#CFD3D8" />
                    <path d="M 0 0.45 L 1.2 0.45 M 0.6 0 L 0.6 0.45" fill="none" stroke="#B6BCC4" strokeWidth="0.04" />
                  </pattern>
                  <pattern id="terrazzoTile2D" width="0.8" height="0.8" patternUnits="userSpaceOnUse">
                    <rect width="0.8" height="0.8" fill="#D6D9DE" />
                    <rect x="0.4" y="0" width="0.4" height="0.4" fill="#CDD1D6" />
                    <rect x="0" y="0.4" width="0.4" height="0.4" fill="#CDD1D6" />
                  </pattern>
                  <pattern id="musholaMotif2D" width="0.9" height="0.9" patternUnits="userSpaceOnUse">
                    <rect width="0.9" height="0.9" fill="#3B6E60" />
                    <path d="M 0.45 0.08 L 0.82 0.45 L 0.45 0.82 L 0.08 0.45 Z" fill="none" stroke="#7FA394" strokeWidth="0.04" />
                  </pattern>
                  <pattern id="poolWater2D" width="1.4" height="0.7" patternUnits="userSpaceOnUse">
                    <rect width="1.4" height="0.7" fill="#2188DE" />
                    <path d="M 0 0.35 Q 0.35 0.2 0.7 0.35 T 1.4 0.35" fill="none" stroke="#64B5F6" strokeWidth="0.06" opacity="0.55" />
                  </pattern>
                </defs>

                {/* Floor Base with Light Purple Architectural Outer Walls */}
                <rect x="-12.6" y="-9.6" width="25.2" height="19.2" rx="0.5" fill="#CED1D6" stroke="#A694C2" strokeWidth="0.28" />

                {/* 7 Architectural Rooms */}
                <rect x="-12.45" y="-9.45" width="7.1" height="5.95" fill="url(#woodPlank2D)" stroke="#A897C4" strokeWidth="0.16" />
                <text x="-12.0" y="-8.7" fill="#373342" fontSize="0.54" fontWeight="700">Ruang Owner</text>

                <rect x="-12.45" y="-3.3" width="7.1" height="6.35" fill="url(#carpetGrid2D)" stroke="#9D89BD" strokeWidth="0.16" />
                <text x="-12.0" y="-2.55" fill="#3C324A" fontSize="0.54" fontWeight="700">Resepsionis</text>

                <rect x="-5.15" y="-9.45" width="9.85" height="12.45" fill="url(#carpetGrid2D)" stroke="#A897C4" strokeWidth="0.14" />
                <text x="-4.7" y="-8.7" fill="#373A42" fontSize="0.54" fontWeight="700">Area Kerja Kubikel (11 Meja)</text>

                <rect x="-12.45" y="3.25" width="13.8" height="6.2" fill="url(#carpetGrid2D)" stroke="#A897C4" strokeWidth="0.16" />
                <rect x="-8.8" y="5.4" width="6.8" height="2.0" rx="0.2" fill="#B49674" stroke="#856B4E" strokeWidth="0.08" />
                <text x="-12.0" y="4.05" fill="#333640" fontSize="0.54" fontWeight="700">Ruang Rapat (Meeting Room)</text>

                <rect x="4.9" y="-9.45" width="7.55" height="6.15" fill="url(#terrazzoTile2D)" stroke="#A897C4" strokeWidth="0.16" />
                <text x="5.35" y="-8.7" fill="#373A42" fontSize="0.54" fontWeight="700">Kantin &amp; Pantry</text>

                <rect x="4.9" y="-3.1" width="7.55" height="6.0" fill="url(#musholaMotif2D)" stroke="#A897C4" strokeWidth="0.16" />
                <text x="5.35" y="-2.35" fill="#E3F0EC" fontSize="0.54" fontWeight="700">Mushola (Kiblat →)</text>

                <rect x="1.55" y="3.25" width="10.9" height="6.2" fill="#D0D3D8" stroke="#A897C4" strokeWidth="0.16" />
                <rect x="3.45" y="4.5" width="6.0" height="3.6" rx="0.2" fill="url(#poolWater2D)" stroke="#1565C0" strokeWidth="0.14" />
                <text x="1.95" y="4.05" fill="#2A3E4C" fontSize="0.54" fontWeight="700">Kolam Renang &amp; Teras Santai</text>

                {/* Live Actors with Clean Borderless Overhead Name + Job Role */}
                {actors.map((actor) => {
                  const pos = positions2D[actor.id] ?? { x: 0, z: 0, pose: 'seated' };
                  const isSelected = actor.id === selectedActor?.id;
                  return (
                    <g
                      key={actor.id}
                      transform={`translate(${pos.x}, ${pos.z})`}
                      onClick={() => setSelectedId(actor.id)}
                      className="cursor-pointer"
                    >
                      {isSelected && (
                        <circle r="0.72" fill="none" stroke="#0D9488" strokeWidth="0.14" />
                      )}
                      <circle
                        r="0.46"
                        fill={actor.kind === 'agent' ? '#1E7A72' : actor.accentColor}
                        stroke="#F2EFE9"
                        strokeWidth="0.1"
                      />
                      {showLabels && (
                        <g transform="translate(0, -0.78)">
                          <text
                            y="-0.44"
                            textAnchor="middle"
                            fill="#14202E"
                            stroke="#F5F2EC"
                            strokeWidth="0.14"
                            strokeLinejoin="round"
                            paintOrder="stroke"
                            fontSize="0.4"
                            fontWeight="800"
                          >
                            {actor.name.slice(0, 20)}
                          </text>
                          <text
                            y="-0.08"
                            textAnchor="middle"
                            fill={actor.kind === 'agent' ? '#0F625B' : '#334155'}
                            stroke="#F5F2EC"
                            strokeWidth="0.11"
                            strokeLinejoin="round"
                            paintOrder="stroke"
                            fontSize="0.28"
                            fontWeight="600"
                          >
                            {(actor.kind === 'agent' ? `Agen AI · ${actor.roleName}` : actor.roleName).slice(0, 24)}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>
          )}

          {/* Collapsible Bottom Control Dock (Solid dark surface — zero backdrop-blur over WebGL!) */}
          <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex flex-col items-center px-3">
            <button
              type="button"
              onClick={() => setDockExpanded((v) => !v)}
              className="pointer-events-auto inline-flex items-center gap-1.5 rounded-t-lg border border-b-0 border-[#243E59] bg-[#07111C]/95 px-3 py-1 text-[11px] font-medium text-slate-200 hover:text-teal-300"
            >
              {dockExpanded ? (
                <>
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sembunyikan Kontrol</span>
                </>
              ) : (
                <>
                  <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Tampilkan Kontrol Ruangan &amp; Rutinitas</span>
                </>
              )}
            </button>

            {dockExpanded && (
              <div className="pointer-events-auto w-full max-w-[920px] rounded-xl border border-[#243E59] bg-[#07111C]/95 p-2.5 text-xs text-slate-200 shadow-lg space-y-2">
                {/* Row 1: Camera Room Focus + Utility Buttons */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1">
                    {ROOM_CAMERA_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => handleFocusPreset(preset.id)}
                        disabled={mode !== '3d'}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap disabled:opacity-40 ${
                          activeCameraPreset === preset.id && mode === '3d'
                            ? 'bg-teal-500 text-slate-950'
                            : 'bg-[#0D1B2A] text-slate-300 hover:bg-[#132940] hover:text-slate-100'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setShowLabels((v) => !v)}
                      className={`rounded-md border px-2 py-1 text-[11px] font-medium whitespace-nowrap ${
                        showLabels
                          ? 'border-teal-500/50 bg-teal-500/15 text-teal-300'
                          : 'border-[#1C324A] bg-[#0D1B2A] text-slate-400'
                      }`}
                    >
                      {showLabels ? 'Label: Aktif' : 'Label: Sembunyi'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPaused((p) => !p)}
                      aria-label={paused ? 'Lanjutkan simulasi' : 'Jeda simulasi'}
                      className="rounded-md border border-[#1C324A] bg-[#0D1B2A] p-1.5 text-slate-300 hover:text-teal-300"
                    >
                      {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                    </button>
                    {mode === '3d' && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleZoom(0.84)}
                          aria-label="Perbesar kamera"
                          className="rounded-md border border-[#1C324A] bg-[#0D1B2A] p-1.5 text-slate-300 hover:text-teal-300"
                        >
                          <ZoomIn className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleZoom(1.18)}
                          aria-label="Perkecil kamera"
                          className="rounded-md border border-[#1C324A] bg-[#0D1B2A] p-1.5 text-slate-300 hover:text-teal-300"
                        >
                          <ZoomOut className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleFocusPreset('overview')}
                          aria-label="Reset sudut kamera"
                          className="rounded-md border border-[#1C324A] bg-[#0D1B2A] p-1.5 text-slate-300 hover:text-teal-300"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={toggleFullscreen}
                      aria-label={isFullscreen ? 'Keluar layar penuh' : 'Layar penuh'}
                      title={isFullscreen ? 'Keluar layar penuh' : 'Layar penuh'}
                      className="rounded-md border border-[#1C324A] bg-[#0D1B2A] p-1.5 text-slate-300 hover:text-teal-300"
                    >
                      {isFullscreen ? (
                        <Minimize2 className="h-3.5 w-3.5" />
                      ) : (
                        <Maximize2 className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                {/* Row 2: Real-Clock Automatic Schedule + Quick Routine Preview Buttons */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#1C324A] pt-2">
                  <span className="text-[11px] text-slate-400">
                    Rutinitas Harian:
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    {ROUTINE_BUTTONS.map((btn) => (
                      <button
                        key={btn.id}
                        type="button"
                        onClick={() => setRoutineMode(btn.id)}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                          routineMode === btn.id
                            ? 'bg-amber-400 text-slate-950 font-semibold'
                            : 'bg-[#0D1B2A] text-slate-300 hover:bg-[#132940] hover:text-slate-100'
                        }`}
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right: Character & Agent Inspector (Always shown in normal mode; optional toggleable drawer in fullscreen) */}
        {(!isFullscreen || showFsInspector) && (
          <aside
            className={
              isFullscreen
                ? 'z-30 flex h-full w-[310px] shrink-0 flex-col justify-between space-y-4 overflow-y-auto border-l border-[#1C324A] bg-[#0D1B2A] p-4'
                : 'rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5 xl:col-span-3 flex flex-col justify-between space-y-4'
            }
          >
            {selectedActor ? (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-2 border-b border-[#1C324A] pb-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-teal-400">
                      {selectedActor.kind === 'agent' ? (
                        <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <User className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>
                        {selectedActor.kind === 'agent'
                          ? 'Agen AI Spesialis'
                          : selectedActor.isOwner
                            ? 'Owner Organisasi'
                            : 'Karyawan Office Pusat'}
                      </span>
                    </div>
                    <h3 className="mt-1 truncate text-base font-bold text-slate-50">
                      {selectedActor.name}
                    </h3>
                    <p className="text-xs text-slate-300">
                      {selectedActor.roleName} · {selectedActor.department}
                    </p>
                  </div>
                  {isFullscreen && (
                    <button
                      type="button"
                      onClick={() => setShowFsInspector(false)}
                      aria-label="Tutup panel detail karakter"
                      className="rounded-md p-1 text-slate-400 hover:bg-[#132940] hover:text-slate-100"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>

                <div className="space-y-3 text-xs">
                  {selectedActor.kind === 'agent' && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[11px] font-semibold ${
                          selectedActor.liveState === 'Blocked'
                            ? 'border-rose-500/50 bg-rose-500/15 text-rose-300'
                            : selectedActor.liveState === 'Waiting Approval'
                              ? 'border-orange-500/50 bg-orange-500/15 text-orange-300'
                              : selectedActor.liveState === 'Communicating'
                                ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                                : selectedActor.liveState === 'Completed'
                                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                                  : selectedActor.liveState === 'Idle' || !selectedActor.liveState
                                    ? 'border-slate-600/60 bg-slate-800/70 text-slate-300'
                                    : 'border-teal-500/50 bg-teal-500/15 text-teal-200'
                        }`}
                      >
                        <span className="h-1.5 w-1.5 rounded-full bg-current" />
                        <span>{selectedActor.liveState ?? 'Idle'}</span>
                      </span>
                      {selectedActor.activeTaskCode && (
                        <span className="rounded border border-[#243E59] bg-[#07111C] px-2 py-0.5 font-mono text-[10px] text-teal-300">
                          {selectedActor.activeTaskCode}
                        </span>
                      )}
                    </div>
                  )}

                  <div>
                    <div className="text-slate-400">Aktivitas Backend Aktual</div>
                    <p className="mt-1 leading-relaxed text-slate-100">
                      {describeActorLiveAction(
                        selectedActor,
                        routineInfo.routine,
                        selectedSim?.activePose ?? 'seated',
                      )}
                    </p>
                  </div>

                  {selectedActor.kind === 'human' && (
                    <div>
                      <div className="text-slate-400">Agen AI Khusus Pendamping</div>
                      <p className="mt-1 font-medium text-teal-300">
                        {selectedActor.assignedAgentName ?? 'Belum dibuatkan agen khusus'}
                      </p>
                    </div>
                  )}

                  {selectedActor.kind === 'agent' && selectedActor.assignedMemberName && (
                    <div>
                      <div className="text-slate-400">Mendampingi Karyawan</div>
                      <p className="mt-1 font-medium text-slate-100">
                        {selectedActor.assignedMemberName}
                      </p>
                    </div>
                  )}

                  <div>
                    <div className="text-slate-400">Skills &amp; Keahlian</div>
                    <p className="mt-1 leading-relaxed text-slate-200">
                      {selectedActor.skills.length > 0
                        ? selectedActor.skills.join(' · ')
                        : 'Belum ada skills khusus'}
                    </p>
                  </div>

                  {selectedActor.kind === 'human' && isOwner && onUpdateMemberStyle && (
                    <div className="rounded-lg border border-[#1C324A] bg-[#07111C]/70 p-2.5 space-y-2">
                      <div className="text-[11px] font-semibold text-slate-200">
                        Tata Letak Meja &amp; Seragam 3D
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1">
                          <span className="text-[10px] text-slate-400">Slot Meja</span>
                          <select
                            disabled={savingStyle || selectedActor.isOwner}
                            value={selectedActor.deskSlot ?? 2}
                            onChange={async (e) => {
                              setSavingStyle(true);
                              try {
                                await onUpdateMemberStyle(selectedActor.entityId, {
                                  deskSlot: Number(e.target.value),
                                });
                              } finally {
                                setSavingStyle(false);
                              }
                            }}
                            className="w-full rounded border border-[#1C324A] bg-[#0D1B2A] px-2 py-1 text-[11px] text-slate-100 disabled:opacity-50"
                          >
                            {selectedActor.isOwner ? (
                              <option value={0}>Ruang Owner</option>
                            ) : (
                              <>
                                <option value={1}>Meja #1 · Resepsionis</option>
                                {STUDIO_ANCHORS.workDesks.map((d) => (
                                  <option key={d.slot} value={d.slot}>
                                    Meja #{d.slot}
                                  </option>
                                ))}
                              </>
                            )}
                          </select>
                        </label>
                        <label className="space-y-1">
                          <span className="text-[10px] text-slate-400">Seragam</span>
                          <select
                            disabled={savingStyle}
                            value={selectedActor.avatarStyle ?? 'teal'}
                            onChange={async (e) => {
                              setSavingStyle(true);
                              try {
                                await onUpdateMemberStyle(selectedActor.entityId, {
                                  avatarStyle: e.target.value,
                                });
                              } finally {
                                setSavingStyle(false);
                              }
                            }}
                            className="w-full rounded border border-[#1C324A] bg-[#0D1B2A] px-2 py-1 text-[11px] text-slate-100 disabled:opacity-50"
                          >
                            {AVATAR_STYLE_OPTIONS.map((opt) => (
                              <option key={opt.id} value={opt.id}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                    </div>
                  )}

                  {selectedActor.kind === 'agent' && (
                    <div className="rounded-lg border border-[#1C324A] bg-[#07111C]/70 p-3 space-y-2">
                      <div className="flex items-center gap-1.5 font-semibold text-amber-300">
                        <Shield className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Izin Terpisah dari Skills</span>
                      </div>
                      <div>
                        <span className="text-slate-400">Izin Data: </span>
                        <span className="text-slate-200">
                          {(selectedActor.permissions ?? []).join('; ') || 'Tidak ada'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400">Izin Tindakan: </span>
                        <span className="text-slate-200">
                          {(selectedActor.actionPermissions ?? []).join('; ') || 'Hanya draf'}
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex flex-col gap-2 pt-1">
                  {isOwner && selectedActor.kind === 'human' && onManageEmployee && (
                    <button
                      type="button"
                      onClick={() => onManageEmployee(selectedActor.entityId)}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-teal-500 px-3 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-400"
                    >
                      <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Kelola Jabatan, Skills &amp; Agen AI</span>
                    </button>
                  )}
                  {selectedActor.channelId && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsFullscreen(false);
                        onOpenChatChannel(selectedActor.channelId);
                      }}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-[#243E59] bg-[#122436] px-3 py-2 text-xs font-medium text-slate-100 transition-colors hover:border-teal-500/60 hover:text-teal-300"
                    >
                      <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Buka Kanal Koordinasi</span>
                    </button>
                  )}
                </div>
              </div>
            ) : null}

            {/* Quick Character Selector List */}
            <div className="border-t border-[#1C324A] pt-3">
              <div className="mb-2 flex items-center justify-between text-[11px] text-slate-400">
                <span>Pilih Karakter ({actors.length})</span>
                <span>Klik di 3D / Daftar</span>
              </div>
              <div className="max-h-44 space-y-1 overflow-y-auto pr-1">
                {actors.map((a) => {
                  const active = a.id === selectedActor?.id;
                  return (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => setSelectedId(a.id)}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                        active
                          ? 'bg-teal-500/15 text-teal-300'
                          : 'text-slate-300 hover:bg-[#122436]/60'
                      }`}
                    >
                      <span className="truncate font-medium">{a.name}</span>
                      <span className="shrink-0 text-[10px] text-slate-400">
                        {a.kind === 'agent' ? 'Agen AI' : a.roleName.slice(0, 14)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
