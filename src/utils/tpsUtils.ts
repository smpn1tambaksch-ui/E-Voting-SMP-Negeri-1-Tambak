/**
 * Utilitas bersama fitur TPS (Tempat Pemungutan Suara):
 * - Daftar default TPS, palet 6 warna konsisten (layar & cetak), normalisasi TPS
 * - Resolver parameter URL (/absen?tps=2) dan input CSV kolom "tps"
 * - Builder payload settings/election agar field TPS dan pengaturan lain tidak saling menimpa
 */

import { serverTimestamp } from 'firebase/firestore';
import {
  DEFAULT_SETTINGS,
  DEFAULT_TPS_CONFIG_LIST,
  ElectionSettings,
  TpsColorKey,
  TpsConfig,
  TpsEnforcementMode,
} from '../types';

export const DEFAULT_TPS_LIST: TpsConfig[] = DEFAULT_TPS_CONFIG_LIST;
export const NO_TPS_ID = 'Tanpa TPS';
export const DESK_TPS_STORAGE_KEY = 'spensata_desk_tps_id';

export interface TpsColorStyle {
  key: TpsColorKey;
  label: string;
  hex: string;
  badgeClass: string;
  solidClass: string;
  dotClass: string;
  borderLeftClass: string;
  textClass: string;
  printBadgeStyle: { backgroundColor: string; color: string; borderColor: string };
}

export const TPS_COLOR_OPTIONS: TpsColorStyle[] = [
  {
    key: 'blue',
    label: 'Biru',
    hex: '#3b82f6',
    badgeClass: 'bg-blue-500/20 border-blue-500/50 text-blue-300',
    solidClass: 'bg-blue-600 border-blue-500 text-white',
    dotClass: 'bg-blue-400',
    borderLeftClass: 'border-l-blue-500',
    textClass: 'text-blue-300',
    printBadgeStyle: { backgroundColor: '#eff6ff', color: '#1d4ed8', borderColor: '#3b82f6' },
  },
  {
    key: 'emerald',
    label: 'Hijau',
    hex: '#10b981',
    badgeClass: 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300',
    solidClass: 'bg-emerald-600 border-emerald-500 text-white',
    dotClass: 'bg-emerald-400',
    borderLeftClass: 'border-l-emerald-500',
    textClass: 'text-emerald-300',
    printBadgeStyle: { backgroundColor: '#ecfdf5', color: '#047857', borderColor: '#10b981' },
  },
  {
    key: 'amber',
    label: 'Kuning / Oranye',
    hex: '#f59e0b',
    badgeClass: 'bg-amber-500/20 border-amber-500/50 text-amber-300',
    solidClass: 'bg-amber-600 border-amber-500 text-white',
    dotClass: 'bg-amber-400',
    borderLeftClass: 'border-l-amber-500',
    textClass: 'text-amber-300',
    printBadgeStyle: { backgroundColor: '#fffbeb', color: '#b45309', borderColor: '#f59e0b' },
  },
  {
    key: 'purple',
    label: 'Ungu',
    hex: '#a855f7',
    badgeClass: 'bg-purple-500/20 border-purple-500/50 text-purple-300',
    solidClass: 'bg-purple-600 border-purple-500 text-white',
    dotClass: 'bg-purple-400',
    borderLeftClass: 'border-l-purple-500',
    textClass: 'text-purple-300',
    printBadgeStyle: { backgroundColor: '#faf5ff', color: '#7e22ce', borderColor: '#a855f7' },
  },
  {
    key: 'rose',
    label: 'Merah Muda',
    hex: '#f43f5e',
    badgeClass: 'bg-rose-500/20 border-rose-500/50 text-rose-300',
    solidClass: 'bg-rose-600 border-rose-500 text-white',
    dotClass: 'bg-rose-400',
    borderLeftClass: 'border-l-rose-500',
    textClass: 'text-rose-300',
    printBadgeStyle: { backgroundColor: '#fff1f2', color: '#be123c', borderColor: '#f43f5e' },
  },
  {
    key: 'cyan',
    label: 'Sian / Tosca',
    hex: '#06b6d4',
    badgeClass: 'bg-cyan-500/20 border-cyan-500/50 text-cyan-300',
    solidClass: 'bg-cyan-600 border-cyan-500 text-white',
    dotClass: 'bg-cyan-400',
    borderLeftClass: 'border-l-cyan-500',
    textClass: 'text-cyan-300',
    printBadgeStyle: { backgroundColor: '#ecfeff', color: '#0e7490', borderColor: '#06b6d4' },
  },
];

