/**
 * Utilitas pencarian pemilih bersama (Meja Registrasi /absen dan Bilik Suara /),
 * normalisasi input Nomor Pemilih (001, 012, 1000), label kategori ("Tenaga Kependidikan"),
 * penomoran otomatis non-siswa, pengurutan daftar, dan sinkronisasi koleksi voterLookup.
 */

import {
  collection,
  doc,
  DocumentData,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
  WriteBatch,
} from 'firebase/firestore';
import { db } from '../firebase';
import { ElectionSettings, NonStudentGroup, Voter, VoterCategory } from '../types';

export const CATEGORY_LABELS: Record<VoterCategory, string> = {
  siswa: 'Siswa',
  guru: 'Guru',
  karyawan: 'Tenaga Kependidikan',
};

export function getCategoryLabel(category: VoterCategory): string {
  return CATEGORY_LABELS[category] ?? category;
}

/**
 * Menentukan Jabatan/Kelompok untuk pemilih non-siswa:
 * Kepala Sekolah, Wakil Kepala Sekolah, Guru, atau Tenaga Kependidikan.
 */
export function inferJabatanKelompok(
  category: VoterCategory,
  classOrRole: string,
  explicit?: string
): NonStudentGroup | '' {
  if (category === 'siswa') return '';

  const trimmedExplicit = (explicit || '').trim().toLowerCase();
  if (trimmedExplicit) {
    if (trimmedExplicit.includes('wakil') || trimmedExplicit.includes('wakasek')) {
      return 'Wakil Kepala Sekolah';
    }
    if (trimmedExplicit.includes('kepala') || trimmedExplicit.includes('kepsek')) {
      return 'Kepala Sekolah';
    }
    if (
      trimmedExplicit.includes('tenaga') ||
      trimmedExplicit.includes('tendik') ||
      trimmedExplicit.includes('karyawan') ||
      trimmedExplicit.includes('tata usaha') ||
      trimmedExplicit.includes('staf')
    ) {
      return 'Tenaga Kependidikan';
    }
    if (trimmedExplicit.includes('guru')) {
      return 'Guru';
    }
  }

  const roleLower = (classOrRole || '').trim().toLowerCase();
  if (roleLower.includes('wakil kepala') || roleLower.includes('wakasek')) {
    return 'Wakil Kepala Sekolah';
  }
  if (roleLower.includes('kepala sekolah') || roleLower.includes('kepsek')) {
    return 'Kepala Sekolah';
  }
  if (category === 'karyawan') {
    return 'Tenaga Kependidikan';
  }
  return 'Guru';
}

/**
 * Memformat angka menjadi Nomor Pemilih minimal 3 digit (001..999, lalu 1000 dst).
 */
export function formatNomorPemilih(num: number): string {
  const safe = Math.max(1, Math.trunc(num));
  return safe < 1000 ? String(safe).padStart(3, '0') : String(safe);
}

/**
 * Mengurai string Nomor Pemilih menjadi angka positif bila valid.
 */
