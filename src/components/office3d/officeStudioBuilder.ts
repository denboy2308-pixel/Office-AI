import * as THREE from 'three';
import type { WhiteboardStats } from '../../shared/types.ts';

export type RoutineMode = 'auto' | 'work' | 'meeting' | 'sholat' | 'canteen' | 'swim';
export type ActiveRoutine = 'work' | 'meeting' | 'sholat' | 'canteen' | 'swim';

export interface StudioThemePreset {
  name: string;
  wallHex: string;
  floorHex: string;
  backdropHex: string;
  brightness: number;
}

export const STUDIO_THEME_PRESETS: StudioThemePreset[] = [
  {
    name: 'Ungu Muda & Abu',
    wallHex: '#C8BDD8',
    floorHex: '#D2D5DA',
    backdropHex: '#090B10',
    brightness: 0.82,
  },
  {
    name: 'Hangat Arsitektural',
    wallHex: '#D8CFC2',
    floorHex: '#CFC7B8',
    backdropHex: '#101216',
    brightness: 0.88,
  },
  {
    name: 'Mode Gelap Minimalis',
    wallHex: '#7A8294',
    floorHex: '#9299A6',
    backdropHex: '#06080D',
    brightness: 0.78,
  },
  {
    name: 'Biru Laut Tenang',
    wallHex: '#B6CADB',
    floorHex: '#CFD6DC',
    backdropHex: '#08101A',
    brightness: 0.84,
  },
];

export const AVATAR_STYLE_OPTIONS: Array<{ id: string; label: string; hex: string }> = [
  { id: 'teal', label: 'Teal Korporat', hex: '#14B8A6' },
  { id: 'navy', label: 'Biru Navy', hex: '#2563EB' },
  { id: 'lavender', label: 'Ungu Elegan', hex: '#8B5CF6' },
  { id: 'emerald', label: 'Hijau Zamrud', hex: '#10B981' },
  { id: 'amber', label: 'Kuning Emas', hex: '#D97706' },
  { id: 'rose', label: 'Merah Marun', hex: '#E11D48' },
  { id: 'slate', label: 'Abu Profesional', hex: '#64748B' },
];

export function resolveAvatarShirtHex(avatarStyle: string | undefined, fallbackHex: string): string {
  const found = AVATAR_STYLE_OPTIONS.find((o) => o.id === avatarStyle);
  return found ? found.hex : fallbackHex;
}

export interface CityPrayerSchedule {
  cityLabel: string;
  tzLabel: string;
  subuh: number; // minutes from midnight
  dzuhur: number;
  ashar: number;
  maghrib: number;
  isya: number;
}

const CITY_PRAYER_TABLE: Record<string, CityPrayerSchedule> = {
  jakarta: { cityLabel: 'Jakarta', tzLabel: 'WIB', subuh: 278, dzuhur: 716, ashar: 916, maghrib: 1076, isya: 1146 },
  bandung: { cityLabel: 'Bandung', tzLabel: 'WIB', subuh: 274, dzuhur: 712, ashar: 912, maghrib: 1073, isya: 1143 },
  surabaya: { cityLabel: 'Surabaya', tzLabel: 'WIB', subuh: 256, dzuhur: 694, ashar: 894, maghrib: 1054, isya: 1124 },
  yogyakarta: { cityLabel: 'Yogyakarta', tzLabel: 'WIB', subuh: 263, dzuhur: 702, ashar: 902, maghrib: 1063, isya: 1133 },
  semarang: { cityLabel: 'Semarang', tzLabel: 'WIB', subuh: 264, dzuhur: 703, ashar: 903, maghrib: 1062, isya: 1132 },
  medan: { cityLabel: 'Medan', tzLabel: 'WIB', subuh: 302, dzuhur: 748, ashar: 946, maghrib: 1110, isya: 1180 },
  makassar: { cityLabel: 'Makassar', tzLabel: 'WITA', subuh: 282, dzuhur: 722, ashar: 920, maghrib: 1082, isya: 1152 },
  denpasar: { cityLabel: 'Denpasar', tzLabel: 'WITA', subuh: 298, dzuhur: 738, ashar: 938, maghrib: 1098, isya: 1168 },
  balikpapan: { cityLabel: 'Balikpapan', tzLabel: 'WITA', subuh: 288, dzuhur: 728, ashar: 926, maghrib: 1088, isya: 1158 },
};

export function getCityPrayerSchedule(city?: string): CityPrayerSchedule {
  const key = (city ?? 'jakarta').trim().toLowerCase();
  for (const [k, sched] of Object.entries(CITY_PRAYER_TABLE)) {
    if (key.includes(k)) return sched;
  }
  return {
    ...CITY_PRAYER_TABLE['jakarta'],
    cityLabel: city?.trim() || 'Jakarta',
  };
}