const VALID_COLOR_KEYS = new Set<TpsColorKey>(TPS_COLOR_OPTIONS.map((c) => c.key));

export function getTpsColorMeta(color?: string): TpsColorStyle {
  return (
    TPS_COLOR_OPTIONS.find((c) => c.key === color) ?? TPS_COLOR_OPTIONS[0]
  );
}

export function normalizeTpsColor(color: unknown, fallbackIdx = 0): TpsColorKey {
  if (typeof color === 'string' && VALID_COLOR_KEYS.has(color as TpsColorKey)) {
    return color as TpsColorKey;
  }
  return TPS_COLOR_OPTIONS[fallbackIdx % TPS_COLOR_OPTIONS.length].key;
}

/**
 * Menormalkan daftar TPS dari Firestore (1–6 TPS).
 */
export function normalizeTpsList(raw: unknown): TpsConfig[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return DEFAULT_TPS_LIST.map((t) => ({ ...t }));
  }

  const seenIds = new Set<string>();
  const cleaned: TpsConfig[] = [];

  for (let i = 0; i < raw.length && cleaned.length < 6; i++) {
    const item = raw[i] as Record<string, unknown> | null | undefined;
    if (!item || typeof item !== 'object') continue;
    const rawId = typeof item.id === 'string' ? item.id.trim().replace(/[^a-zA-Z0-9_-]/g, '') : '';
    const rawName = typeof item.name === 'string' ? item.name.trim() : '';
    const id = (rawId || `tps_${cleaned.length + 1}`).slice(0, 30);
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);

    cleaned.push({
      id,
      name: (rawName || `TPS ${cleaned.length + 1}`).slice(0, 40),
      color: normalizeTpsColor(item.color, cleaned.length),
    });
  }

  return cleaned.length > 0 ? cleaned : DEFAULT_TPS_LIST.map((t) => ({ ...t }));
}

export function getEffectiveTpsList(
  settings?: Partial<ElectionSettings> | null
): TpsConfig[] {
  return normalizeTpsList(settings?.tpsList);
}

export function getTpsById(
  tpsId: string | undefined | null,
  tpsList: TpsConfig[]
): TpsConfig | undefined {
  if (!tpsId) return undefined;
  return tpsList.find((t) => t.id === tpsId);
}

export function getTpsLabel(
  tpsId: string | undefined | null,
  tpsList: TpsConfig[]
): string {
  const trimmed = (tpsId || '').trim();
  if (!trimmed || trimmed === NO_TPS_ID || trimmed === 'tanpa_tps') {
    return NO_TPS_ID;
  }
  const found = tpsList.find((t) => t.id === trimmed);
  if (found) return found.name;
  const numMatch = trimmed.match(/^tps[_-]?(\d+)$/i);
  if (numMatch) return `TPS ${numMatch[1]}`;
  return trimmed;
}

export function normalizeVoteTpsId(rawTpsId: unknown): string {
  if (typeof rawTpsId !== 'string') return NO_TPS_ID;
  const trimmed = rawTpsId.trim();
  if (!trimmed || trimmed === 'tanpa_tps' || trimmed.toLowerCase() === 'tanpa tps') {
    return NO_TPS_ID;
  }
  return trimmed;
}

/**
 * Mengurai parameter query URL ?tps=2 / ?tps=tps_2 / ?tps=TPS+2.
 */
export function resolveTpsIdFromQueryParam(
  param: string | null,
  tpsList: TpsConfig[]
): string {
  if (!param) return '';
  const trimmed = param.trim();
  if (!trimmed) return '';

  // 1. Cocokkan ID persis (case-insensitive)
  const byId = tpsList.find((t) => t.id.toLowerCase() === trimmed.toLowerCase());
  if (byId) return byId.id;

  // 2. Cocokkan angka 1-based (?tps=2 -> indeks 1)
  if (/^\d+$/.test(trimmed)) {
    const idx = Number.parseInt(trimmed, 10) - 1;
    if (idx >= 0 && idx < tpsList.length) {
      return tpsList[idx].id;
    }
  }

  // 3. Cocokkan nama TPS (misal "TPS 2" atau "tps2")
  const normalizedTarget = trimmed.toLowerCase().replace(/\s+/g, '');
  const byName = tpsList.find(
    (t) => t.name.toLowerCase().replace(/\s+/g, '') === normalizedTarget
  );
  if (byName) return byName.id;

  return '';
}