export function parseNomorPemilihNumeric(val?: string | null): number | null {
  if (!val) return null;
  const cleaned = val.trim().replace(/[^0-9]/g, '');
  if (!cleaned) return null;
  const parsed = Number.parseInt(cleaned, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Membersihkan nomor identitas menjadi karakter alfanumerik + _ - yang aman untuk ID Firestore.
 */
export function sanitizeIdentityId(raw: string): string {
  return raw.trim().replace(/[^a-zA-Z0-9_-]/g, '');
}

/**
 * Normalisasi input pencarian pemilih (dipakai bersama oleh Bilik Suara, Meja Registrasi, & Pencarian Admin):
 * - Menghapus spasi dan tanda baca
 * - Jika hanya berupa 1–3 digit angka (misal "1", "12", "001"), dianggap sebagai Nomor Pemilih
 *   dan dilengkapi nol di depan (1 -> 001, 12 -> 012).
 */
export function normalizeLookupInput(raw: string): string {
  const alnum = raw.trim().replace(/[^a-zA-Z0-9]/g, '');
  if (!alnum) return '';
  if (/^\d{1,3}$/.test(alnum)) {
    const num = Number.parseInt(alnum, 10);
    if (num > 0) {
      return formatNomorPemilih(num);
    }
    return alnum.padStart(3, '0');
  }
  return alnum;
}

/**
 * Memetakan dokumen Firestore menjadi objek Voter bertipe kuat dengan default yang aman
 * untuk data lama maupun data baru yang sudah memiliki nomorPemilih / nipNik / jabatanKelompok.
 */
export function mapVoterDoc(id: string, data: DocumentData): Voter {
  const category = (data.category as VoterCategory) || 'siswa';
  const classOrRole = String(data.classOrRole || '');
  const voterNumber = String(data.voterNumber || id);
  const rawNipNik = typeof data.nipNik === 'string' ? data.nipNik : '';
  const rawNomor = typeof data.nomorPemilih === 'string' ? data.nomorPemilih : '';

  const derivedNipNik =
    category === 'siswa'
      ? ''
      : rawNipNik || (voterNumber.startsWith('NS_') ? '' : voterNumber);

  const jabatanKelompok =
    category === 'siswa'
      ? ''
      : inferJabatanKelompok(
          category,
          classOrRole,
          typeof data.jabatanKelompok === 'string' ? data.jabatanKelompok : undefined
        );

  return {
    id,
    voterNumber,
    name: String(data.name || ''),
    classOrRole,
    category,
    nomorPemilih: category === 'siswa' ? '' : rawNomor,
    nipNik: derivedNipNik,
    jabatanKelompok,
    hasVoted: Boolean(data.hasVoted),
    votedAt: data.votedAt ?? null,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
  };
}

/**
 * Mengambil string NIP / NIK untuk tampilan (kosong jika tidak diisi pada non-siswa).
 */
export function getDisplayNipNik(voter: Voter): string {
  if (voter.category === 'siswa') return voter.voterNumber;
  if (voter.nipNik && voter.nipNik.trim()) return voter.nipNik.trim();
  if (voter.voterNumber.startsWith('NS_')) return '';
  return voter.voterNumber;
}

/**
 * Menentukan seluruh kunci lookup yang mengarah ke dokumen pemilih ini
 * (NISN untuk siswa; Nomor Pemilih + NIP/NIK + ID kanonik untuk non-siswa).
 */
export function getKeysForVoter(voter: Voter): string[] {
  const keys = new Set<string>();
  const addKey = (val?: string) => {
    if (!val) return;
    const s1 = sanitizeIdentityId(val);
    const s2 = val.trim().replace(/[^a-zA-Z0-9]/g, '');
    if (s1) keys.add(s1);
    if (s2) keys.add(s2);
  };

  addKey(voter.id);
  addKey(voter.voterNumber);

  if (voter.category !== 'siswa') {
    if (voter.nomorPemilih) {
      const normalizedNomor = normalizeLookupInput(voter.nomorPemilih);
      addKey(normalizedNomor);
    }
    if (voter.nipNik) {
      addKey(voter.nipNik);
    }
  }

  return Array.from(keys);
}

/**
 * Mencari pemilih secara tunggal (getDoc) melalui indeks voterLookup/{key}
 * dengan fallback langsung ke voters/{key} untuk kompatibilitas data lama.
 * Aman untuk halaman publik Bilik Suara tanpa izin list koleksi voters.
 */
export async function resolveVoterByInput(rawInput: string): Promise<{
  voter: Voter | null;
  normalizedKey: string;
}> {
  const normalizedKey = normalizeLookupInput(rawInput);
  const rawSanitized = sanitizeIdentityId(rawInput);

  if (!normalizedKey && !rawSanitized) {
    return { voter: null, normalizedKey: '' };
  }

  const candidateKeys = Array.from(
    new Set([normalizedKey, rawSanitized].filter(Boolean))
  );

  // 1. Cek indeks voterLookup/{key} -> voters/{voterId}
  for (const key of candidateKeys) {
    const lookupSnap = await getDoc(doc(db, 'voterLookup', key));
    if (lookupSnap.exists()) {
      const lookupData = lookupSnap.data({ serverTimestamps: 'estimate' });
      const targetVoterId = String(lookupData?.voterId || '');
      if (targetVoterId) {
        const voterSnap = await getDoc(doc(db, 'voters', targetVoterId));
        if (voterSnap.exists()) {
          return {
            voter: mapVoterDoc(voterSnap.id, voterSnap.data({ serverTimestamps: 'estimate' })),
            normalizedKey,
          };
        }
      }
    }
  }

  // 2. Fallback langsung ke voters/{key} (jika dokumen lama belum terindeks di voterLookup)
  for (const key of candidateKeys) {
    const directSnap = await getDoc(doc(db, 'voters', key));
    if (directSnap.exists()) {
      return {
        voter: mapVoterDoc(directSnap.id, directSnap.data({ serverTimestamps: 'estimate' })),
        normalizedKey,
      };
    }
  }

  return { voter: null, normalizedKey };
}

/**
 * Prioritas kelompok non-siswa untuk pengurutan dan penomoran otomatis:
 * 1. Kepala Sekolah -> 2. Wakil Kepala Sekolah -> 3. Guru -> 4. Tenaga Kependidikan
 */
export function getNonStudentGroupPriority(voter: Voter): number {
  const group = inferJabatanKelompok(
    voter.category,
    voter.classOrRole,
    voter.jabatanKelompok
  );
  if (group === 'Kepala Sekolah') return 1;
  if (group === 'Wakil Kepala Sekolah') return 2;
  if (group === 'Guru') return 3;
  return 4;
}

/**
 * Mengurutkan daftar pemilih:
 * - Non-siswa diurutkan berdasarkan Nomor Pemilih (numerik), lalu kelompok, lalu nama
 * - Siswa diurutkan berdasarkan kelas, lalu nama
 */
export function sortVotersList(voters: Voter[]): Voter[] {
  return [...voters].sort((a, b) => {
    const aIsStudent = a.category === 'siswa';
    const bIsStudent = b.category === 'siswa';

    if (!aIsStudent && bIsStudent) return -1;
    if (aIsStudent && !bIsStudent) return 1;

    if (!aIsStudent && !bIsStudent) {
      const numA = parseNomorPemilihNumeric(a.nomorPemilih);
      const numB = parseNomorPemilihNumeric(b.nomorPemilih);
      if (numA !== null && numB !== null && numA !== numB) {
        return numA - numB;
      }
      if (numA !== null && numB === null) return -1;
      if (numA === null && numB !== null) return 1;

      const prioDiff = getNonStudentGroupPriority(a) - getNonStudentGroupPriority(b);
      if (prioDiff !== 0) return prioDiff;
      return a.name.localeCompare(b.name, 'id');
    }

    return (
      a.classOrRole.localeCompare(b.classOrRole, 'id') ||
      a.name.localeCompare(b.name, 'id')
    );
  });
}

/**
 * Menghitung angka Nomor Pemilih tertinggi dari daftar pemilih.
 */
export function getMaxNomorFromVoters(voters: Voter[]): number {
  let maxNumber = 0;
  voters.forEach((v) => {
    if (v.category !== 'siswa' && v.nomorPemilih) {
      const parsed = parseNomorPemilihNumeric(v.nomorPemilih);
      if (parsed !== null && parsed > maxNumber) {
        maxNumber = parsed;
      }
    }
  });
  return maxNumber;
}

/**
 * Menyimpan batas bawah Nomor Pemilih tertinggi (lastNomorPemilih) ke settings/election
 * agar nomor yang pernah dihapus tidak dipakai ulang secara otomatis.
 */
export async function updateLastNomorPemilihFloor(
  settings: ElectionSettings,
  candidateFloor: number
): Promise<void> {
  const currentFloor = typeof settings.lastNomorPemilih === 'number' ? settings.lastNomorPemilih : 0;
  const safeCandidate = Math.min(999999, Math.max(0, Math.trunc(candidateFloor)));
  if (safeCandidate <= currentFloor) return;

  await setDoc(doc(db, 'settings', 'election'), {
    schoolName: (settings.schoolName || 'SMP Negeri 1 Tambak').slice(0, 120),
    schoolLogoUrl: (settings.schoolLogoUrl || '').slice(0, 500),
    isElectionOpen: Boolean(settings.isElectionOpen),
    voteTimeoutSeconds: Math.min(600, Math.max(15, Math.trunc(settings.voteTimeoutSeconds || 90))),
    resetAfterSubmitSeconds: Math.min(60, Math.max(1, Math.trunc(settings.resetAfterSubmitSeconds || 3))),
    officerMode: Boolean(settings.officerMode),
    showPublicResults: Boolean(settings.showPublicResults),
    announcement: (settings.announcement || '').slice(0, 300),
    requireAttendanceBeforeVote:
      typeof settings.requireAttendanceBeforeVote === 'boolean'
        ? settings.requireAttendanceBeforeVote
        : true,
    attendanceResultSeconds: Math.min(
      30,
      Math.max(2, Math.trunc(settings.attendanceResultSeconds || 4))
    ),
    attendanceSoundEnabled:
      typeof settings.attendanceSoundEnabled === 'boolean'
        ? settings.attendanceSoundEnabled
        : true,
    lastNomorPemilih: safeCandidate,
    updatedAt: serverTimestamp(),
  });
}

/**
 * Menghitung pratinjau penetapan Nomor Pemilih otomatis untuk non-siswa yang belum bernomor.
 * Nomor yang sudah ada (dan nomor yang pernah dipakai/dihapus hingga minFloorNomor)
 * tidak dipakai ulang — penomoran baru melanjutkan dari angka tertinggi + 1.
 */
export function computeAutoNomorAssignments(
  voters: Voter[],
  withinGroupOrder: 'data' | 'name',
  minFloorNomor = 0
): Array<{ voter: Voter; assignedNomorPemilih: string; group: NonStudentGroup }> {
  let maxNumber = Math.max(0, Math.trunc(minFloorNomor || 0));
  const usedNumbers = new Set<string>();

  voters.forEach((v) => {
    if (v.category !== 'siswa' && v.nomorPemilih) {
      const parsed = parseNomorPemilihNumeric(v.nomorPemilih);
      if (parsed !== null) {
        if (parsed > maxNumber) maxNumber = parsed;
        usedNumbers.add(formatNomorPemilih(parsed));
      }
    }
  });

  const unnumbered = voters
    .map((v, originalIndex) => ({ voter: v, originalIndex }))
    .filter(({ voter }) => voter.category !== 'siswa' && !voter.nomorPemilih?.trim());

  unnumbered.sort((a, b) => {
    const prioDiff =
      getNonStudentGroupPriority(a.voter) - getNonStudentGroupPriority(b.voter);
    if (prioDiff !== 0) return prioDiff;
    if (withinGroupOrder === 'name') {
      return a.voter.name.localeCompare(b.voter.name, 'id');
    }
    return a.originalIndex - b.originalIndex;
  });

  let nextNum = maxNumber + 1;
  return unnumbered.map(({ voter }) => {
    while (usedNumbers.has(formatNomorPemilih(nextNum))) {
      nextNum += 1;
    }
    const formatted = formatNomorPemilih(nextNum);
    usedNumbers.add(formatted);
    nextNum += 1;
    const group =
      (inferJabatanKelompok(
        voter.category,
        voter.classOrRole,
        voter.jabatanKelompok
      ) as NonStudentGroup) || 'Guru';
    return {
      voter,
      assignedNomorPemilih: formatted,
      group,
    };
  });
}

/**
 * Memeriksa apakah query pencarian cocok dengan pemilih (Nama, NISN, NIP/NIK, Jabatan, atau Nomor Pemilih).
 */
export function matchesVoterSearch(voter: Voter, rawQuery: string): boolean {
  const trimmed = rawQuery.trim();
  if (!trimmed) return true;
  const q = trimmed.toLowerCase();
  const normalizedQ = normalizeLookupInput(trimmed).toLowerCase();

  return (
    voter.name.toLowerCase().includes(q) ||
    voter.voterNumber.toLowerCase().includes(q) ||
    (voter.nipNik ? voter.nipNik.toLowerCase().includes(q) : false) ||
    (voter.nomorPemilih
      ? voter.nomorPemilih.toLowerCase().includes(q) ||
        voter.nomorPemilih.toLowerCase() === normalizedQ
      : false) ||
    voter.classOrRole.toLowerCase().includes(q) ||
    (voter.jabatanKelompok ? voter.jabatanKelompok.toLowerCase().includes(q) : false) ||
    getCategoryLabel(voter.category).toLowerCase().includes(q)
  );
}

/**
 * Menambahkan operasi tulis indeks voterLookup ke dalam Firestore WriteBatch.
 */
export function writeVoterLookupsToBatch(batch: WriteBatch, voter: Voter): void {
  const keys = getKeysForVoter(voter);
  keys.forEach((key) => {
    batch.set(doc(db, 'voterLookup', key), {
      voterId: voter.id,
      updatedAt: serverTimestamp(),
    });
  });
}

/**
 * Menghapus kunci lookup lama dari WriteBatch saat data pemilih diubah/dihapus.
 */
export function deleteVoterLookupsFromBatch(
  batch: WriteBatch,
  keysToDelete: string[]
): void {
  keysToDelete.forEach((key) => {
    if (key) {
      batch.delete(doc(db, 'voterLookup', key));
    }
  });
}

/**
 * Menyinkronkan dokumen voterLookup yang belum ada untuk seluruh data pemilih
 * (misalnya data lama sebelum fitur Nomor Pemilih ditambahkan).
 */
export async function syncMissingVoterLookups(voters: Voter[]): Promise<void> {
  if (voters.length === 0) return;

  const lookupSnap = await getDocs(
    query(collection(db, 'voterLookup'), where('voterId', '>=', ''))
  );
  const existingMap = new Map<string, string>();
  lookupSnap.docs.forEach((d) => {
    existingMap.set(d.id, String(d.data().voterId || ''));
  });

  const missingWrites: Array<{ key: string; voterId: string }> = [];
  voters.forEach((voter) => {
    getKeysForVoter(voter).forEach((key) => {
      if (existingMap.get(key) !== voter.id) {
        missingWrites.push({ key, voterId: voter.id });
      }
    });
  });

  if (missingWrites.length === 0) return;

  for (let i = 0; i < missingWrites.length; i += 400) {
    const batch = writeBatch(db);
    missingWrites.slice(i, i + 400).forEach(({ key, voterId }) => {
      batch.set(doc(db, 'voterLookup', key), {
        voterId,
        updatedAt: serverTimestamp(),
      });
    });
    await batch.commit();
  }
}