function formatMinsHHMM(totalMins: number): string {
  const h = Math.floor(totalMins / 60) % 24;
  const m = totalMins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function getNextScheduleReminder(
  now: Date,
  city?: string,
): { title: string; timeText: string; countdownText: string; kind: 'sholat' | 'meeting' | 'canteen' } {
  const sched = getCityPrayerSchedule(city);
  const nowMins = now.getHours() * 60 + now.getMinutes();
  const events: Array<{ title: string; mins: number; kind: 'sholat' | 'meeting' | 'canteen' }> = [
    { title: 'Sholat Subuh', mins: sched.subuh, kind: 'sholat' },
    { title: 'Rapat Pagi Tim', mins: 600, kind: 'meeting' },
    { title: 'Sholat Dzuhur', mins: sched.dzuhur, kind: 'sholat' },
    { title: 'Istirahat Kantin', mins: sched.dzuhur + 32, kind: 'canteen' },
    { title: 'Sholat Ashar', mins: sched.ashar, kind: 'sholat' },
    { title: 'Rapat Evaluasi Sore', mins: sched.ashar + 30, kind: 'meeting' },
    { title: 'Sholat Maghrib', mins: sched.maghrib, kind: 'sholat' },
    { title: 'Sholat Isya', mins: sched.isya, kind: 'sholat' },
  ];
  events.sort((a, b) => a.mins - b.mins);

  const upcoming = events.find((e) => e.mins > nowMins) ?? { ...events[0], mins: events[0].mins + 1440 };
  const diff = upcoming.mins - nowMins;
  const hrs = Math.floor(diff / 60);
  const rem = diff % 60;
  const countdownText = hrs > 0 ? `${hrs}j ${rem}m lagi` : `${rem} mnt lagi`;
  return {
    title: upcoming.title,
    timeText: `${formatMinsHHMM(upcoming.mins)} ${sched.tzLabel}`,
    countdownText,
    kind: upcoming.kind,
  };
}

export interface RoomCameraPreset {
  id: string;
  label: string;
  pos: [number, number, number];
  target: [number, number, number];
}

export interface DeskAnchor {
  slot: number;
  zone: string;
  seatX: number;
  seatZ: number;
  facing: number;
}

export interface RoomAnchor {
  x: number;
  z: number;
  facing: number;
  pose: 'seated' | 'praying' | 'swimming' | 'lounging' | 'standing';
}

export interface StudioAnchors {
  ownerDesk: DeskAnchor;
  receptionDesk: DeskAnchor;
  workDesks: DeskAnchor[];
  meetingSeats: RoomAnchor[];
  musholaMats: RoomAnchor[];
  canteenSeats: RoomAnchor[];
  poolSpots: RoomAnchor[];
  aiStations: RoomAnchor[];
}

export const ROOM_CAMERA_PRESETS: RoomCameraPreset[] = [
  { id: 'overview', label: 'Keseluruhan', pos: [19.5, 19.5, 20.5], target: [0, 0.5, 0.2] },
  { id: 'owner', label: 'Ruang Owner', pos: [-2.5, 9.5, 2.5], target: [-8.8, 0.8, -6.4] },
  { id: 'bullpen', label: 'Area Kerja', pos: [6.5, 10.5, 6.8], target: [-0.2, 0.7, -3.2] },
  { id: 'meeting', label: 'Ruang Rapat', pos: [-1.0, 9.5, 14.5], target: [-5.5, 0.7, 6.3] },
  { id: 'canteen', label: 'Kantin', pos: [14.5, 9.5, 2.8], target: [8.6, 0.8, -6.3] },
  { id: 'mushola', label: 'Mushola', pos: [14.8, 9.2, 6.8], target: [8.6, 0.7, -0.2] },
  { id: 'pool', label: 'Kolam Renang', pos: [14.5, 9.8, 15.2], target: [7.2, 0.4, 6.4] },
];

export const STUDIO_ANCHORS: StudioAnchors = {
  ownerDesk: { slot: 0, zone: 'owner_hub', seatX: -9.0, seatZ: -6.8, facing: 0.35 },
  receptionDesk: { slot: 1, zone: 'hr_admin_zone', seatX: -9.5, seatZ: -0.4, facing: 0.75 },
  workDesks: [
    // Pod 1 (Back-Left bullpen)
    { slot: 2, zone: 'project_zone', seatX: -3.2, seatZ: -6.9, facing: Math.PI },
    { slot: 3, zone: 'project_zone', seatX: -0.6, seatZ: -6.9, facing: Math.PI },
    { slot: 4, zone: 'tech_desk', seatX: -3.2, seatZ: -4.2, facing: 0 },
    { slot: 5, zone: 'tech_desk', seatX: -0.6, seatZ: -4.2, facing: 0 },
    // Pod 2 (Front bullpen)
    { slot: 6, zone: 'hr_admin_zone', seatX: -3.2, seatZ: -1.1, facing: Math.PI },
    { slot: 7, zone: 'hr_admin_zone', seatX: -0.6, seatZ: -1.1, facing: Math.PI },
    { slot: 8, zone: 'project_zone', seatX: -3.2, seatZ: 1.5, facing: 0 },
    { slot: 9, zone: 'tech_desk', seatX: -0.6, seatZ: 1.5, facing: 0 },
    // Extra side workstations (right aisle of bullpen)
    { slot: 10, zone: 'project_zone', seatX: 2.9, seatZ: -5.8, facing: -Math.PI / 2 },
    { slot: 11, zone: 'tech_desk', seatX: 2.9, seatZ: -2.6, facing: -Math.PI / 2 },
    { slot: 12, zone: 'hr_admin_zone', seatX: 2.9, seatZ: 0.6, facing: -Math.PI / 2 },
  ],
  meetingSeats: [
    { x: -7.7, z: 5.05, facing: 0, pose: 'seated' },
    { x: -6.2, z: 5.05, facing: 0, pose: 'seated' },
    { x: -4.7, z: 5.05, facing: 0, pose: 'seated' },
    { x: -3.2, z: 5.05, facing: 0, pose: 'seated' },
    { x: -7.7, z: 7.75, facing: Math.PI, pose: 'seated' },
    { x: -6.2, z: 7.75, facing: Math.PI, pose: 'seated' },
    { x: -4.7, z: 7.75, facing: Math.PI, pose: 'seated' },
    { x: -3.2, z: 7.75, facing: Math.PI, pose: 'seated' },
    { x: -9.1, z: 6.4, facing: Math.PI / 2, pose: 'seated' },
    { x: -1.8, z: 6.4, facing: -Math.PI / 2, pose: 'seated' },
  ],
  musholaMats: [
    { x: 9.6, z: -1.8, facing: Math.PI / 2, pose: 'praying' },
    { x: 9.6, z: -0.4, facing: Math.PI / 2, pose: 'praying' },
    { x: 9.6, z: 1.0, facing: Math.PI / 2, pose: 'praying' },
    { x: 7.5, z: -1.8, facing: Math.PI / 2, pose: 'praying' },
    { x: 7.5, z: -0.4, facing: Math.PI / 2, pose: 'praying' },
    { x: 7.5, z: 1.0, facing: Math.PI / 2, pose: 'praying' },
    { x: 5.8, z: -1.1, facing: Math.PI / 2, pose: 'praying' },
    { x: 5.8, z: 0.5, facing: Math.PI / 2, pose: 'praying' },
  ],
  canteenSeats: [
    { x: 6.4, z: -5.4, facing: 0, pose: 'seated' },
    { x: 7.6, z: -5.4, facing: 0, pose: 'seated' },
    { x: 6.4, z: -7.2, facing: Math.PI, pose: 'seated' },
    { x: 7.6, z: -7.2, facing: Math.PI, pose: 'seated' },
    { x: 9.8, z: -5.4, facing: 0, pose: 'seated' },
    { x: 11.0, z: -5.4, facing: 0, pose: 'seated' },
    { x: 9.8, z: -7.2, facing: Math.PI, pose: 'seated' },
    { x: 11.0, z: -7.2, facing: Math.PI, pose: 'seated' },
  ],
  poolSpots: [
    { x: 5.4, z: 5.4, facing: Math.PI / 2, pose: 'swimming' },
    { x: 7.8, z: 6.8, facing: -Math.PI / 2, pose: 'swimming' },
    { x: 6.6, z: 6.1, facing: Math.PI / 3, pose: 'swimming' },
    { x: 4.9, z: 7.1, facing: Math.PI / 4, pose: 'swimming' },
    { x: 10.6, z: 4.8, facing: -Math.PI / 2, pose: 'lounging' },
    { x: 10.6, z: 6.5, facing: -Math.PI / 2, pose: 'lounging' },
    { x: 10.6, z: 8.1, facing: -Math.PI / 2, pose: 'lounging' },
    { x: 3.1, z: 8.2, facing: Math.PI / 4, pose: 'standing' },
  ],
  aiStations: [
    { x: -6.8, z: -8.1, facing: 0.4, pose: 'standing' },
    { x: 4.1, z: -7.8, facing: -0.6, pose: 'standing' },
    { x: 4.1, z: -4.2, facing: -0.9, pose: 'standing' },
    { x: 4.1, z: -0.8, facing: -1.1, pose: 'standing' },
    { x: 4.1, z: 2.1, facing: -1.3, pose: 'standing' },
    { x: -4.6, z: 2.3, facing: 0.4, pose: 'standing' },
    { x: 1.5, z: -8.1, facing: 0.1, pose: 'standing' },
    { x: -1.8, z: -8.1, facing: 0.0, pose: 'standing' },
  ],
};

export interface RoutineInfo {
  routine: ActiveRoutine;
  label: string;
  detail: string;
  clockText: string;
  dayPhase: 'morning' | 'day' | 'golden' | 'evening';
}

export function resolveDeviceRoutine(now: Date, overrideMode: RoutineMode, city?: string): RoutineInfo {
  const hh = now.getHours();
  const mm = now.getMinutes();
  const mins = hh * 60 + mm;
  const sched = getCityPrayerSchedule(city);
  const clockText = now.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
  });

  let dayPhase: RoutineInfo['dayPhase'] = 'day';
  if (hh >= 5 && hh < 9) dayPhase = 'morning';
  else if (hh >= 9 && hh < 16) dayPhase = 'day';
  else if (hh >= 16 && hh < 18) dayPhase = 'golden';
  else dayPhase = 'evening';

  if (overrideMode !== 'auto') {
    const manualMap: Record<ActiveRoutine, { label: string; detail: string; phase?: RoutineInfo['dayPhase'] }> = {
      work: {
        label: 'Pratinjau · Jam Kerja Fokus',
        detail: 'Karyawan duduk bekerja di meja komputer & Ruang Owner.',
        phase: 'day',
      },
      meeting: {
        label: 'Pratinjau · Jam Rapat Tim',
        detail: 'Tim berkumpul mengelilingi meja Ruang Rapat untuk koordinasi proyek.',
        phase: 'day',
      },
      sholat: {
        label: 'Pratinjau · Waktu Sholat',
        detail: `Karyawan melaksanakan sholat tenang menghadap kiblat di Mushola (${sched.cityLabel}).`,
        phase: 'golden',
      },
      canteen: {
        label: 'Pratinjau · Istirahat Kantin',
        detail: 'Tim bersantap & berbincang santai di area Kantin dan Pantry.',
        phase: 'day',
      },
      swim: {
        label: 'Pratinjau · Santai & Berenang',
        detail: 'Karyawan berenang di kolam renang dan bersantai di kursi teras.',
        phase: 'golden',
      },
    };
    const info = manualMap[overrideMode];
    return {
      routine: overrideMode,
      label: info.label,
      detail: info.detail,
      clockText,
      dayPhase: info.phase ?? dayPhase,
    };
  }

  // City-aware Indonesian real device clock schedule
  if (mins >= sched.subuh && mins < sched.subuh + 35) {
    return {
      routine: 'sholat',
      label: `Sholat Subuh · ${sched.cityLabel}`,
      detail: 'Karyawan menunaikan Sholat Subuh di Mushola.',
      clockText,
      dayPhase,
    };
  }
  if (mins >= sched.subuh + 35 && mins < 480) {
    return {
      routine: 'swim',
      label: 'Pagi Segar · Santai & Kolam Renang',
      detail: 'Aktivitas pagi santai & berenang sebelum jam kerja dimulai.',
      clockText,
      dayPhase,
    };
  }
  if (mins >= 600 && mins < 660) {
    return {
      routine: 'meeting',
      label: 'Jam Rapat Pagi · Otomatis',
      detail: 'Seluruh tim proyek berkumpul di Ruang Rapat.',
      clockText,
      dayPhase,
    };
  }
  if (mins >= sched.dzuhur && mins < sched.dzuhur + 32) {
    return {
      routine: 'sholat',
      label: `Sholat Dzuhur · ${sched.cityLabel}`,
      detail: 'Karyawan menuju Mushola untuk Sholat Dzuhur.',
      clockText,
      dayPhase,
    };
  }
  if (mins >= sched.dzuhur + 32 && mins < sched.dzuhur + 90) {
    return {
      routine: 'canteen',
      label: 'Istirahat Makan Siang · Otomatis',
      detail: 'Karyawan makan siang dan rehat bersama di Kantin.',
      clockText,
      dayPhase,
    };
  }
  if (mins >= sched.ashar && mins < sched.ashar + 30) {
    return {
      routine: 'sholat',
      label: `Sholat Ashar · ${sched.cityLabel}`,
      detail: 'Karyawan menunaikan Sholat Ashar di Mushola.',
      clockText,
      dayPhase,
    };
  }
  if (mins >= sched.ashar + 30 && mins < sched.ashar + 85) {
    return {
      routine: 'meeting',
      label: 'Rapat Evaluasi Sore · Otomatis',
      detail: 'Tim meninjau progres proyek harian di Ruang Rapat.',
      clockText,
      dayPhase,
    };
  }
  if (mins >= sched.ashar + 85 && mins < sched.maghrib) {
    return {
      routine: 'swim',
      label: 'Jam Santai Sore · Berenang & Lounge',
      detail: 'Karyawan melepas penat berenang di kolam renang dan bersantai.',
      clockText,
      dayPhase,
    };
  }
  if (mins >= sched.maghrib && mins < sched.maghrib + 32) {
    return {
      routine: 'sholat',
      label: `Sholat Maghrib · ${sched.cityLabel}`,
      detail: 'Karyawan melaksanakan Sholat Maghrib di Mushola.',
      clockText,
      dayPhase,
    };
  }
  if (mins >= sched.maghrib + 32 && mins < sched.isya) {
    return {
      routine: 'canteen',
      label: 'Istirahat Petang · Kantin',
      detail: 'Rehat sejenak menikmati minuman hangat di Kantin.',
      clockText,
      dayPhase,
    };
  }
  if (mins >= sched.isya && mins < sched.isya + 35) {
    return {
      routine: 'sholat',
      label: `Sholat Isya · ${sched.cityLabel}`,
      detail: 'Karyawan melaksanakan Sholat Isya di Mushola.',
      clockText,
      dayPhase,
    };
  }

  return {
    routine: 'work',
    label: hh >= 20 || hh < 5 ? 'Suasana Malam · Fokus Kerja' : 'Jam Kerja Aktif · Otomatis',
    detail: 'Karyawan bekerja duduk di meja komputer sesuai bidang dan jabatannya.',
    clockText,
    dayPhase,
  };
}