/**
 * Mengurai kolom "tps" dari file CSV menjadi tpsId yang valid.
 */
export function resolveTpsIdFromCsvInput(
  raw: string,
  tpsList: TpsConfig[]
): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const fromDirect = resolveTpsIdFromQueryParam(trimmed, tpsList);
  if (fromDirect) return fromDirect;

  // Contoh "TPS2" atau "TPS-2" -> coba ekstrak angka akhir
  const trailingNum = trimmed.match(/^tps[\s_-]*(\d+)$/i);
  if (trailingNum) {
    const byNum = resolveTpsIdFromQueryParam(trailingNum[1], tpsList);
    if (byNum) return byNum;
    const byStandardId = tpsList.find((t) => t.id === `tps_${trailingNum[1]}`);
    if (byStandardId) return byStandardId.id;
  }

  return '';
}

/**
 * Tanggal lokal dalam format YYYY-MM-DD (untuk anonimitas waktu suara).
 */
export function getLocalDateString(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Menghasilkan payload settings/election yang lengkap dan aman terhadap aturan firestore.rules,
 * menjaga field TPS agar tidak hilang saat halaman lain menyimpan settings/election.
 */
export function buildSettingsWritePayload(
  settings: ElectionSettings,
  overrides: Partial<ElectionSettings> = {}
): Record<string, unknown> {
  const merged = { ...settings, ...overrides };
  const safeTpsList = normalizeTpsList(merged.tpsList);
  const safeMode: TpsEnforcementMode =
    merged.tpsEnforcementMode === 'strict' ? 'strict' : 'warning';
  const safeMinVotes =
    typeof merged.tpsMinVotesDisplay === 'number' && Number.isFinite(merged.tpsMinVotesDisplay)
      ? Math.min(1000, Math.max(0, Math.trunc(merged.tpsMinVotesDisplay)))
      : DEFAULT_SETTINGS.tpsMinVotesDisplay ?? 20;

  return {
    schoolName: (String(merged.schoolName || DEFAULT_SETTINGS.schoolName).trim() || DEFAULT_SETTINGS.schoolName).slice(0, 120),
    schoolLogoUrl: String(merged.schoolLogoUrl || '').trim().slice(0, 500),
    isElectionOpen: Boolean(merged.isElectionOpen),
    voteTimeoutSeconds: Math.min(
      600,
      Math.max(15, Math.trunc(Number(merged.voteTimeoutSeconds) || DEFAULT_SETTINGS.voteTimeoutSeconds))
    ),
    resetAfterSubmitSeconds: Math.min(
      60,
      Math.max(1, Math.trunc(Number(merged.resetAfterSubmitSeconds) || DEFAULT_SETTINGS.resetAfterSubmitSeconds))
    ),
    officerMode: Boolean(merged.officerMode),
    showPublicResults: Boolean(merged.showPublicResults),
    announcement: String(merged.announcement || '').trim().slice(0, 300),
    requireAttendanceBeforeVote:
      typeof merged.requireAttendanceBeforeVote === 'boolean'
        ? merged.requireAttendanceBeforeVote
        : DEFAULT_SETTINGS.requireAttendanceBeforeVote,
    attendanceResultSeconds: Math.min(
      30,
      Math.max(2, Math.trunc(Number(merged.attendanceResultSeconds) || DEFAULT_SETTINGS.attendanceResultSeconds))
    ),
    attendanceSoundEnabled:
      typeof merged.attendanceSoundEnabled === 'boolean'
        ? merged.attendanceSoundEnabled
        : DEFAULT_SETTINGS.attendanceSoundEnabled,
    lastNomorPemilih:
      typeof merged.lastNomorPemilih === 'number' && Number.isFinite(merged.lastNomorPemilih)
        ? Math.min(999999, Math.max(0, Math.trunc(merged.lastNomorPemilih)))
        : 0,
    tpsList: safeTpsList.map((t) => ({
      id: t.id,
      name: t.name,
      color: t.color,
    })),
    tpsEnforcementMode: safeMode,
    tpsMinVotesDisplay: safeMinVotes,
    updatedAt: serverTimestamp(),
  };
}
