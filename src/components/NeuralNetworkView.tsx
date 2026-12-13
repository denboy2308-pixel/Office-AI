import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  Box,
  Check,
  Edit3,
  GitBranch,
  History,
  ListTree,
  Network,
  RotateCcw,
  Search,
  Send,
  Shield,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { realtimeClient } from '../lib/realtime-client.ts';
import type {
  NeuralGraphEdge,
  NeuralGraphNode,
  NeuralGraphPayload,
  NeuralQaResult,
  SessionProfile,
} from '../shared/types.ts';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  StaleDataBanner,
  StatusIndicator,
  formatShortTime,
} from './PageState.tsx';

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

function buildMechanicalBrainCore(): THREE.Group {
  const group = new THREE.Group();

  const titaniumMat = new THREE.MeshPhysicalMaterial({
    color: 0x16324a,
    metalness: 0.88,
    roughness: 0.22,
    clearcoat: 0.7,
  });
  const tealCoreMat = new THREE.MeshStandardMaterial({
    color: 0x14b8a6,
    emissive: 0x0d9488,
    emissiveIntensity: 0.75,
    metalness: 0.35,
    roughness: 0.2,
  });
  const wireMat = new THREE.MeshStandardMaterial({
    color: 0x5eead4,
    metalness: 0.9,
    roughness: 0.18,
    wireframe: true,
  });

  // Left and Right Mechanical Cerebral Lobes (faceted precision shells)
  const leftLobe = new THREE.Mesh(new THREE.IcosahedronGeometry(0.92, 1), titaniumMat);
  leftLobe.scale.set(0.86, 0.98, 1.18);
  leftLobe.position.set(-0.46, 0.05, 0);

  const rightLobe = new THREE.Mesh(new THREE.IcosahedronGeometry(0.92, 1), titaniumMat);
  rightLobe.scale.set(0.86, 0.98, 1.18);
  rightLobe.position.set(0.46, 0.05, 0);

  // Inner glowing synaptic core
  const innerCore = new THREE.Mesh(new THREE.OctahedronGeometry(0.68, 2), tealCoreMat);

  // Outer neural mesh cage
  const neuralCage = new THREE.Mesh(new THREE.IcosahedronGeometry(1.38, 1), wireMat);

  // 3 Counter-rotating Gyroscopic Rings
  const ring1 = new THREE.Mesh(
    new THREE.TorusGeometry(1.72, 0.035, 10, 48),
    new THREE.MeshStandardMaterial({ color: 0x2dd4bf, metalness: 0.85, roughness: 0.2 }),
  );
  ring1.rotation.x = Math.PI / 3;

  const ring2 = new THREE.Mesh(
    new THREE.TorusGeometry(1.96, 0.025, 10, 48),
    new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.8, roughness: 0.25 }),
  );
  ring2.rotation.y = Math.PI / 4;

  const ring3 = new THREE.Mesh(
    new THREE.TorusGeometry(2.18, 0.02, 10, 48),
    new THREE.MeshStandardMaterial({ color: 0x1e3a5f, metalness: 0.85, roughness: 0.3 }),
  );
  ring3.rotation.x = -Math.PI / 2.4;

  // Stem pedestal connector
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.42, 0.72, 8), titaniumMat);
  stem.position.y = -1.02;

  group.add(leftLobe, rightLobe, innerCore, neuralCage, ring1, ring2, ring3, stem);
  group.userData['brainRings'] = { ring1, ring2, ring3, neuralCage };
  return group;
}

interface PositionedNode {
  node: NeuralGraphNode;
  x3: number;
  y3: number;
  z3: number;
  x2: number;
  y2: number;
}

function computeLayout(nodes: NeuralGraphNode[]): PositionedNode[] {
  const owners = nodes.filter((n) => n.entityType === 'owner');
  const members = nodes.filter((n) => n.entityType === 'member');
  const agents = nodes.filter((n) => n.entityType === 'agent');
  const knowledge = nodes.filter((n) => n.entityType === 'knowledge');

  const result: PositionedNode[] = [];

  owners.forEach((node) => {
    result.push({ node, x3: 0, y3: 0, z3: 0, x2: 0, y2: 0 });
  });

  members.forEach((node, idx) => {
    const angle = (idx / Math.max(members.length, 1)) * Math.PI * 2 - Math.PI / 2;
    result.push({
      node,
      x3: Math.cos(angle) * 5.2,
      y3: 1.25 * Math.sin(idx * 1.4),
      z3: Math.sin(angle) * 5.2,
      x2: Math.cos(angle) * 145,
      y2: Math.sin(angle) * 145,
    });
  });

  agents.forEach((node, idx) => {
    const angle = (idx / Math.max(agents.length, 1)) * Math.PI * 2 + Math.PI / 6;
    result.push({
      node,
      x3: Math.cos(angle) * 7.8,
      y3: 2.35 * (idx % 2 === 0 ? 1 : -0.8),
      z3: Math.sin(angle) * 7.8,
      x2: Math.cos(angle) * 235,
      y2: Math.sin(angle) * 235,
    });
  });

  knowledge.forEach((node, idx) => {
    const angle = (idx / Math.max(knowledge.length, 1)) * Math.PI * 2 + 0.35;
    result.push({
      node,
      x3: Math.cos(angle) * 10.6,
      y3: Math.sin(idx * 2.1) * 2.4,
      z3: Math.sin(angle) * 10.6,
      x2: Math.cos(angle) * 335,
      y2: Math.sin(angle) * 335,
    });
  });

  return result;
}