// ============================================================================
// PROCEDURAL TEXTURE GENERATORS (Zero external assets / 404-free, SRGB)
// ============================================================================
function makeCarpetTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const tile = 64;

  // Alternating woven modular office carpet tiles in soft light gray
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      const alt = (row + col) % 2 === 0;
      const ox = col * tile;
      const oy = row * tile;
      ctx.fillStyle = alt ? '#D2D5DA' : '#C8CCD2';
      ctx.fillRect(ox, oy, tile, tile);

      // Directional ribbed weave inside each carpet tile
      ctx.fillStyle = alt ? 'rgba(130, 136, 146, 0.18)' : 'rgba(116, 122, 132, 0.17)';
      if (alt) {
        for (let y = 2; y < tile; y += 6) {
          ctx.fillRect(ox + 2, oy + y, tile - 4, 2);
        }
      } else {
        for (let x = 2; x < tile; x += 6) {
          ctx.fillRect(ox + x, oy + 2, 2, tile - 4);
        }
      }

      // Subtle light woven cross-flecks
      ctx.fillStyle = 'rgba(242, 244, 248, 0.22)';
      for (let i = 0; i < 24; i++) {
        const fx = ox + ((i * 19 + row * 11) % (tile - 4)) + 2;
        const fy = oy + ((i * 29 + col * 13) % (tile - 4)) + 2;
        ctx.fillRect(fx, fy, 3, 2);
      }

      // Clean carpet tile seam
      ctx.strokeStyle = 'rgba(110, 116, 126, 0.26)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(ox + 0.5, oy + 0.5, tile - 1, tile - 1);
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(9, 8);
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function makeWoodTexture(baseHex: string, grainHex: string, maxAnisotropy: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = grainHex;
  for (let y = 0; y < 256; y += 6) {
    ctx.globalAlpha = 0.08 + ((y * 17) % 10) * 0.012;
    ctx.fillRect(0, y, 256, 2);
  }
  ctx.globalAlpha = 0.14;
  ctx.strokeStyle = '#4A3626';
  for (let y = 0; y < 256; y += 32) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(256, y);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function makeHerringboneWoodTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#CCD0D5';
  ctx.fillRect(0, 0, 256, 256);

  const plankW = 64;
  const plankH = 22;
  // Soft light-gray ash parquet planks
  const tones = ['#D1D5DA', '#C7CCD2', '#D7DBE0', '#C2C7CE'];

  for (let row = 0; row < 14; row++) {
    const offset = (row % 2) * (plankW / 2);
    for (let col = -1; col < 5; col++) {
      const x = col * plankW + offset;
      const y = row * plankH;
      ctx.fillStyle = tones[(row * 3 + col + 8) % tones.length];
      ctx.fillRect(x, y, plankW, plankH);

      // Subtle wood grain lines
      ctx.fillStyle = 'rgba(104, 110, 120, 0.14)';
      ctx.fillRect(x + 2, y + 6, plankW - 4, 1.5);
      ctx.fillRect(x + 6, y + 14, plankW - 10, 1.5);

      ctx.strokeStyle = 'rgba(104, 110, 120, 0.28)';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(x + 0.5, y + 0.5, plankW - 1, plankH - 1);
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3.2, 2.8);
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function makeTerrazzoTileTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const sz = 64;

  for (let r = 0; r < 4; r++) {
    for (let col = 0; col < 4; col++) {
      const ox = col * sz;
      const oy = r * sz;
      const alt = (r + col) % 2 === 0;
      ctx.fillStyle = alt ? '#D6D9DE' : '#CDD1D6';
      ctx.fillRect(ox, oy, sz, sz);

      // Delicate terrazzo stone chips in cool gray & subtle lavender
      const chipColors = ['#A8AEB8', '#E4E7EC', '#B4ABC4', '#9DA4B0'];
      for (let i = 0; i < 14; i++) {
        ctx.fillStyle = chipColors[(i + r + col) % chipColors.length];
        const cx = ox + ((i * 23 + r * 17) % (sz - 10)) + 5;
        const cy = oy + ((i * 31 + col * 13) % (sz - 10)) + 5;
        ctx.fillRect(cx, cy, 4, 3);
      }

      // Subtle diamond corner inlay
      ctx.fillStyle = 'rgba(128, 134, 146, 0.24)';
      ctx.beginPath();
      ctx.moveTo(ox + sz, oy + sz - 6);
      ctx.lineTo(ox + sz - 6, oy + sz);
      ctx.lineTo(ox + sz, oy + sz);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = 'rgba(114, 120, 130, 0.26)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(ox + 0.5, oy + 0.5, sz - 1, sz - 1);
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 3.5);
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function makeStonePaverTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#C4C8CE';
  ctx.fillRect(0, 0, 256, 256);

  const rowH = 64;
  const blockW = 128;
  const tones = ['#D0D3D8', '#C7CBD1', '#D6D9DE', '#C2C6CC'];

  for (let r = 0; r < 4; r++) {
    const offset = (r % 2) * 64;
    for (let col = -1; col < 3; col++) {
      const x = col * blockW + offset;
      const y = r * rowH;
      ctx.fillStyle = tones[(r * 2 + col + 4) % tones.length];
      ctx.fillRect(x + 2, y + 2, blockW - 4, rowH - 4);

      // Subtle mineral grain
      ctx.fillStyle = 'rgba(114, 120, 130, 0.14)';
      for (let k = 0; k < 18; k++) {
        const px = x + 6 + ((k * 37 + r * 19) % (blockW - 14));
        const py = y + 6 + ((k * 23 + col * 11) % (rowH - 14));
        ctx.fillRect(px, py, 5, 2);
      }

      ctx.strokeStyle = 'rgba(108, 114, 124, 0.34)';
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 1, y + 1, blockW - 2, rowH - 2);
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4.5, 3);
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function makeMusholaCarpetTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#386B5E';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle woven geometric Islamic diamond lattice motif
  ctx.strokeStyle = 'rgba(198, 186, 146, 0.32)';
  ctx.lineWidth = 2;
  const step = 64;
  for (let y = 0; y < 256; y += step) {
    for (let x = 0; x < 256; x += step) {
      const cx = x + step / 2;
      const cy = y + step / 2;
      ctx.beginPath();
      ctx.moveTo(cx, y + 4);
      ctx.lineTo(x + step - 4, cy);
      ctx.lineTo(cx, y + step - 4);
      ctx.lineTo(x + 4, cy);
      ctx.closePath();
      ctx.stroke();

      ctx.fillStyle = 'rgba(198, 186, 146, 0.16)';
      ctx.beginPath();
      ctx.arc(cx, cy, 7, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(5, 4);
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function makeBluePoolCausticsTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const sz = 32;

  // Classic swimming pool blue mosaic tiles
  for (let r = 0; r < 8; r++) {
    for (let col = 0; col < 8; col++) {
      const alt = (r + col) % 2 === 0;
      ctx.fillStyle = alt ? '#1E82D2' : '#1875C4';
      ctx.fillRect(col * sz, r * sz, sz, sz);
      ctx.strokeStyle = 'rgba(179, 224, 255, 0.28)';
      ctx.lineWidth = 1;
      ctx.strokeRect(col * sz + 0.5, r * sz + 0.5, sz - 1, sz - 1);
    }
  }

  // Luminous soft sunlight caustics across the pool floor
  ctx.strokeStyle = 'rgba(190, 232, 255, 0.34)';
  ctx.lineWidth = 3;
  for (let i = 0; i < 12; i++) {
    const cx = ((i * 67) % 220) + 18;
    const cy = ((i * 93) % 220) + 18;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 24, 14, (i * 0.7) % Math.PI, 0, Math.PI * 2);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 2.5);
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function makePoolWaterSurfaceTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 256, 256);
  grad.addColorStop(0, '#2B94E8');
  grad.addColorStop(0.5, '#1E84DC');
  grad.addColorStop(1, '#2690E4');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  // Soft shimmering water caustic streaks
  ctx.strokeStyle = 'rgba(205, 238, 255, 0.35)';
  ctx.lineWidth = 2.5;
  for (let y = 16; y < 256; y += 32) {
    ctx.beginPath();
    for (let x = 0; x <= 256; x += 16) {
      const wy = y + Math.sin(x * 0.08 + y * 0.05) * 6;
      if (x === 0) ctx.moveTo(x, wy);
      else ctx.lineTo(x, wy);
    }
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 2);
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function makeVenetianBlindsTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = 'rgba(195,210,218,0.22)';
  ctx.fillRect(0, 0, 128, 256);
  for (let y = 8; y < 248; y += 12) {
    ctx.fillStyle = 'rgba(218,213,205,0.85)';
    ctx.fillRect(4, y, 120, 6);
    ctx.fillStyle = 'rgba(130,124,114,0.32)';
    ctx.fillRect(4, y + 6, 120, 2);
  }
  ctx.fillStyle = 'rgba(98,88,78,0.42)';
  ctx.fillRect(28, 6, 2, 244);
  ctx.fillRect(98, 6, 2, 244);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function makeSajadahTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#2B6B5C';
  ctx.fillRect(0, 0, 128, 256);
  // Soft muted gold border
  ctx.strokeStyle = '#CBB47D';
  ctx.lineWidth = 5;
  ctx.strokeRect(8, 12, 112, 232);
  ctx.lineWidth = 2;
  ctx.strokeRect(16, 20, 96, 216);
  // Mihrab arch motif toward top
  ctx.beginPath();
  ctx.moveTo(26, 210);
  ctx.lineTo(26, 86);
  ctx.quadraticCurveTo(64, 28, 102, 86);
  ctx.lineTo(102, 210);
  ctx.strokeStyle = '#D9C594';
  ctx.lineWidth = 3.5;
  ctx.stroke();
  // Inner diamond
  ctx.fillStyle = 'rgba(217,197,148,0.24)';
  ctx.beginPath();
  ctx.moveTo(64, 102);
  ctx.lineTo(84, 134);
  ctx.lineTo(64, 166);
  ctx.lineTo(44, 134);
  ctx.closePath();
  ctx.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function drawWhiteboardCanvas(canvas: HTMLCanvasElement, stats?: WhiteboardStats) {
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#F7F9FC';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Header strip
  ctx.fillStyle = '#0F172A';
  ctx.fillRect(0, 0, canvas.width, 48);
  ctx.fillStyle = '#14B8A6';
  ctx.fillRect(0, 44, canvas.width, 4);

  ctx.fillStyle = '#F8FAFC';
  ctx.font = 'bold 20px sans-serif';
  const title = stats?.officeName ? `Papan Proyek Langsung · ${stats.officeName}` : 'Papan Proyek Langsung · Office Pusat';
  ctx.fillText(title.slice(0, 44), 20, 30);

  // Outer frame
  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, canvas.width - 6, canvas.height - 6);

  const running = stats?.runningCount ?? 2;
  const blocked = stats?.blockedCount ?? 1;
  const openIssues = stats?.openIssuesCount ?? 3;
  const openTasks = stats?.openTasksCount ?? 4;

  // 4 live metric tiles
  const cards = [
    { label: 'Berjalan', val: String(running), bg: '#CCFBF1', fg: '#0F766E' },
    { label: 'Terhambat', val: String(blocked), bg: '#FFE4E6', fg: '#BE123C' },
    { label: 'Isu Aktif', val: String(openIssues), bg: '#FEF3C7', fg: '#B45309' },
    { label: 'Tugas', val: String(openTasks), bg: '#E0F2FE', fg: '#0369A1' },
  ];

  cards.forEach((card, idx) => {
    const x = 18 + idx * 120;
    ctx.fillStyle = card.bg;
    ctx.fillRect(x, 60, 110, 62);
    ctx.fillStyle = card.fg;
    ctx.font = 'bold 28px monospace';
    ctx.fillText(card.val, x + 12, 92);
    ctx.font = 'bold 12px sans-serif';
    ctx.fillText(card.label, x + 12, 112);
  });

  // Top active projects list
  ctx.fillStyle = '#334155';
  ctx.font = 'bold 13px sans-serif';
  ctx.fillText('FOKUS PROYEK TERKINI:', 20, 144);

  const projectsToShow =
    stats && stats.topProjects.length > 0
      ? stats.topProjects.slice(0, 3)
      : [
          { code: 'PRJ-001', name: 'Koordinasi Operasional Pusat', status: 'Berjalan' },
          { code: 'PRJ-002', name: 'Integrasi Pengetahuan Tim', status: 'Ditinjau' },
        ];

  projectsToShow.forEach((p, i) => {
    const y = 168 + i * 26;
    const statusColor =
      p.status === 'Terhambat' ? '#E11D48' : p.status === 'Selesai' ? '#059669' : '#0D9488';
    ctx.fillStyle = statusColor;
    ctx.beginPath();
    ctx.arc(26, y - 4, 5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 13px monospace';
    ctx.fillText(p.code, 40, y);

    ctx.fillStyle = '#334155';
    ctx.font = '13px sans-serif';
    ctx.fillText(p.name.slice(0, 34), 112, y);

    ctx.fillStyle = statusColor;
    ctx.font = 'bold 12px sans-serif';
    ctx.fillText(p.status, 420, y);
  });
}

function makeWhiteboardTexture(
  maxAnisotropy: number,
  initialStats?: WhiteboardStats,
): { texture: THREE.CanvasTexture; canvas: HTMLCanvasElement } {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  drawWhiteboardCanvas(canvas, initialStats);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = maxAnisotropy;
  return { texture, canvas };
}

export function createSpeechBubbleSprite(
  text: string,
  isAgent: boolean,
  maxAnisotropy: number,
): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 170;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const clean = text.replace(/\s+/g, ' ').trim();
  const clipped = clean.length > 62 ? `${clean.slice(0, 60)}…` : clean;
  // Split into max 2 readable lines
  const words = clipped.split(' ');
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    if ((current + ' ' + w).trim().length <= 32) {
      current = (current + ' ' + w).trim();
    } else {
      if (current) lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  const finalLines = lines.slice(0, 2);

  const boxW = 560;
  const boxH = finalLines.length > 1 ? 104 : 74;
  const bx = (canvas.width - boxW) / 2;
  const by = 18;

  // Rounded callout card
  ctx.fillStyle = isAgent ? 'rgba(13, 46, 54, 0.94)' : 'rgba(248, 250, 252, 0.95)';
  ctx.strokeStyle = isAgent ? '#2DD4BF' : '#334155';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(bx, by, boxW, boxH, 18);
  ctx.fill();
  ctx.stroke();

  // Pointer triangle
  ctx.beginPath();
  ctx.moveTo(304, by + boxH);
  ctx.lineTo(320, by + boxH + 18);
  ctx.lineTo(336, by + boxH);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 25px "DM Sans", system-ui, sans-serif';
  ctx.fillStyle = isAgent ? '#E2FDF8' : '#0F172A';
  if (finalLines.length === 1) {
    ctx.fillText(finalLines[0], 320, by + boxH / 2);
  } else {
    ctx.fillText(finalLines[0], 320, by + 35);
    ctx.fillText(finalLines[1], 320, by + 70);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = maxAnisotropy;
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: true,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(3.6, 0.96, 1);
  sprite.position.set(0, 3.25, 0);
  sprite.renderOrder = 25;
  return sprite;
}

// ============================================================================
// FLOATING BORDERLESS OVERHEAD NAME + JOB ROLE SPRITE (Zero Box / Crisp Halo)
// ============================================================================
export function createOverheadLabelSprite(
  name: string,
  roleName: string,
  _accentHex: string,
  isAgent: boolean,
  maxAnisotropy: number,
): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 168;
  const ctx = canvas.getContext('2d')!;

  const displayName = name.length > 24 ? `${name.slice(0, 22)}…` : name;
  const roleLabel = isAgent ? `Agen AI · ${roleName}` : roleName;
  const displayRole = roleLabel.length > 30 ? `${roleLabel.slice(0, 28)}…` : roleLabel;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  // Line 1: Crisp floating Employee / Agent Name (no box, clean soft light halo)
  ctx.font = '800 42px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.strokeStyle = 'rgba(246, 243, 238, 0.96)';
  ctx.lineWidth = 10;
  ctx.strokeText(displayName, 320, 56);
  ctx.fillStyle = '#14202E';
  ctx.fillText(displayName, 320, 56);

  // Line 2: Clear Job Role directly underneath
  ctx.font = '700 28px "DM Sans", system-ui, sans-serif';
  ctx.strokeStyle = 'rgba(246, 243, 238, 0.96)';
  ctx.lineWidth = 8;
  ctx.strokeText(displayRole, 320, 108);
  ctx.fillStyle = isAgent ? '#0F625B' : '#334155';
  ctx.fillText(displayRole, 320, 108);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = maxAnisotropy;

  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: true,
    depthWrite: false,
  });

  const sprite = new THREE.Sprite(material);
  sprite.scale.set(3.45, 0.9, 1);
  sprite.position.set(0, 2.42, 0);
  sprite.renderOrder = 20;
  return sprite;
}

// ============================================================================
// COMPOSITE PROCEDURAL CHARACTER MODELS (Multi-pose: Walk, Sit, Pray, Swim)
// ============================================================================
export function buildRealisticHumanCharacter(
  accentHex: string,
  isOwner: boolean,
  seedIdx: number,
): THREE.Group {
  const group = new THREE.Group();
  // Soften shirt saturation so outfits harmonize naturally with low-contrast architecture
  const shirtColor = new THREE.Color(accentHex).lerp(new THREE.Color(0x9b958b), 0.28);

  const skinTones = [0xe4c2a6, 0xd8b092, 0xebccb3, 0xc89a7a, 0xdfba9b];
  const hairColors = [0x332c28, 0x42352c, 0x524033, 0x343d48];
  const pantsColors = [0x3d4652, 0x48433d, 0x3b4e63, 0x4c5663];

  const shirtMat = new THREE.MeshStandardMaterial({
    color: shirtColor,
    roughness: 0.68,
    metalness: 0.04,
  });
  const collarMat = new THREE.MeshStandardMaterial({
    color: 0xe6e2da,
    roughness: 0.6,
  });
  const pantsMat = new THREE.MeshStandardMaterial({
    color: pantsColors[seedIdx % pantsColors.length],
    roughness: 0.78,
  });
  const shoeMat = new THREE.MeshStandardMaterial({
    color: 0x383634,
    roughness: 0.55,
    metalness: 0.1,
  });
  const skinMat = new THREE.MeshStandardMaterial({
    color: skinTones[seedIdx % skinTones.length],
    roughness: 0.72,
  });
  const hairMat = new THREE.MeshStandardMaterial({
    color: hairColors[seedIdx % hairColors.length],
    roughness: 0.82,
  });

  // Body pivot for posture changes (seated / praying / swimming)
  const bodyRoot = new THREE.Group();
  group.add(bodyRoot);

  // Legs with hip pivots
  const leftHip = new THREE.Group();
  leftHip.position.set(-0.12, 0.68, 0);
  const leftLegMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.42, 4, 8), pantsMat);
  leftLegMesh.position.set(0, -0.28, 0);
  leftLegMesh.castShadow = true;
  const leftShoe = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.09, 0.24), shoeMat);
  leftShoe.position.set(0, -0.56, 0.04);
  leftHip.add(leftLegMesh, leftShoe);

  const rightHip = new THREE.Group();
  rightHip.position.set(0.12, 0.68, 0);
  const rightLegMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.42, 4, 8), pantsMat);
  rightLegMesh.position.set(0, -0.28, 0);
  rightLegMesh.castShadow = true;
  const rightShoe = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.09, 0.24), shoeMat);
  rightShoe.position.set(0, -0.56, 0.04);
  rightHip.add(rightLegMesh, rightShoe);

  bodyRoot.add(leftHip, rightHip);

  // Upper torso pivot (for bowing in prayer / leaning forward typing)
  const upperBody = new THREE.Group();
  upperBody.position.set(0, 0.68, 0);
  bodyRoot.add(upperBody);

  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.23, 0.56, 12), shirtMat);
  torso.position.set(0, 0.28, 0);
  torso.castShadow = true;
  upperBody.add(torso);

  // Crisp shirt collar & tie/lanyard detail
  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.032, 6, 14), collarMat);
  collar.rotation.x = Math.PI / 2;
  collar.position.set(0, 0.55, 0);
  upperBody.add(collar);

  if (isOwner) {
    // Owner wears a subtle golden lapel pin / tie accent
    const tie = new THREE.Mesh(
      new THREE.BoxGeometry(0.06, 0.34, 0.03),
      new THREE.MeshStandardMaterial({ color: 0xc29340, roughness: 0.35, metalness: 0.45 }),
    );
    tie.position.set(0, 0.34, 0.21);
    upperBody.add(tie);
  }

  // Arms with shoulder pivots
  const leftShoulder = new THREE.Group();
  leftShoulder.position.set(-0.26, 0.5, 0);
  const leftArmMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.068, 0.34, 4, 8), shirtMat);
  leftArmMesh.position.set(0, -0.2, 0);
  leftArmMesh.castShadow = true;
  const leftHand = new THREE.Mesh(new THREE.SphereGeometry(0.062, 8, 8), skinMat);
  leftHand.position.set(0, -0.4, 0);
  leftShoulder.add(leftArmMesh, leftHand);

  const rightShoulder = new THREE.Group();
  rightShoulder.position.set(0.26, 0.5, 0);
  const rightArmMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.068, 0.34, 4, 8), shirtMat);
  rightArmMesh.position.set(0, -0.2, 0);
  rightArmMesh.castShadow = true;
  const rightHand = new THREE.Mesh(new THREE.SphereGeometry(0.062, 8, 8), skinMat);
  rightHand.position.set(0, -0.4, 0);
  rightShoulder.add(rightArmMesh, rightHand);

  upperBody.add(leftShoulder, rightShoulder);

  // Head + Hair + Eyes
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.74, 0);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 14, 14), skinMat);
  head.castShadow = true;
  const hairCap = new THREE.Mesh(
    new THREE.SphereGeometry(0.212, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.56),
    hairMat,
  );
  hairCap.position.set(0, 0.02, -0.01);
  headGroup.add(head, hairCap);
  upperBody.add(headGroup);

  // Selection ring on ground
  const selectRing = new THREE.Mesh(
    new THREE.RingGeometry(0.36, 0.48, 24),
    new THREE.MeshBasicMaterial({
      color: 0x0d9488,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
    }),
  );
  selectRing.rotation.x = -Math.PI / 2;
  selectRing.position.y = 0.03;
  selectRing.visible = false;
  group.add(selectRing);

  group.userData = {
    bodyRoot,
    upperBody,
    leftHip,
    rightHip,
    leftShoulder,
    rightShoulder,
    headGroup,
    selectRing,
    isAgent: false,
  };

  return group;
}

export function buildAgentCompanionCharacter(accentHex: string): THREE.Group {
  const group = new THREE.Group();
  const bodyRoot = new THREE.Group();
  group.add(bodyRoot);

  const softAccent = new THREE.Color(accentHex).lerp(new THREE.Color(0x7caea8), 0.3);
  const shellMat = new THREE.MeshPhysicalMaterial({
    color: 0x425568,
    metalness: 0.62,
    roughness: 0.34,
    clearcoat: 0.45,
  });
  const glowMat = new THREE.MeshStandardMaterial({
    color: softAccent,
    emissive: softAccent,
    emissiveIntensity: 0.42,
    roughness: 0.32,
  });

  // Hover base ring
  const hoverRing = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.035, 8, 24), glowMat);
  hoverRing.rotation.x = Math.PI / 2;
  hoverRing.position.y = 0.34;
  bodyRoot.add(hoverRing);

  // Sleek conical AI body
  const chassis = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.14, 0.62, 14), shellMat);
  chassis.position.y = 0.82;
  chassis.castShadow = true;
  bodyRoot.add(chassis);

  // Head dome + glowing visor
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 16, 14), shellMat);
  head.position.y = 1.32;
  head.castShadow = true;
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.09, 0.16), glowMat);
  visor.position.set(0, 1.32, 0.14);
  bodyRoot.add(head, visor);

  // Orbiting telemetry halo
  const halo = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.018, 6, 24), glowMat);
  halo.rotation.x = Math.PI / 2.6;
  halo.position.y = 1.56;
  bodyRoot.add(halo);

  const selectRing = new THREE.Mesh(
    new THREE.RingGeometry(0.36, 0.48, 24),
    new THREE.MeshBasicMaterial({
      color: 0x14b8a6,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
    }),
  );
  selectRing.rotation.x = -Math.PI / 2;
  selectRing.position.y = 0.03;
  selectRing.visible = false;
  group.add(selectRing);

  group.userData = {
    bodyRoot,
    hoverRing,
    halo,
    selectRing,
    isAgent: true,
  };

  return group;
}