export function NeuralNetworkView({
  session,
  initialFilter,
  default2D = false,
  reducedMotion = false,
}: {
  session: SessionProfile;
  initialFilter?: string;
  default2D?: boolean;
  reducedMotion?: boolean;
}) {
  const [data, setData] = useState<NeuralGraphPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<'3d' | '2d' | 'flow'>(default2D ? '2d' : '3d');
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>(initialFilter || 'all');
  const [showAiProposed, setShowAiProposed] = useState(true);
  const [showRevoked, setShowRevoked] = useState(false);
  const [zoom2D, setZoom2D] = useState(1);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<number | null>(null);

  // Correction version & revoke inline forms
  const [showCorrectForm, setShowCorrectForm] = useState(false);
  const [corrTitle, setCorrTitle] = useState('');
  const [corrSummary, setCorrSummary] = useState('');
  const [corrPrevention, setCorrPrevention] = useState('');
  const [corrReason, setCorrReason] = useState('');
  const [revokeReason, setRevokeReason] = useState('');
  const [busyAction, setBusyAction] = useState(false);

  // Natural Language Neural Network Q&A (#5)
  const [qaQuestion, setQaQuestion] = useState('');
  const [qaBusy, setQaBusy] = useState(false);
  const [qaResult, setQaResult] = useState<NeuralQaResult | null>(null);
  const [qaError, setQaError] = useState<string | null>(null);

  const mountRef = useRef<HTMLDivElement | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const selectedNodeRef = useRef<string | null>(selectedNodeId);
  selectedNodeRef.current = selectedNodeId;

  const canReview =
    session.effectiveMember.isOwner ||
    session.effectiveMember.permissions.includes('neural:review');

  const loadGraph = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    else setRefreshing(true);
    setError(null);
    try {
      const res = await authFetch('/api/neural-network');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memuat peta Neural Network.');
      const payload = json as NeuralGraphPayload;
      setData(payload);
      setSelectedNodeId((prev) => prev ?? payload.nodes[0]?.id ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat peta Neural Network.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadGraph(false);
  }, [loadGraph]);

  useEffect(() => {
    return realtimeClient.subscribe((evt) => {
      if (evt.type === 'knowledge:updated' || evt.type === 'issue:updated' || evt.type === 'project:updated') {
        void loadGraph(true);
      }
    });
  }, [loadGraph]);

  const filteredNodes = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.nodes.filter((n) => {
      if (n.entityType === 'owner') return true; // Keep central core anchor visible
      if (typeFilter !== 'all') {
        if (typeFilter === 'people' && n.entityType !== 'member') return false;
        if (typeFilter === 'agent' && n.entityType !== 'agent') return false;
        if (
          ['project', 'issue', 'decision', 'document', 'procedure', 'learning'].includes(typeFilter) &&
          n.subType !== typeFilter
        ) {
          return false;
        }
      }
      if (q) {
        return (
          n.label.toLowerCase().includes(q) ||
          n.summary.toLowerCase().includes(q) ||
          (n.code ?? '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [data, search, typeFilter]);

  const filteredEdges = useMemo(() => {
    if (!data) return [];
    const nodeIds = new Set(filteredNodes.map((n) => n.id));
    return data.edges.filter((e) => {
      if (!nodeIds.has(e.fromNodeId) || !nodeIds.has(e.toNodeId)) return false;
      if (e.verificationStatus === 'ai_proposed' && !showAiProposed) return false;
      if (e.verificationStatus === 'revoked' && !showRevoked) return false;
      return true;
    });
  }, [data, filteredNodes, showAiProposed, showRevoked]);

  const positioned = useMemo(() => computeLayout(filteredNodes), [filteredNodes]);
  const posMap = useMemo(() => new Map(positioned.map((p) => [p.node.id, p])), [positioned]);

  // 3D Three.js Neural Network Scene
  useEffect(() => {
    if (viewMode !== '3d' || positioned.length === 0) return;
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();
    const width = container.clientWidth || 780;
    const height = container.clientHeight || 520;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x050c15);
    scene.fog = new THREE.FogExp2(0x050c15, 0.016);

    const camera = new THREE.PerspectiveCamera(46, width / height, 0.1, 160);
    camera.position.set(0, 10.5, 22);
    camera.lookAt(0, 0, 0);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.minDistance = 7;
    controls.maxDistance = 42;
    controlsRef.current = controls;

    // Lights
    scene.add(new THREE.HemisphereLight(0x7dd3fc, 0x07111c, 0.9));
    const key = new THREE.DirectionalLight(0xfef3c7, 1.4);
    key.position.set(12, 16, 12);
    scene.add(key);
    const rim = new THREE.PointLight(0x14b8a6, 3.2, 26);
    rim.position.set(0, 1.5, 0);
    scene.add(rim);

    // Subtle concentric orbital guide rings
    [5.2, 7.8, 10.6].forEach((radius) => {
      const orbitGeo = new THREE.RingGeometry(radius - 0.025, radius + 0.025, 72);
      const orbitMat = new THREE.MeshBasicMaterial({
        color: 0x1a3652,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.5,
      });
      const orbit = new THREE.Mesh(orbitGeo, orbitMat);
      orbit.rotation.x = Math.PI / 2;
      scene.add(orbit);
    });

    const clickables: THREE.Object3D[] = [];
    let brainGroup: THREE.Group | null = null;
    const nodeMeshes = new Map<string, THREE.Object3D>();

    positioned.forEach((p) => {
      const { node } = p;
      if (node.entityType === 'owner') {
        brainGroup = buildMechanicalBrainCore();
        brainGroup.position.set(0, 0, 0);
        scene.add(brainGroup);

        const proxy = new THREE.Mesh(
          new THREE.SphereGeometry(2.1, 12, 12),
          new THREE.MeshBasicMaterial({ visible: false }),
        );
        proxy.userData['nodeId'] = node.id;
        brainGroup.add(proxy);
        clickables.push(proxy);
        nodeMeshes.set(node.id, brainGroup);
        return;
      }

      const color = new THREE.Color(node.accentColor);
      let mesh: THREE.Mesh;

      if (node.entityType === 'agent') {
        mesh = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.68, 0),
          new THREE.MeshPhysicalMaterial({
            color,
            emissive: color,
            emissiveIntensity: 0.35,
            metalness: 0.75,
            roughness: 0.2,
          }),
        );
      } else if (node.entityType === 'member') {
        mesh = new THREE.Mesh(
          new THREE.SphereGeometry(0.54, 18, 18),
          new THREE.MeshStandardMaterial({
            color,
            roughness: 0.35,
            metalness: 0.3,
          }),
        );
      } else {
        // Knowledge node (faceted crystal/node)
        mesh = new THREE.Mesh(
          new THREE.DodecahedronGeometry(0.58, 0),
          new THREE.MeshStandardMaterial({
            color,
            emissive: color,
            emissiveIntensity: node.verificationStatus === 'draft' ? 0.15 : 0.32,
            roughness: 0.32,
            metalness: 0.45,
          }),
        );
      }

      mesh.position.set(p.x3, p.y3, p.z3);
      mesh.userData['nodeId'] = node.id;
      scene.add(mesh);
      clickables.push(mesh);
      nodeMeshes.set(node.id, mesh);
    });

    // Directed Edges
    filteredEdges.forEach((edge) => {
      const a = posMap.get(edge.fromNodeId);
      const b = posMap.get(edge.toNodeId);
      if (!a || !b) return;
      const pts = [new THREE.Vector3(a.x3, a.y3, a.z3), new THREE.Vector3(b.x3, b.y3, b.z3)];
      const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
      const color =
        edge.verificationStatus === 'ai_proposed'
          ? 0xf59e0b
          : edge.verificationStatus === 'revoked'
            ? 0xf43f5e
            : 0x14b8a6;
      const lineMat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: edge.verificationStatus === 'revoked' ? 0.35 : 0.65,
      });
      const line = new THREE.Line(lineGeo, lineMat);
      scene.add(line);
    });

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downPos = { x: 0, y: 0 };

    const onDown = (e: PointerEvent) => {
      downPos = { x: e.clientX, y: e.clientY };
    };
    const onUp = (e: PointerEvent) => {
      if (Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 6) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(clickables, false);
      if (hits.length > 0) {
        const nid = hits[0].object.userData['nodeId'] as string | undefined;
        if (nid) {
          setSelectedEdgeId(null);
          setSelectedNodeId(nid);
        }
      }
    };

    renderer.domElement.addEventListener('pointerdown', onDown);
    renderer.domElement.addEventListener('pointerup', onUp);

    const onResize = () => {
      if (!mountRef.current) return;
      const w = mountRef.current.clientWidth || 780;
      const h = mountRef.current.clientHeight || 520;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', onResize);

    let frameId = 0;
    let disposed = false;
    const clock = new THREE.Clock();

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const st = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (st === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function tick() {
      if (disposed) return;
      const elapsed = clock.getElapsedTime();

      if (brainGroup && !reducedMotion) {
        const rings = brainGroup.userData['brainRings'] as Record<string, THREE.Object3D> | undefined;
        if (rings) {
          rings.ring1.rotation.z = elapsed * 0.45;
          rings.ring2.rotation.x = elapsed * 0.32;
          rings.ring3.rotation.y = -elapsed * 0.25;
          rings.neuralCage.rotation.y = elapsed * 0.18;
        }
      }

      nodeMeshes.forEach((obj, nid) => {
        if (nid.startsWith('owner-')) return;
        const isSel = selectedNodeRef.current === nid;
        const targetScale = isSel ? 1.38 : 1.0;
        obj.scale.lerp(new THREE.Vector3(targetScale, targetScale, targetScale), 0.15);
      });

      controls.update();
      renderer.render(scene, camera);

      if (isSoftwareGl) afterDraw(tick);
      else frameId = requestAnimationFrame(tick);
    }

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener('resize', onResize);
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('pointerup', onUp);
      controls.dispose();
      renderer.dispose();
    };
  }, [viewMode, positioned, filteredEdges, posMap, reducedMotion]);

  const selectedNode = useMemo(
    () => filteredNodes.find((n) => n.id === selectedNodeId) ?? filteredNodes[0] ?? null,
    [filteredNodes, selectedNodeId],
  );
  const selectedEdge = useMemo(
    () => (selectedEdgeId ? filteredEdges.find((e) => e.id === selectedEdgeId) ?? null : null),
    [filteredEdges, selectedEdgeId],
  );

  const relatedEdgesForNode = useMemo(() => {
    if (!selectedNode) return [];
    return filteredEdges.filter(
      (e) => e.fromNodeId === selectedNode.id || e.toNodeId === selectedNode.id,
    );
  }, [filteredEdges, selectedNode]);

  const handleZoom = (factor: number) => {
    if (viewMode === '2d') {
      setZoom2D((z) => Math.max(0.65, Math.min(1.85, Number((z * factor).toFixed(2)))));
      return;
    }
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    const dir = cam.position.clone().sub(ctrl.target);
    dir.multiplyScalar(factor > 1 ? 0.85 : 1.18);
    cam.position.copy(ctrl.target).add(dir);
    ctrl.update();
  };

  const handleReset = () => {
    if (viewMode === '2d') {
      setZoom2D(1);
      return;
    }
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    cam.position.set(0, 10.5, 22);
    ctrl.target.set(0, 0, 0);
    ctrl.update();
  };

  const handleApproveKnowledge = async (knowledgeId: number) => {
    setBusyAction(true);
    setNotice(null);
    try {
      const res = await authFetch(`/api/knowledge/${knowledgeId}/approve`, { method: 'POST' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal mengesahkan catatan.');
      setNotice('Draf pembelajaran disahkan menjadi pengetahuan resmi di Neural Network.');
      await loadGraph(true);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal mengesahkan catatan.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleCorrectKnowledge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedNode || selectedNode.entityType !== 'knowledge') return;
    setBusyAction(true);
    setNotice(null);
    try {
      const res = await authFetch(`/api/knowledge/${selectedNode.entityId}/correct`, {
        method: 'POST',
        body: JSON.stringify({
          title: corrTitle,
          summary: corrSummary,
          preventionText: corrPrevention,
          correctionReason: corrReason,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal menyimpan versi koreksi.');
      setShowCorrectForm(false);
      setCorrReason('');
      setNotice('Versi koreksi baru tersimpan tanpa menghapus sejarah versi sebelumnya.');
      await loadGraph(true);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal menyimpan versi koreksi.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleReviewRelation = async (relationId: number, action: 'verify' | 'revoke') => {
    if (action === 'revoke' && !revokeReason.trim()) {
      setNotice('Alasan pencabutan relasi wajib diisi agar riwayat tetap dapat diaudit.');
      return;
    }
    setBusyAction(true);
    setNotice(null);
    try {
      const res = await authFetch(`/api/knowledge/relations/${relationId}/review`, {
        method: 'POST',
        body: JSON.stringify({ action, reason: revokeReason }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memproses relasi.');
      setRevokeReason('');
      setNotice(
        action === 'verify'
          ? 'Usulan relasi AI telah disahkan menjadi relasi terverifikasi.'
          : 'Relasi dicabut dan tetap tersimpan dalam riwayat audit.',
      );
      await loadGraph(true);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Gagal memproses relasi.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleAskNeural = async (e: React.FormEvent, presetQuestion?: string) => {
    e.preventDefault();
    const q = (presetQuestion ?? qaQuestion).trim();
    if (!q || qaBusy) return;
    if (presetQuestion) setQaQuestion(presetQuestion);
    setQaBusy(true);
    setQaError(null);
    try {
      const res = await authFetch('/api/neural/ask', {
        method: 'POST',
        body: JSON.stringify({ question: q }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal menanyakan ke Neural Network.');
      setQaResult(json as NeuralQaResult);
    } catch (err) {
      setQaError(err instanceof Error ? err.message : 'Gagal menanyakan ke Neural Network.');
    } finally {
      setQaBusy(false);
    }
  };

  const handleFocusCitation = (cit: NeuralQaResult['citations'][number]) => {
    if (!data) return;
    const direct =
      (cit.nodeId && data.nodes.find((n) => n.id === cit.nodeId)) ||
      data.nodes.find((n) => n.code && n.code.toLowerCase() === cit.code.toLowerCase()) ||
      data.nodes.find((n) => n.label.toLowerCase().includes(cit.title.toLowerCase().slice(0, 18)));
    if (direct) {
      setSelectedEdgeId(null);
      setSelectedNodeId(direct.id);
      setNotice(`Memfokuskan node sitasi: ${direct.label}`);
    } else {
      setNotice(`Referensi ${cit.code} (${cit.title}) tercatat sebagai sumber non-graf.`);
    }
  };

  if (loading && !data) return <LoadingState label="Memuat peta Neural Network Office AI..." />;
  if (error && !data) return <ErrorState message={error} onRetry={() => void loadGraph(false)} />;
  if (!data) return null;

  return (
    <div className="space-y-4">
      {/* Header + Top Search & Filter Bar */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-xs font-medium text-teal-400">
            Memori Operasional Terverifikasi · Sumber Eksplisit &amp; Riwayat Versi
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-50">
            Neural Network
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Menunjukkan hubungan kerja dan pengetahuan antara Owner, tim, agen AI, proyek, isu,
            keputusan, dokumen, dan pembelajaran—bukan pemeringkatan individu.
          </p>
        </div>

        {/* Mode Switcher: Peta 3D | Peta 2D | Mode Alur */}
        <div
          className="inline-flex items-center rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-1"
          role="tablist"
          aria-label="Pilih tampilan Neural Network"
        >
          {(
            [
              { id: '3d', label: 'Peta 3D', icon: Box },
              { id: '2d', label: 'Alternatif 2D', icon: Network },
              { id: 'flow', label: 'Mode Alur', icon: ListTree },
            ] as const
          ).map((m) => {
            const Icon = m.icon;
            return (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={viewMode === m.id}
                onClick={() => setViewMode(m.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  viewMode === m.id ? 'bg-teal-500 text-slate-950' : 'text-slate-300 hover:text-slate-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{m.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Top Search & Filter Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#1C324A] bg-[#0D1B2A] px-4 py-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative w-64">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari node, kode, atau ringkasan..."
              aria-label="Cari pengetahuan di Neural Network"
              className="w-full rounded-lg border border-[#1C324A] bg-[#07111C] py-2 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500"
            />
          </div>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            aria-label="Filter tipe node"
            className="rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-xs text-slate-200"
          >
            <option value="all">Semua Tipe Node</option>
            <option value="people">Karyawan Office Pusat</option>
            <option value="agent">Agen AI Spesialis</option>
            <option value="project">Proyek</option>
            <option value="issue">Isu</option>
            <option value="decision">Keputusan</option>
            <option value="document">Dokumen</option>
            <option value="procedure">Prosedur</option>
            <option value="learning">Pembelajaran</option>
          </select>

          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={showAiProposed}
              onChange={(e) => setShowAiProposed(e.target.checked)}
            />
            <span>Usulan AI</span>
          </label>

          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={showRevoked}
              onChange={(e) => setShowRevoked(e.target.checked)}
            />
            <span>Riwayat Dicabut</span>
          </label>
        </div>

        {viewMode !== 'flow' && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleZoom(1.2)}
              aria-label="Perbesar graf"
              className="rounded-lg border border-[#274563] bg-[#122436] p-1.5 text-slate-200 hover:border-teal-500/60"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => handleZoom(0.85)}
              aria-label="Perkecil graf"
              className="rounded-lg border border-[#274563] bg-[#122436] p-1.5 text-slate-200 hover:border-teal-500/60"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={handleReset}
              aria-label="Pusatkan graf"
              className="inline-flex items-center gap-1 rounded-lg border border-[#274563] bg-[#122436] px-2.5 py-1.5 text-xs text-slate-200 hover:border-teal-500/60"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Pusatkan</span>
            </button>
          </div>
        )}
      </div>

      {/* Tanya Neural Network (AI Q&A Berbasis Sumber Berizin) */}
      <section className="rounded-xl border border-teal-500/30 bg-[#0D1B2A] p-4">
        <form onSubmit={(e) => void handleAskNeural(e)} className="flex flex-col gap-2.5 sm:flex-row">
          <div className="relative flex-1">
            <Sparkles className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-teal-400" />
            <input
              value={qaQuestion}
              onChange={(e) => setQaQuestion(e.target.value)}
              disabled={qaBusy}
              placeholder="Tanya langsung ke memori perusahaan (mis. 'Apa hambatan proyek aktif dan solusinya?')"
              aria-label="Tanya Neural Network"
              className="w-full rounded-lg border border-[#1C324A] bg-[#07111C] py-2 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500"
            />
          </div>
          <button
            type="submit"
            disabled={qaBusy || !qaQuestion.trim()}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-400 disabled:opacity-50 whitespace-nowrap"
          >
            <Send className="h-3.5 w-3.5" />
            <span>{qaBusy ? 'Mencari di Neural...' : 'Tanya Neural AI'}</span>
          </button>
        </form>

        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="text-slate-400">Contoh cepat:</span>
          {[
            'Apa hambatan proyek aktif saat ini?',
            'Ringkas keputusan dan pembelajaran resmi terbaru',
            'Isu kritis apa yang perlu ditangani minggu ini?',
          ].map((preset) => (
            <button
              key={preset}
              type="button"
              disabled={qaBusy}
              onClick={(e) => void handleAskNeural(e, preset)}
              className="rounded-md border border-[#1C324A] bg-[#07111C] px-2 py-0.5 text-slate-300 hover:border-teal-500/60 hover:text-teal-300"
            >
              {preset}
            </button>
          ))}
        </div>

        {qaError && (
          <div className="mt-3 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {qaError}
          </div>
        )}

        {qaResult && (
          <div className="mt-3 space-y-2.5 rounded-lg border border-[#1C324A] bg-[#07111C] p-3.5">
            <div className="flex items-start justify-between gap-2">
              <p className="whitespace-pre-line text-xs leading-relaxed text-slate-200">
                {qaResult.answer}
              </p>
              <button
                type="button"
                onClick={() => setQaResult(null)}
                aria-label="Tutup jawaban Neural AI"
                className="shrink-0 text-slate-500 hover:text-slate-300"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {qaResult.confidenceNote && (
              <p className="text-[11px] text-slate-400">{qaResult.confidenceNote}</p>
            )}
            {qaResult.citations.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 border-t border-[#1C324A] pt-2 text-[11px]">
                <span className="font-medium text-teal-300">Sitasi sumber (klik untuk fokus):</span>
                {qaResult.citations.map((cit, idx) => (
                  <button
                    key={`${cit.code}-${idx}`}
                    type="button"
                    onClick={() => handleFocusCitation(cit)}
                    className="inline-flex items-center gap-1 rounded border border-teal-500/35 bg-teal-500/10 px-2 py-0.5 text-teal-200 hover:bg-teal-500/20"
                  >
                    <span className="font-mono text-teal-400">{cit.code}</span>
                    <span>{cit.title}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      <StaleDataBanner
        lastUpdatedAt={data.lastUpdatedAt}
        onRefresh={() => void loadGraph(true)}
        refreshing={refreshing}
      />

      {notice && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-teal-500/35 bg-teal-500/10 px-4 py-2.5 text-xs text-teal-200">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Tutup">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Main Split: Interactive Graph Left (8 cols) + Fixed Detail Panel Right (4 cols) */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Left Graph / Flow Stage */}
        <div className="overflow-hidden rounded-xl border border-[#1C324A] bg-[#050C15] xl:col-span-8">
          {viewMode === '3d' && (
            <div className="relative h-[560px] w-full">
              <div ref={mountRef} className="h-full w-full cursor-grab active:cursor-grabbing" />
              <div className="absolute bottom-3 left-3 flex flex-wrap items-center gap-3 rounded-lg border border-[#1C324A] bg-[#0D1B2A]/95 px-3 py-2 text-[11px] text-slate-300">
                <span>Pusat: Otak Mesin 3D (Owner)</span>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span>Cincin 1: Karyawan</span>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span>Cincin 2: Agen AI</span>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span>Cincin 3: Pengetahuan ({filteredNodes.length} node · {filteredEdges.length} relasi)</span>
              </div>
            </div>
          )}

          {viewMode === '2d' && (
            <div className="flex h-[560px] w-full items-center justify-center overflow-auto bg-[#050C15] p-4">
              <svg
                viewBox="-410 -400 820 800"
                style={{ transform: `scale(${zoom2D})`, transition: 'transform 180ms ease' }}
                className="h-full w-full max-w-[760px]"
                role="img"
                aria-label="Peta pengetahuan 2D interaktif Neural Network"
              >
                {/* Concentric guides */}
                {[145, 235, 335].map((r) => (
                  <circle
                    key={r}
                    cx="0"
                    cy="0"
                    r={r}
                    fill="none"
                    stroke="#162C42"
                    strokeDasharray="4 6"
                    strokeWidth="1.2"
                  />
                ))}

                {/* Directed Edges */}
                {filteredEdges.map((edge) => {
                  const a = posMap.get(edge.fromNodeId);
                  const b = posMap.get(edge.toNodeId);
                  if (!a || !b) return null;
                  const isSel = selectedEdgeId === edge.id;
                  const stroke =
                    edge.verificationStatus === 'ai_proposed'
                      ? '#F59E0B'
                      : edge.verificationStatus === 'revoked'
                        ? '#F43F5E'
                        : '#14B8A6';
                  return (
                    <g
                      key={edge.id}
                      onClick={() => setSelectedEdgeId(edge.id)}
                      className="cursor-pointer"
                    >
                      <line
                        x1={a.x2}
                        y1={a.y2}
                        x2={b.x2}
                        y2={b.y2}
                        stroke={stroke}
                        strokeWidth={isSel ? 3 : 1.5}
                        strokeOpacity={edge.verificationStatus === 'revoked' ? 0.35 : 0.7}
                        strokeDasharray={edge.verificationStatus === 'ai_proposed' ? '6 4' : undefined}
                      />
                    </g>
                  );
                })}

                {/* Nodes */}
                {positioned.map((p) => {
                  const { node } = p;
                  const isSel = selectedNode?.id === node.id && !selectedEdge;
                  const r = node.entityType === 'owner' ? 32 : node.entityType === 'agent' ? 20 : 16;
                  return (
                    <g
                      key={node.id}
                      transform={`translate(${p.x2}, ${p.y2})`}
                      onClick={() => {
                        setSelectedEdgeId(null);
                        setSelectedNodeId(node.id);
                      }}
                      className="cursor-pointer"
                      role="button"
                      tabIndex={0}
                      aria-label={`${node.label} (${node.subType})`}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedEdgeId(null);
                          setSelectedNodeId(node.id);
                        }
                      }}
                    >
                      {isSel && (
                        <circle
                          r={r + 7}
                          fill="none"
                          stroke="#14B8A6"
                          strokeWidth="2.5"
                        />
                      )}
                      <circle
                        r={r}
                        fill="#0D1B2A"
                        stroke={node.accentColor}
                        strokeWidth={node.entityType === 'owner' ? 3 : 2}
                      />
                      <text
                        y="4"
                        textAnchor="middle"
                        fill="#F1F5F9"
                        fontSize={node.entityType === 'owner' ? 11 : 9}
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {node.entityType === 'owner' ? 'OWNER' : node.code ?? node.subType.slice(0, 4)}
                      </text>
                      <text
                        y={r + 14}
                        textAnchor="middle"
                        fill="#CBD5E1"
                        fontSize="10"
                        fontFamily="DM Sans, sans-serif"
                      >
                        {node.label.length > 22 ? `${node.label.slice(0, 21)}…` : node.label}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
          )}

          {viewMode === 'flow' && (
            <div className="h-[560px] overflow-y-auto bg-[#07111C] p-5">
              <div className="mb-4 border-b border-[#1C324A] pb-3">
                <h2 className="text-sm font-semibold text-slate-100">
                  Mode Alur — Penelusuran Kronologi Pengetahuan
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Jejak peristiwa kerja → isu → keputusan → draf pembelajaran → pengetahuan resmi bersumber eksplisit.
                </p>
              </div>
              {data.flowEvents.length === 0 ? (
                <EmptyState
                  title="Belum ada alur pengetahuan"
                  description="Aktivitas proyek dan penyelesaian isu akan muncul secara kronologis di sini."
                />
              ) : (
                <ol className="space-y-3">
                  {data.flowEvents.map((ev) => (
                    <li
                      key={ev.id}
                      onClick={() => {
                        if (ev.nodeId) {
                          setSelectedEdgeId(null);
                          setSelectedNodeId(ev.nodeId);
                        }
                      }}
                      className={`rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-4 transition-colors ${
                        ev.nodeId ? 'cursor-pointer hover:border-teal-500/50' : ''
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-teal-400">{ev.stage}</span>
                        <span className="font-mono tabular-nums text-slate-500">
                          {formatShortTime(ev.createdAt)}
                        </span>
                      </div>
                      <h3 className="mt-1 text-sm font-semibold text-slate-100">{ev.title}</h3>
                      <p className="mt-1 text-xs text-slate-300">{ev.summary}</p>
                      <div className="mt-2 text-[11px] text-slate-400">
                        Pelaku: {ev.actorName} · Sumber: <span className="text-slate-200">{ev.sourceLabel}</span>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}

          {/* Bottom Node Quick Picker for Keyboard Accessibility */}
          <div className="flex items-center gap-2 overflow-x-auto border-t border-[#1C324A] bg-[#0D1B2A] px-4 py-2.5">
            {filteredNodes.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => {
                  setSelectedEdgeId(null);
                  setSelectedNodeId(n.id);
                }}
                className={`shrink-0 rounded-lg border px-2.5 py-1 text-xs transition-colors whitespace-nowrap ${
                  selectedNode?.id === n.id && !selectedEdge
                    ? 'border-teal-500 bg-teal-500/15 text-teal-200'
                    : 'border-[#1C324A] bg-[#07111C] text-slate-300 hover:border-[#2C4D6E]'
                }`}
              >
                {n.code ? `${n.code} · ` : ''}
                {n.label.length > 24 ? `${n.label.slice(0, 23)}…` : n.label}
              </button>
            ))}
          </div>
        </div>

        {/* Right Fixed Detail Panel */}
        <aside className="flex h-[615px] flex-col overflow-y-auto rounded-xl border border-[#1C324A] bg-[#0D1B2A] p-5 xl:col-span-4">
          {selectedEdge ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-[#1C324A] pb-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-teal-400">
                  <GitBranch className="h-4 w-4" />
                  <span>Detail Hubungan Graf</span>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedEdgeId(null)}
                  className="text-xs text-slate-400 hover:text-slate-200"
                >
                  Kembali ke Node
                </button>
              </div>

              <div>
                <StatusIndicator
                  status={
                    selectedEdge.verificationStatus === 'verified'
                      ? 'Terverifikasi'
                      : selectedEdge.verificationStatus === 'ai_proposed'
                        ? 'Usulan AI'
                        : 'Dicabut (Riwayat)'
                  }
                />
                <h3 className="mt-2 text-sm font-semibold text-slate-100">
                  {selectedEdge.fromLabel} → <span className="text-teal-400">{selectedEdge.relationType}</span> →{' '}
                  {selectedEdge.toLabel}
                </h3>
              </div>

              <div className="space-y-2 rounded-lg border border-[#1C324A] bg-[#07111C] p-3.5 text-xs">
                <div>
                  <span className="text-slate-400">Sumber Eksplisit: </span>
                  <span className="text-slate-100">{selectedEdge.sourceTitle}</span>
                </div>
                <div>
                  <span className="text-slate-400">Referensi: </span>
                  <span className="font-mono text-teal-400">{selectedEdge.sourceRef}</span>
                </div>
                <div>
                  <span className="text-slate-400">Pembuat: </span>
                  <span className="text-slate-200">{selectedEdge.createdByName}</span>
                </div>
                <div>
                  <span className="text-slate-400">Izin Akses: </span>
                  <span className="text-slate-200">{selectedEdge.accessScope}</span>
                </div>
                <div>
                  <span className="text-slate-400">Waktu: </span>
                  <span className="font-mono tabular-nums text-slate-300">
                    {formatShortTime(selectedEdge.updatedAt)}
                  </span>
                </div>
                {selectedEdge.revokedReason && (
                  <div className="border-t border-[#1C324A] pt-2 text-rose-300">
                    Alasan Pencabutan: {selectedEdge.revokedReason}
                  </div>
                )}
              </div>

              {canReview && selectedEdge.verificationStatus !== 'revoked' && (
                <div className="space-y-3 border-t border-[#1C324A] pt-3">
                  {selectedEdge.verificationStatus === 'ai_proposed' && (
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => void handleReviewRelation(selectedEdge.id, 'verify')}
                      className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-teal-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-400"
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>Sahkan Usulan AI</span>
                    </button>
                  )}

                  <div className="space-y-2">
                    <input
                      value={revokeReason}
                      onChange={(e) => setRevokeReason(e.target.value)}
                      placeholder="Alasan pencabutan relasi (wajib)..."
                      className="w-full rounded-lg border border-[#1C324A] bg-[#07111C] px-3 py-2 text-xs text-slate-100"
                    />
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => void handleReviewRelation(selectedEdge.id, 'revoke')}
                      className="w-full rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
                    >
                      Cabut Relasi (Tetap Simpan di Riwayat)
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : selectedNode ? (
            <div className="space-y-4">
              <div className="border-b border-[#1C324A] pb-3.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-mono text-teal-400">
                    {selectedNode.code ?? selectedNode.subType}
                    {selectedNode.versionNumber ? ` · v${selectedNode.versionNumber}` : ''}
                  </span>
                  <StatusIndicator
                    status={
                      selectedNode.verificationStatus === 'verified'
                        ? 'Terverifikasi'
                        : selectedNode.verificationStatus === 'draft'
                          ? 'Draf Menunggu Tinjauan'
                          : selectedNode.verificationStatus
                    }
                  />
                </div>
                <h2 className="mt-1.5 text-base font-semibold text-slate-50">{selectedNode.label}</h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-300">{selectedNode.summary}</p>
              </div>

              {/* Metadata Grid */}
              <div className="space-y-1.5 rounded-lg border border-[#1C324A] bg-[#07111C] p-3 text-xs">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400">Jenis</span>
                  <span className="font-medium text-slate-200">{selectedNode.subType}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400">Pemilik</span>
                  <span className="text-slate-200">{selectedNode.ownerName}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400">Izin Akses</span>
                  <span className="inline-flex items-center gap-1 text-slate-200">
                    <Shield className="h-3 w-3 text-teal-400" />
                    {selectedNode.accessScope}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400">Pembaruan</span>
                  <span className="font-mono tabular-nums text-slate-300">
                    {formatShortTime(selectedNode.updatedAt)}
                  </span>
                </div>
              </div>

              {/* Structured Learning Breakdown */}
              {selectedNode.details?.problemText && (
                <div className="space-y-2 rounded-lg border border-[#1C324A] bg-[#07111C] p-3 text-xs">
                  <div>
                    <div className="font-semibold text-slate-300">Masalah</div>
                    <p className="mt-0.5 text-slate-400">{selectedNode.details.problemText}</p>
                  </div>
                  {selectedNode.details.causeText && (
                    <div>
                      <div className="font-semibold text-slate-300">Penyebab</div>
                      <p className="mt-0.5 text-slate-400">{selectedNode.details.causeText}</p>
                    </div>
                  )}
                  {selectedNode.details.stepsText && (
                    <div>
                      <div className="font-semibold text-slate-300">Langkah Penyelesaian</div>
                      <p className="mt-0.5 text-slate-400">{selectedNode.details.stepsText}</p>
                    </div>
                  )}
                  {selectedNode.details.preventionText && (
                    <div>
                      <div className="font-semibold text-teal-300">Langkah Pencegahan</div>
                      <p className="mt-0.5 text-slate-300">{selectedNode.details.preventionText}</p>
                    </div>
                  )}
                </div>
              )}

              {/* Owner Actions for Draft Approval or Version Correction */}
              {canReview && selectedNode.entityType === 'knowledge' && (
                <div className="space-y-2">
                  {selectedNode.verificationStatus === 'draft' && (
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => void handleApproveKnowledge(selectedNode.entityId)}
                      className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-teal-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-400"
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>Sahkan Menjadi Pengetahuan Resmi</span>
                    </button>
                  )}

                  {!showCorrectForm ? (
                    <button
                      type="button"
                      onClick={() => {
                        setCorrTitle(selectedNode.label);
                        setCorrSummary(selectedNode.summary);
                        setCorrPrevention(selectedNode.details?.preventionText ?? '');
                        setShowCorrectForm(true);
                      }}
                      className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#274563] bg-[#122436] px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-teal-500/60"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      <span>Buat Versi Koreksi Baru</span>
                    </button>
                  ) : (
                    <form
                      onSubmit={handleCorrectKnowledge}
                      className="space-y-2 rounded-lg border border-teal-500/40 bg-[#07111C] p-3"
                    >
                      <div className="text-xs font-semibold text-teal-300">
                        Koreksi via Versi Baru (Sejarah Lama Tetap Tersimpan)
                      </div>
                      <input
                        required
                        value={corrTitle}
                        onChange={(e) => setCorrTitle(e.target.value)}
                        placeholder="Judul terbaru"
                        className="w-full rounded border border-[#1C324A] bg-[#0D1B2A] px-2.5 py-1.5 text-xs text-slate-100"
                      />
                      <textarea
                        required
                        rows={2}
                        value={corrSummary}
                        onChange={(e) => setCorrSummary(e.target.value)}
                        placeholder="Ringkasan terkoreksi"
                        className="w-full rounded border border-[#1C324A] bg-[#0D1B2A] px-2.5 py-1.5 text-xs text-slate-100"
                      />
                      <input
                        required
                        value={corrReason}
                        onChange={(e) => setCorrReason(e.target.value)}
                        placeholder="Alasan koreksi (wajib)"
                        className="w-full rounded border border-[#1C324A] bg-[#0D1B2A] px-2.5 py-1.5 text-xs text-slate-100"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setShowCorrectForm(false)}
                          className="rounded border border-[#274563] px-2.5 py-1 text-xs text-slate-300"
                        >
                          Batal
                        </button>
                        <button
                          type="submit"
                          disabled={busyAction}
                          className="rounded bg-teal-500 px-3 py-1 text-xs font-semibold text-slate-950"
                        >
                          Simpan Versi
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}

              {/* Explicit Sources */}
              <div>
                <h3 className="text-xs font-semibold text-slate-300">Sumber Eksplisit</h3>
                <ul className="mt-1.5 space-y-1.5 text-xs">
                  {selectedNode.sources.map((src) => (
                    <li
                      key={`${selectedNode.id}-s-${src.id}`}
                      className="rounded-lg border border-[#1C324A] bg-[#07111C] p-2.5"
                    >
                      <div className="font-medium text-teal-300">{src.sourceTitle}</div>
                      <div className="mt-0.5 text-slate-400">{src.sourceDetail}</div>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Connected Relations (Clickable!) */}
              {relatedEdgesForNode.length > 0 && (
                <div>
                  <h3 className="text-xs font-semibold text-slate-300">
                    Hubungan Terarah ({relatedEdgesForNode.length})
                  </h3>
                  <div className="mt-1.5 space-y-1.5">
                    {relatedEdgesForNode.map((edge) => (
                      <button
                        key={edge.id}
                        type="button"
                        onClick={() => setSelectedEdgeId(edge.id)}
                        className="w-full rounded-lg border border-[#1C324A] bg-[#07111C] p-2.5 text-left text-xs transition-colors hover:border-teal-500/50"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-teal-400">{edge.relationType}</span>
                          <StatusIndicator
                            status={
                              edge.verificationStatus === 'verified'
                                ? 'Terverifikasi'
                                : edge.verificationStatus === 'ai_proposed'
                                  ? 'Usulan AI'
                                  : 'Dicabut'
                            }
                          />
                        </div>
                        <div className="mt-1 text-slate-200">
                          {edge.fromLabel} → {edge.toLabel}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          Sumber: {edge.sourceTitle}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Version History */}
              {selectedNode.versions.length > 0 && (
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
                    <History className="h-3.5 w-3.5 text-teal-400" />
                    <span>Riwayat Versi &amp; Koreksi</span>
                  </div>
                  <ul className="mt-1.5 space-y-1.5 text-xs">
                    {selectedNode.versions.map((v) => (
                      <li key={v.id} className="rounded-lg border border-[#1C324A] bg-[#07111C] p-2.5">
                        <div className="flex justify-between font-mono text-[11px] text-slate-400">
                          <span className="text-teal-400">v{v.versionNumber} · {v.editorName}</span>
                          <span>{formatShortTime(v.createdAt)}</span>
                        </div>
                        <div className="mt-1 text-slate-200">{v.correctionReason}</div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ) : (
            <p className="text-xs text-slate-400">Pilih node atau relasi untuk melihat detail.</p>
          )}
        </aside>
      </div>
    </div>
  );
}