// ============================================================================
// ARCHITECTURAL DIORAMA BUILDER (7 Detailed Rooms Inspired by Reference Image)
// ============================================================================
export interface BuiltStudio {
  group: THREE.Group;
  waterMesh: THREE.Mesh;
  interiorLamps: THREE.PointLight[];
  updateWhiteboard: (stats: WhiteboardStats) => void;
  applyTheme: (wallHex: string, floorHex: string) => void;
  disposables: {
    geometries: THREE.BufferGeometry[];
    materials: THREE.Material[];
    textures: THREE.Texture[];
  };
}

export function buildArchitecturalOfficeDiorama(
  maxAnisotropy: number,
  isSoftwareGl: boolean,
  initialWhiteboardStats?: WhiteboardStats,
): BuiltStudio {
  const root = new THREE.Group();
  const interiorLamps: THREE.PointLight[] = [];
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };
  const trackTex = <T extends THREE.Texture>(t: T): T => {
    textures.push(t);
    return t;
  };

  // Procedural PBR Textures (Rich floor motifs & soft natural wood/stone)
  const carpetTex = trackTex(makeCarpetTexture(maxAnisotropy));
  const oakTex = trackTex(makeWoodTexture('#B69674', '#947556', maxAnisotropy));
  const herringboneWoodTex = trackTex(makeHerringboneWoodTexture(maxAnisotropy));
  const darkWoodTex = trackTex(makeWoodTexture('#7E624B', '#604836', maxAnisotropy));
  const canteenTileTex = trackTex(makeTerrazzoTileTexture(maxAnisotropy));
  const musholaCarpetTex = trackTex(makeMusholaCarpetTexture(maxAnisotropy));
  const poolTileTex = trackTex(makeBluePoolCausticsTexture(maxAnisotropy));
  const poolWaterTex = trackTex(makePoolWaterSurfaceTexture(maxAnisotropy));
  const deckStoneTex = trackTex(makeStonePaverTexture(maxAnisotropy));
  const blindsTex = trackTex(makeVenetianBlindsTexture(maxAnisotropy));
  const sajadahTex = trackTex(makeSajadahTexture(maxAnisotropy));
  const wbPack = makeWhiteboardTexture(maxAnisotropy, initialWhiteboardStats);
  const whiteboardTex = trackTex(wbPack.texture);

  // Shared Architectural Materials (Soft light purple walls + light gray floors)
  const wallOuterMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xc8bdd8, roughness: 0.84, metalness: 0.02 }),
  );
  const wallTopCapMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xd6cee3, roughness: 0.72, metalness: 0.02 }),
  );
  const wallLilacMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xb4a2cd, roughness: 0.82, metalness: 0.02 }),
  );
  const wallMintMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xc1b6d2, roughness: 0.84, metalness: 0.02 }),
  );
  const plinthMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x7d7987, roughness: 0.78, metalness: 0.04 }),
  );
  const carpetMat = trackMat(
    new THREE.MeshStandardMaterial({ map: carpetTex, roughness: 0.94, metalness: 0.0 }),
  );
  const oakMat = trackMat(
    new THREE.MeshStandardMaterial({ map: oakTex, roughness: 0.62, metalness: 0.03 }),
  );
  const herringboneWoodMat = trackMat(
    new THREE.MeshStandardMaterial({ map: herringboneWoodTex, roughness: 0.58, metalness: 0.04 }),
  );
  const darkWoodMat = trackMat(
    new THREE.MeshStandardMaterial({ map: darkWoodTex, roughness: 0.56, metalness: 0.06 }),
  );
  const cubicleFabricMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x9c9891, roughness: 0.92, metalness: 0.0 }),
  );
  const cubicleTrimMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x75706a, roughness: 0.68, metalness: 0.1 }),
  );
  const darkMetalMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x48505a, roughness: 0.5, metalness: 0.45 }),
  );
  const chromeMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xc2c9d0, roughness: 0.28, metalness: 0.75 }),
  );
  const chairFabricMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x565f6b, roughness: 0.88, metalness: 0.02 }),
  );
  const screenGlowMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x9ec0d1,
      emissive: 0x5c8fa6,
      emissiveIntensity: 0.26,
      roughness: 0.28,
    }),
  );
  const blindsGlassMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: blindsTex,
      transparent: true,
      opacity: 0.9,
      roughness: 0.3,
      metalness: 0.08,
    }),
  );
  const whitePlasticMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xcac5bc, roughness: 0.54, metalness: 0.04 }),
  );
  const goldMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xc29f59, roughness: 0.34, metalness: 0.72 }),
  );
  const leafMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x51785a, roughness: 0.78, metalness: 0.02 }),
  );

  // Helper: add architectural wall segment with bright beveled top cap
  const addWall = (
    x: number,
    z: number,
    w: number,
    d: number,
    h = 2.65,
    mat: THREE.Material = wallOuterMat,
  ) => {
    const wall = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(w, h, d)), mat);
    wall.position.set(x, h / 2, z);
    wall.castShadow = true;
    wall.receiveShadow = true;
    root.add(wall);

    const cap = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(w + 0.03, 0.07, d + 0.03)), wallTopCapMat);
    cap.position.set(x, h + 0.035, z);
    root.add(cap);
  };

  // Helper: add glass-blind partition panel with wooden doorframe
  const addBlindsPartition = (
    x: number,
    z: number,
    length: number,
    rotatedZ: boolean,
    h = 2.55,
  ) => {
    const grp = new THREE.Group();
    grp.position.set(x, 0, z);
    if (rotatedZ) grp.rotation.y = Math.PI / 2;

    // Lower baseboard + top rail
    const bottom = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(length, 0.22, 0.16)), wallOuterMat);
    bottom.position.y = 0.11;
    const top = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(length, 0.18, 0.18)), darkWoodMat);
    top.position.y = h - 0.09;
    const glass = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(length - 0.16, h - 0.4, 0.06)), blindsGlassMat);
    glass.position.y = h / 2;
    grp.add(bottom, top, glass);

    // Vertical mullions
    const posts = Math.max(2, Math.round(length / 1.8));
    for (let i = 0; i <= posts; i++) {
      const px = -length / 2 + (i / posts) * length;
      const mullion = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.08, h, 0.14)), darkWoodMat);
      mullion.position.set(px, h / 2, 0);
      grp.add(mullion);
    }
    root.add(grp);
  };

  // Helper: build detailed office swivel chair
  const addSwivelChair = (x: number, z: number, facing: number, seatMat: THREE.Material = chairFabricMat) => {
    const chair = new THREE.Group();
    chair.position.set(x, 0, z);
    chair.rotation.y = facing;

    const base = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.24, 0.28, 0.06, 8)), darkMetalMat);
    base.position.y = 0.05;
    const stem = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.04, 0.04, 0.38, 8)), chromeMat);
    stem.position.y = 0.24;
    const seat = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.52, 0.08, 0.48)), seatMat);
    seat.position.y = 0.45;
    seat.castShadow = true;
    const back = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.48, 0.5, 0.08)), seatMat);
    back.position.set(0, 0.72, -0.22);
    back.castShadow = true;
    chair.add(base, stem, seat, back);
    root.add(chair);
  };

  // Helper: build workstation desk + monitor + keyboard + chair
  const addWorkstation = (desk: DeskAnchor) => {
    const grp = new THREE.Group();
    // Place desk right in front of the seat along facing vector
    const fwdX = Math.sin(desk.facing);
    const fwdZ = Math.cos(desk.facing);
    grp.position.set(desk.seatX + fwdX * 0.78, 0, desk.seatZ + fwdZ * 0.78);
    grp.rotation.y = desk.facing;

    // Desk top + side pedestals
    const top = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.75, 0.07, 0.85)), oakMat);
    top.position.y = 0.74;
    top.castShadow = true;
    top.receiveShadow = true;
    const leftPed = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.42, 0.72, 0.78)), oakMat);
    leftPed.position.set(-0.62, 0.36, 0);
    leftPed.castShadow = true;
    const rightLeg = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.06, 0.72, 0.76)), darkMetalMat);
    rightLeg.position.set(0.8, 0.36, 0);

    // Monitor stand + bezel + glowing screen (facing the seated worker = -Z in local coords)
    const monStand = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.18, 0.16, 0.14)), darkMetalMat);
    monStand.position.set(0, 0.84, 0.16);
    const monBody = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.62, 0.4, 0.06)), darkMetalMat);
    monBody.position.set(0, 1.06, 0.16);
    monBody.castShadow = true;
    const monScreen = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(0.54, 0.32)), screenGlowMat);
    monScreen.position.set(0, 1.06, 0.125);
    monScreen.rotation.y = Math.PI;

    // Keyboard & mouse & coffee mug
    const kb = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.44, 0.025, 0.15)), whitePlasticMat);
    kb.position.set(0, 0.785, -0.14);
    const mouse = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.06, 0.025, 0.09)), darkMetalMat);
    mouse.position.set(0.32, 0.785, -0.14);
    const mug = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.045, 0.04, 0.1, 10)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0xb8814a, roughness: 0.45 })),
    );
    mug.position.set(-0.56, 0.82, -0.16);

    // Small file folder stack
    const binder = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.22, 0.12, 0.28)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0x5d7ea1, roughness: 0.74 })),
    );
    binder.position.set(0.58, 0.83, 0.1);

    grp.add(top, leftPed, rightLeg, monStand, monBody, monScreen, kb, mouse, mug, binder);
    root.add(grp);

    // Matching swivel chair at the seat position
    addSwivelChair(desk.seatX, desk.seatZ, desk.facing);
  };

  // Helper: Potted Palm / Office Plant (Composite 5-part foliage)
  const addPottedPlant = (x: number, z: number, scale = 1.0) => {
    const grp = new THREE.Group();
    grp.position.set(x, 0, z);
    grp.scale.setScalar(scale);

    const pot = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.28, 0.21, 0.44, 12)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0xb07c62, roughness: 0.8 })),
    );
    pot.position.y = 0.22;
    pot.castShadow = true;
    grp.add(pot);

    const stem = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.04, 0.06, 0.52, 8)), darkWoodMat);
    stem.position.y = 0.56;
    grp.add(stem);

    for (let i = 0; i < 6; i++) {
      const ang = (i / 6) * Math.PI * 2;
      const frond = new THREE.Mesh(trackGeo(new THREE.ConeGeometry(0.18, 0.65, 5)), leafMat);
      frond.position.set(Math.cos(ang) * 0.22, 0.92, Math.sin(ang) * 0.22);
      frond.rotation.z = -Math.cos(ang) * 0.68;
      frond.rotation.x = Math.sin(ang) * 0.68;
      frond.castShadow = true;
      grp.add(frond);
    }
    root.add(grp);
  };

  // ============================================================================
  // 1. ARCHITECTURAL DIORAMA BASE PLINTH & PATTERNED ROOM FLOORS
  // ============================================================================
  // Plinth top sits at y = -0.07 so the pool floor & full blue water stay cleanly above it
  const plinth = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(26.0, 0.72, 20.0)), plinthMat);
  plinth.position.set(0, -0.43, 0);
  plinth.receiveShadow = true;
  root.add(plinth);

  // Main Office Modular Woven Carpet Floor (covers Reception, Bullpen, Meeting)
  const mainCarpet = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(17.6, 0.08, 19.2)), carpetMat);
  mainCarpet.position.set(-3.8, -0.03, 0);
  mainCarpet.receiveShadow = true;
  root.add(mainCarpet);

  // Owner Suite Parquet Hardwood Floor
  const ownerFloor = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(7.2, 0.04, 6.1)), herringboneWoodMat);
  ownerFloor.position.set(-8.9, 0.015, -6.45);
  ownerFloor.receiveShadow = true;
  root.add(ownerFloor);

  // Canteen Terrazzo Tile Floor (Top-Right)
  const canteenFloorMat = trackMat(
    new THREE.MeshStandardMaterial({ map: canteenTileTex, roughness: 0.56, metalness: 0.03 }),
  );
  const canteenFloor = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(7.7, 0.08, 6.4)), canteenFloorMat);
  canteenFloor.position.set(8.65, -0.02, -6.4);
  canteenFloor.receiveShadow = true;
  root.add(canteenFloor);

  // Mushola Warm Wood Floor (Mid-Right)
  const musholaFloor = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(7.7, 0.08, 6.2)), herringboneWoodMat);
  musholaFloor.position.set(8.65, -0.02, -0.1);
  musholaFloor.receiveShadow = true;
  root.add(musholaFloor);

  // Poolside Stone Paver Deck (Front-Right, framing full blue swimming pool x: 3.45..9.45, z: 4.5..8.1)
  const deckMat = trackMat(
    new THREE.MeshStandardMaterial({ map: deckStoneTex, roughness: 0.72, metalness: 0.03 }),
  );
  // Deck top surface is at y = +0.08
  const deckBack = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(11.1, 0.14, 1.5)), deckMat);
  deckBack.position.set(7.05, 0.01, 3.75);
  deckBack.receiveShadow = true;
  const deckFront = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(11.1, 0.14, 1.5)), deckMat);
  deckFront.position.set(7.05, 0.01, 8.85);
  deckFront.receiveShadow = true;
  const deckLeft = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.0, 0.14, 3.6)), deckMat);
  deckLeft.position.set(2.5, 0.01, 6.3);
  deckLeft.receiveShadow = true;
  const deckRight = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(3.2, 0.14, 3.6)), deckMat);
  deckRight.position.set(11.0, 0.01, 6.3);
  deckRight.receiveShadow = true;
  root.add(deckBack, deckFront, deckLeft, deckRight);

  // ============================================================================
  // 2. EXTERIOR CUTAWAY WALLS (Back & Left Tall, Front Low Cutaway Lip)
  // ============================================================================
  // Back wall (-Z)
  addWall(0, -9.6, 25.6, 0.28, 2.75);
  // Left wall (-X)
  addWall(-12.6, 0, 0.28, 19.4, 2.75);
  // Right wall (+X) for Canteen & Mushola, open/low railing at Pool Terrace!
  addWall(12.6, -3.3, 0.28, 12.8, 2.75, wallMintMat);
  // Low resort balustrade around Pool Terrace right/front edges
  addWall(12.6, 6.3, 0.2, 6.5, 0.72, wallOuterMat);

  // ============================================================================
  // 3. INTERIOR PARTITIONS & GLASS-BLIND WALLS (Matching Reference Image)
  // ============================================================================
  // Owner Suite separator walls
  addWall(-8.9, -3.4, 7.2, 0.2, 2.55); // Front wall of Owner suite
  addBlindsPartition(-5.25, -6.5, 4.2, true); // Glass-blind east wall of Owner suite (leaves doorway at z=-4.0)

  // Reception purple/lilac feature wall (iconic detail from attached image!)
  addWall(-12.38, -0.2, 0.14, 5.8, 2.6, wallLilacMat);
  addWall(-8.9, 3.15, 7.2, 0.2, 2.55); // Wall between Reception and Meeting Room

  // Meeting Room front-left enclosure with glass-blind corridor wall
  addBlindsPartition(-4.2, 3.15, 7.2, false); // North glass-blind wall of Meeting Room (with open entrance gap)
  addWall(1.45, 6.4, 0.22, 6.5, 2.55); // Divider between Meeting Room & Pool Terrace

  // Canteen & Mushola dividers (right wing)
  addBlindsPartition(4.8, -6.5, 4.0, true); // Corridor wall of Canteen (doorway gap near z=-4.0)
  addWall(8.65, -3.2, 7.6, 0.2, 2.55); // Wall between Canteen and Mushola
  addWall(4.8, 0.1, 0.2, 4.0, 2.55, wallMintMat); // Mushola west wall (doorway gap at z=-2.3)
  addBlindsPartition(8.65, 3.0, 7.4, false); // Glass wall separating Mushola & Pool Terrace

  // ============================================================================
  // 4. ROOM 1: RUANG OWNER (Curved Executive Desk, Trophies, Bookshelf, Lamp)
  // ============================================================================
  const ownerDeskGrp = new THREE.Group();
  ownerDeskGrp.position.set(-8.6, 0, -5.85);
  ownerDeskGrp.rotation.y = 0.28;
  // Curved mahogany desk body
  const execTop = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(1.5, 1.5, 0.08, 20, 1, false, -Math.PI * 0.42, Math.PI * 0.84)),
    darkWoodMat,
  );
  execTop.position.y = 0.78;
  execTop.castShadow = true;
  const execFront = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(1.44, 1.44, 0.76, 20, 1, true, -Math.PI * 0.42, Math.PI * 0.84)),
    darkWoodMat,
  );
  execFront.position.y = 0.38;
  const execMonitor = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.7, 0.42, 0.06)), darkMetalMat);
  execMonitor.position.set(0, 1.06, 0.85);
  const execScreen = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(0.62, 0.34)), screenGlowMat);
  execScreen.position.set(0, 1.06, 0.815);
  execScreen.rotation.y = Math.PI;
  ownerDeskGrp.add(execTop, execFront, execMonitor, execScreen);
  root.add(ownerDeskGrp);

  // Executive high-back leather chair
  addSwivelChair(
    STUDIO_ANCHORS.ownerDesk.seatX,
    STUDIO_ANCHORS.ownerDesk.seatZ,
    STUDIO_ANCHORS.ownerDesk.facing,
    trackMat(new THREE.MeshStandardMaterial({ color: 0x26211e, roughness: 0.42, metalness: 0.12 })),
  );

  // Bookshelf + Gold Trophies + Floor Lamp in Owner Room
  const shelf = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.6, 1.05, 0.52)), darkWoodMat);
  shelf.position.set(-10.4, 0.525, -9.05);
  shelf.castShadow = true;
  root.add(shelf);
  // Trophies
  [-9.8, -9.3].forEach((tx) => {
    const cup = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.11, 0.05, 0.32, 10)), goldMat);
    cup.position.set(tx, 1.22, -9.05);
    root.add(cup);
  });
  // Framed paintings on Owner back wall
  [-11.1, -8.3].forEach((fx) => {
    const frame = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.1, 0.82, 0.06)), darkWoodMat);
    frame.position.set(fx, 1.85, -9.42);
    const art = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(0.92, 0.64)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0x627c8c, roughness: 0.7 })),
    );
    art.position.set(fx, 1.85, -9.38);
    root.add(frame, art);
  });
  // Floor lamp in Owner corner
  const lampPole = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.03, 0.04, 1.75, 8)), darkMetalMat);
  lampPole.position.set(-6.4, 0.88, -8.8);
  const lampShade = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(0.16, 0.28, 0.36, 12)),
    trackMat(new THREE.MeshStandardMaterial({ color: 0xfef3c7, emissive: 0xf59e0b, emissiveIntensity: 0.35 })),
  );
  lampShade.position.set(-6.4, 1.82, -8.8);
  root.add(lampPole, lampShade);
  const ownerLamp = new THREE.PointLight(0xffd699, 0.4, 9, 2);
  ownerLamp.position.set(-8.5, 2.4, -6.5);
  root.add(ownerLamp);
  interiorLamps.push(ownerLamp);

  // ============================================================================
  // 5. ROOM 2: RESEPSIONIS & LOUNGE DEPAN (Curved Counter, Lilac Wall, Sideboard)
  // ============================================================================
  const recDesk = new THREE.Group();
  recDesk.position.set(-8.8, 0, 0.1);
  recDesk.rotation.y = 0.62;
  const recArc = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(1.55, 1.55, 1.05, 18, 1, true, -Math.PI * 0.42, Math.PI * 0.84)),
    oakMat,
  );
  recArc.position.y = 0.525;
  recArc.castShadow = true;
  const recTop = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(1.6, 1.6, 0.08, 18, 1, false, -Math.PI * 0.42, Math.PI * 0.84)),
    darkWoodMat,
  );
  recTop.position.y = 1.06;
  const recMon = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.54, 0.36, 0.06)), darkMetalMat);
  recMon.position.set(0, 1.24, 0.82);
  recDesk.add(recArc, recTop, recMon);
  root.add(recDesk);
  addSwivelChair(STUDIO_ANCHORS.receptionDesk.seatX, STUDIO_ANCHORS.receptionDesk.seatZ, STUDIO_ANCHORS.receptionDesk.facing);

  // Credenza against Lilac wall + Potted Plant
  const credenza = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.55, 0.84, 2.2)), oakMat);
  credenza.position.set(-11.9, 0.42, 0.9);
  credenza.castShadow = true;
  root.add(credenza);
  addPottedPlant(-11.8, -1.3, 0.95);

  // ============================================================================
  // 6. ROOM 3: AREA KERJA KUBIKEL (11 Detailed Desks + Fabric Partitions + Copier)
  // ============================================================================
  STUDIO_ANCHORS.workDesks.forEach((desk) => addWorkstation(desk));

  // Low fabric cubicle dividers between Pod 1 & Pod 2 (exact Office bullpen feel!)
  const addCubiclePanel = (x: number, z: number, w: number, d: number) => {
    const panel = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(w, 1.24, d)), cubicleFabricMat);
    panel.position.set(x, 0.62, z);
    panel.castShadow = true;
    panel.receiveShadow = true;
    const trim = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(w + 0.02, 0.06, d + 0.02)), cubicleTrimMat);
    trim.position.set(x, 1.25, z);
    root.add(panel, trim);
  };
  // Pod 1 cross dividers (z = -5.55)
  addCubiclePanel(-1.9, -5.55, 4.6, 0.1);
  addCubiclePanel(-1.9, -5.55, 0.1, 3.2);
  // Pod 2 cross dividers (z = 0.2)
  addCubiclePanel(-1.9, 0.2, 4.6, 0.1);
  addCubiclePanel(-1.9, 0.2, 0.1, 3.2);

  // Office multifunction photocopier outside Meeting Room (as in reference image!)
  const copier = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.9, 1.15, 0.78)), whitePlasticMat);
  copier.position.set(-11.6, 0.575, 4.2);
  copier.castShadow = true;
  const copierLid = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.84, 0.08, 0.72)), darkMetalMat);
  copierLid.position.set(-11.6, 1.18, 4.2);
  root.add(copier, copierLid);

  const bullpenLamp = new THREE.PointLight(0xffe7c2, 0.45, 14, 2);
  bullpenLamp.position.set(-1.5, 3.2, -2.8);
  root.add(bullpenLamp);
  interiorLamps.push(bullpenLamp);

  // ============================================================================
  // 7. ROOM 4: RUANG RAPAT (Long Oak Table, 10 Chairs, Laptops, Whiteboard)
  // ============================================================================
  const meetTableTop = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(6.8, 0.1, 2.05)), oakMat);
  meetTableTop.position.set(-5.45, 0.76, 6.4);
  meetTableTop.castShadow = true;
  meetTableTop.receiveShadow = true;
  const meetLeg1 = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.22, 0.74, 1.4)), darkMetalMat);
  meetLeg1.position.set(-7.6, 0.37, 6.4);
  const meetLeg2 = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.22, 0.74, 1.4)), darkMetalMat);
  meetLeg2.position.set(-3.3, 0.37, 6.4);
  root.add(meetTableTop, meetLeg1, meetLeg2);

  // Laptops & notebooks on the conference table
  [-7.4, -5.8, -4.2, -3.0].forEach((lx, i) => {
    const zOff = i % 2 === 0 ? 5.85 : 6.95;
    const laptopBase = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.42, 0.025, 0.3)), darkMetalMat);
    laptopBase.position.set(lx, 0.82, zOff);
    const laptopScreen = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.42, 0.28, 0.02)), darkMetalMat);
    laptopScreen.position.set(lx, 0.95, zOff + (i % 2 === 0 ? 0.14 : -0.14));
    laptopScreen.rotation.x = i % 2 === 0 ? -0.25 : 0.25;
    root.add(laptopBase, laptopScreen);
  });

  // Conference chairs matching STUDIO_ANCHORS.meetingSeats
  STUDIO_ANCHORS.meetingSeats.forEach((seat) => {
    addSwivelChair(seat.x, seat.z, seat.facing);
  });

  // Wall-mounted Whiteboard on East wall of Meeting Room
  const wbBoard = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(0.08, 1.45, 3.2)),
    trackMat(new THREE.MeshStandardMaterial({ map: whiteboardTex, roughness: 0.35 })),
  );
  wbBoard.position.set(1.28, 1.55, 6.3);
  root.add(wbBoard);

  // ============================================================================
  // 8. ROOM 5: KANTIN & PANTRY (Vending Machines, Sink, Microwave, Dining Tables)
  // ============================================================================
  // 2 Tall Vending Machines against back wall
  const vend1 = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.15, 2.05, 0.88)), darkMetalMat);
  vend1.position.set(6.0, 1.025, -8.9);
  vend1.castShadow = true;
  const vend1Front = new THREE.Mesh(
    trackGeo(new THREE.PlaneGeometry(0.86, 1.45)),
    trackMat(new THREE.MeshStandardMaterial({ color: 0xdccbb0, emissive: 0xc29b62, emissiveIntensity: 0.16 })),
  );
  vend1Front.position.set(6.0, 1.15, -8.45);
  const vend2 = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.15, 2.05, 0.88)), darkMetalMat);
  vend2.position.set(7.3, 1.025, -8.9);
  vend2.castShadow = true;
  const vend2Front = new THREE.Mesh(
    trackGeo(new THREE.PlaneGeometry(0.86, 1.45)),
    trackMat(new THREE.MeshStandardMaterial({ color: 0xb0c9d9, emissive: 0x6296b5, emissiveIntensity: 0.18 })),
  );
  vend2Front.position.set(7.3, 1.15, -8.45);
  root.add(vend1, vend1Front, vend2, vend2Front);

  // Kitchen Pantry Counter + Upper Cabinet + Microwave + Water Cooler
  const counter = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(3.6, 0.9, 0.82)), whitePlasticMat);
  counter.position.set(10.4, 0.45, -8.95);
  counter.castShadow = true;
  const counterTop = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(3.64, 0.06, 0.86)), darkWoodMat);
  counterTop.position.set(10.4, 0.92, -8.95);
  const microwave = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.62, 0.36, 0.42)), darkMetalMat);
  microwave.position.set(9.4, 1.12, -8.95);
  const sinkBasin = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.75, 0.04, 0.52)), chromeMat);
  sinkBasin.position.set(11.1, 0.96, -8.95);
  const upperCab = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(3.2, 0.62, 0.45)), whitePlasticMat);
  upperCab.position.set(10.5, 2.1, -9.15);
  // Water dispenser
  const cooler = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.45, 0.96, 0.45)), whitePlasticMat);
  cooler.position.set(5.35, 0.48, -7.4);
  const jug = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(0.16, 0.16, 0.42, 12)),
    trackMat(new THREE.MeshStandardMaterial({ color: 0x7eb6d9, transparent: true, opacity: 0.72, roughness: 0.2 })),
  );
  jug.position.set(5.35, 1.18, -7.4);
  root.add(counter, counterTop, microwave, sinkBasin, upperCab, cooler, jug);

  // 2 Canteen Dining Tables + Chairs
  [7.0, 10.4].forEach((tx) => {
    const tbl = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.1, 0.08, 1.15)), oakMat);
    tbl.position.set(tx, 0.74, -6.3);
    tbl.castShadow = true;
    const tLeg = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.08, 0.16, 0.72, 10)), darkMetalMat);
    tLeg.position.set(tx, 0.36, -6.3);
    root.add(tbl, tLeg);
  });
  STUDIO_ANCHORS.canteenSeats.forEach((seat) => {
    addSwivelChair(seat.x, seat.z, seat.facing, oakMat);
  });

  // ============================================================================
  // 9. ROOM 6: MUSHOLA TENANG (Patterned Islamic Rug, Mihrab Arch, Sajadah Mats)
  // ============================================================================
  // Patterned emerald-sage Mushola woven carpet
  const musholaRug = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(6.8, 0.03, 5.2)),
    trackMat(new THREE.MeshStandardMaterial({ map: musholaCarpetTex, roughness: 0.92 })),
  );
  musholaRug.position.set(8.6, 0.035, -0.2);
  musholaRug.receiveShadow = true;
  root.add(musholaRug);

  // Mihrab Wood Arch on Qibla Wall (+X side of Mushola)
  const mihrabBack = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.16, 2.25, 2.1)), darkWoodMat);
  mihrabBack.position.set(12.32, 1.125, -0.3);
  const mihrabGoldFrame = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.2, 1.95, 1.65)), goldMat);
  mihrabGoldFrame.position.set(12.26, 1.05, -0.3);
  const mihrabInner = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(0.22, 1.8, 1.44)),
    trackMat(new THREE.MeshStandardMaterial({ color: 0x2a5c4f, roughness: 0.8 })),
  );
  mihrabInner.position.set(12.24, 1.0, -0.3);
  root.add(mihrabBack, mihrabGoldFrame, mihrabInner);

  // Individual Sajadah Prayer Rugs matching STUDIO_ANCHORS.musholaMats
  const sajadahMat = trackMat(
    new THREE.MeshStandardMaterial({ map: sajadahTex, roughness: 0.88 }),
  );
  STUDIO_ANCHORS.musholaMats.slice(0, 6).forEach((spot) => {
    const matMesh = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.38, 0.025, 0.82)), sajadahMat);
    matMesh.position.set(spot.x + 0.15, 0.06, spot.z);
    matMesh.receiveShadow = true;
    root.add(matMesh);
  });

  // Rack for Mukena / Al-Qur'an & Wudhu corner
  const musholaShelf = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.4, 1.05, 0.42)), darkWoodMat);
  musholaShelf.position.set(6.4, 0.525, -2.8);
  const wudhuBench = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.5, 0.44, 0.55)), whitePlasticMat);
  wudhuBench.position.set(6.4, 0.22, 2.4);
  root.add(musholaShelf, wudhuBench);

  const musholaLamp = new THREE.PointLight(0xffdfaa, 0.45, 9, 2);
  musholaLamp.position.set(9.4, 2.4, -0.3);
  root.add(musholaLamp);
  interiorLamps.push(musholaLamp);

  // ============================================================================
  // 10. ROOM 7: TERAS KOLAM RENANG & LOUNGE SANTAI (Full Brimming Blue Pool!)
  // ============================================================================
  const poolBasinMat = trackMat(
    new THREE.MeshStandardMaterial({ map: poolTileTex, roughness: 0.34, metalness: 0.05 }),
  );
  // Blue tiled pool floor sits cleanly ABOVE plinth top (-0.07), zero z-fighting
  const poolBottom = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(6.0, 0.04, 3.6)), poolBasinMat);
  poolBottom.position.set(6.45, -0.04, 6.3);
  poolBottom.receiveShadow = true;
  // Subtle pool coping stone rim framing all 4 edges cleanly in light gray
  const copingMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xd4d7dc, roughness: 0.65, metalness: 0.02 }),
  );
  const copingN = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(6.24, 0.06, 0.14)), copingMat);
  copingN.position.set(6.45, 0.07, 4.46);
  const copingS = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(6.24, 0.06, 0.14)), copingMat);
  copingS.position.set(6.45, 0.07, 8.14);
  const copingW = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.14, 0.06, 3.78)), copingMat);
  copingW.position.set(3.41, 0.07, 6.3);
  const copingE = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.14, 0.06, 3.78)), copingMat);
  copingE.position.set(9.49, 0.07, 6.3);
  root.add(poolBottom, copingN, copingS, copingW, copingE);

  // Full translucent blue water body filling the entire basin edge-to-edge
  const waterVolume = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(6.0, 0.055, 3.6)),
    trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1b7ed4,
        emissive: 0x0f5ca8,
        emissiveIntensity: 0.24,
        transparent: true,
        opacity: 0.68,
        roughness: 0.22,
      }),
    ),
  );
  waterVolume.position.set(6.45, 0.008, 6.3);
  root.add(waterVolume);

  // Brimming animated blue pool water surface flush right up to the pool edges!
  const waterGeo = trackGeo(new THREE.PlaneGeometry(6.0, 3.6, 22, 14));
  waterGeo.rotateX(-Math.PI / 2);
  const waterMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      map: poolWaterTex,
      color: 0x2692e8,
      emissive: 0x1266b8,
      emissiveIntensity: 0.22,
      roughness: 0.14,
      metalness: 0.06,
      transparent: true,
      opacity: isSoftwareGl ? 0.84 : 0.82,
      clearcoat: 0.85,
    }),
  );
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.position.set(6.45, 0.065, 6.3);
  waterMesh.receiveShadow = true;
  root.add(waterMesh);

  // Stainless steel pool ladder
  [-0.25, 0.25].forEach((lz) => {
    const rail = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.03, 0.03, 0.95, 8)), chromeMat);
    rail.position.set(9.38, 0.26, 5.4 + lz);
    root.add(rail);
  });

  // Floating soft-coral swim ring resting on the brimming blue water
  const swimRing = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(0.32, 0.1, 10, 20)),
    trackMat(new THREE.MeshStandardMaterial({ color: 0xd97d54, roughness: 0.42 })),
  );
  swimRing.rotation.x = Math.PI / 2;
  swimRing.position.set(8.3, 0.1, 5.2);
  root.add(swimRing);

  // 3 Wooden Poolside Sun Loungers with muted cream/sage-blue towels
  [4.8, 6.5, 8.1].forEach((lz, i) => {
    const lounger = new THREE.Group();
    lounger.position.set(10.8, 0.06, lz);
    const frame = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.6, 0.12, 0.72)), oakMat);
    frame.position.y = 0.26;
    frame.castShadow = true;
    const cushion = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(1.48, 0.08, 0.64)),
      trackMat(new THREE.MeshStandardMaterial({ color: i % 2 === 0 ? 0xd8d2c7 : 0x8fb5b8, roughness: 0.88 })),
    );
    cushion.position.y = 0.35;
    const backrest = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.55, 0.09, 0.66)), oakMat);
    backrest.position.set(0.56, 0.5, 0);
    backrest.rotation.z = 0.45;
    lounger.add(frame, cushion, backrest);
    root.add(lounger);
  });

  // Lush Tropical Palm Plants framing the Pool Terrace
  addPottedPlant(2.3, 4.1, 1.15);
  addPottedPlant(2.3, 8.8, 1.05);
  addPottedPlant(11.8, 3.8, 1.2);
  addPottedPlant(11.8, 9.0, 1.1);

  const poolLight = new THREE.PointLight(0x64b5f6, 0.32, 10, 2);
  poolLight.position.set(6.45, 0.95, 6.3);
  root.add(poolLight);
  interiorLamps.push(poolLight);

  const updateWhiteboard = (stats: WhiteboardStats) => {
    drawWhiteboardCanvas(wbPack.canvas, stats);
    whiteboardTex.needsUpdate = true;
  };

  const applyTheme = (wallHex: string, floorHex: string) => {
    const baseWall = new THREE.Color(wallHex);
    wallOuterMat.color.copy(baseWall);
    wallTopCapMat.color.copy(baseWall).lerp(new THREE.Color(0xffffff), 0.16);
    wallLilacMat.color.copy(baseWall).lerp(new THREE.Color(0x6d5894), 0.2);
    wallMintMat.color.copy(baseWall).lerp(new THREE.Color(0x9ca4b4), 0.12);

    // Since floor textures already use light-gray base (~#D2D5DA), tint smoothly relative to white
    const baseFloor = new THREE.Color(floorHex);
    const floorTint = baseFloor.clone().lerp(new THREE.Color(0xffffff), 0.35);
    carpetMat.color.copy(floorTint);
    herringboneWoodMat.color.copy(floorTint);
    canteenFloorMat.color.copy(floorTint);
    deckMat.color.copy(floorTint);
  };

  return {
    group: root,
    waterMesh,
    interiorLamps,
    updateWhiteboard,
    applyTheme,
    disposables: { geometries, materials, textures },
  };
}

