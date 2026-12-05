/**
 * Utilitas konversi link Google Drive menjadi URL thumbnail gambar,
 * pembuat inisial placeholder, serta parser/eksporter CSV data pemilih.
 */

import { TpsConfig, Voter, VoterCategory } from '../types';
import {
  DEFAULT_TPS_LIST,
  getTpsLabel,
  resolveTpsIdFromCsvInput,
} from './tpsUtils';
import {
  formatNomorPemilih,
  getCategoryLabel,
  getDisplayNipNik,
  inferJabatanKelompok,
  normalizeLookupInput,
  parseNomorPemilihNumeric,
  sanitizeIdentityId,
  sortVotersList,
} from './voterLookup';

/**
 * Mengekstrak FILE_ID dari berbagai format URL Google Drive.
 */
export function extractDriveFileId(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;

  const filePathMatch = trimmed.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (filePathMatch && filePathMatch[1]) {
    return filePathMatch[1];
  }

  const queryIdMatch = trimmed.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (queryIdMatch && queryIdMatch[1]) {
    return queryIdMatch[1];
  }

  return null;
}

/**
 * Mengubah link Google Drive menjadi URL thumbnail beresolusi tinggi (w1000).
 */
export function convertDriveUrl(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;

  const fileId = extractDriveFileId(trimmed);
  if (fileId) {
    return `https://drive.google.com/thumbnail?id=${fileId}&sz=w1000`;
  }

  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return trimmed;
  }

  return null;
}

/**
 * Menghasilkan maksimal 2 huruf inisial dari nama untuk placeholder foto.
 */
export function getInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'PS';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/**
 * Membersihkan nomor identitas agar aman sebagai document ID Firestore.
 */
export function sanitizeVoterId(raw: string): string {
  return sanitizeIdentityId(raw);
}

export interface ParsedVoterCsvRow {
  voterNumber: string; // ID kanonik di koleksi voters
  name: string;
  classOrRole: string;
  category: VoterCategory;
  nomorPemilih: string;
  nipNik: string;
  jabatanKelompok: string;
  assignedTpsId: string;
}

export interface ParsedCsvResult {
  validRows: ParsedVoterCsvRow[];
  errors: string[];
}

function normalizeCsvCategory(
  rawCat: string,
  jabatanText: string
): { category: VoterCategory; groupHint?: string } | null {
  const c = rawCat.trim().toLowerCase();
  if (c === 'siswa') return { category: 'siswa' };
  if (c === 'guru') return { category: 'guru' };
  if (c === 'wakil kepala sekolah' || c === 'wakasek') {
    return { category: 'guru', groupHint: 'Wakil Kepala Sekolah' };
  }
  if (c === 'kepala sekolah' || c === 'kepsek') {
    return { category: 'guru', groupHint: 'Kepala Sekolah' };
  }
  if (
    c === 'karyawan' ||
    c === 'tenaga kependidikan' ||
    c === 'tendik' ||
    c === 'staf' ||
    c === 'tata usaha' ||
    c === 'tu'
  ) {
    return { category: 'karyawan', groupHint: 'Tenaga Kependidikan' };
  }
  const jLower = jabatanText.toLowerCase();
  if ((jLower.includes('wakil kepala') || jLower.includes('wakasek')) && !c) {
    return { category: 'guru', groupHint: 'Wakil Kepala Sekolah' };
  }
  if (jLower.includes('kepala sekolah') && !c) {
    return { category: 'guru', groupHint: 'Kepala Sekolah' };
  }
  return null;
}

/**
 * Mem-parsing CSV pemilih:
 * - Format Siswa: NISN, Nama, Kelas, siswa [, tps]
 * - Format Non-Siswa: nomor_pemilih, nip_nik, nama, jabatan, kategori [, tps]
 *   (nomor_pemilih boleh kosong -> otomatis diisi berurutan; nip_nik boleh kosong jika nomor_pemilih diisi).
 * - Kolom tps bersifat opsional (misal: "TPS 1", "1", "tps_1").
 */
export function parseVotersCsv(
  csvText: string,
  existingVoters: Voter[],
  minFloorNomor = 0,
  tpsList: TpsConfig[] = DEFAULT_TPS_LIST
): ParsedCsvResult {
  const lines = csvText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const validRows: ParsedVoterCsvRow[] = [];
  const errors: string[] = [];

  const existingIds = new Set<string>();
  const existingNomor = new Set<string>();
  let maxNomor = Math.max(0, Math.trunc(minFloorNomor || 0));

  existingVoters.forEach((v) => {
    existingIds.add(v.id);
    existingIds.add(v.voterNumber);
    if (v.nipNik) existingIds.add(sanitizeVoterId(v.nipNik));
    if (v.nomorPemilih) {
      const norm = normalizeLookupInput(v.nomorPemilih);
      if (norm) existingNomor.add(norm);
      const parsed = parseNomorPemilihNumeric(v.nomorPemilih);
      if (parsed !== null && parsed > maxNomor) maxNomor = parsed;
    }
  });

  const seenIdsInCsv = new Set<string>();
  const seenNomorInCsv = new Set<string>();
  const pendingAutoNumberIndices: number[] = [];

  let headerIsFiveColNonStudent = false;

  const parseTpsColumn = (rawTps: string, lineNum: number): { ok: boolean; tpsId: string } => {
    const trimmed = (rawTps || '').trim();
    if (!trimmed || trimmed === '—' || trimmed === '-') {
      return { ok: true, tpsId: '' };
    }
    const resolved = resolveTpsIdFromCsvInput(trimmed, tpsList);
    if (!resolved) {
      errors.push(
        `Baris ${lineNum}: TPS "${trimmed}" tidak ditemukan (gunakan misal: TPS 1 atau 1).`
      );
      return { ok: false, tpsId: '' };
    }
    return { ok: true, tpsId: resolved };
  };

  lines.forEach((line, index) => {
    const separator = line.includes(';') && !line.includes(',') ? ';' : ',';
    const cols = line.split(separator).map((c) => c.trim().replace(/^["']|["']$/g, ''));

    // Deteksi baris header
    if (index === 0) {
      const c0 = (cols[0] || '').toLowerCase();
      const c1 = (cols[1] || '').toLowerCase();
      const c2 = (cols[2] || '').toLowerCase();
      if (
        c0.includes('nomor_pemilih') ||
        c0.includes('nomor pemilih') ||
        c0.includes('nisn') ||
        c0.includes('nip') ||
        c1 === 'nama' ||
        c2 === 'nama'
      ) {
        if (c0.includes('nomor') && (c1.includes('nip') || c2 === 'nama')) {
          headerIsFiveColNonStudent = true;
        }
        return;
      }
    }

    // Cek apakah baris ini berformat 4 kolom + kolom ke-5 opsional tps
    const fourColCatCheck =
      cols.length >= 4 ? normalizeCsvCategory(cols[3] || '', cols[2] || '') : null;
    const fiveColCatCheck =
      cols.length >= 5 ? normalizeCsvCategory(cols[4] || '', cols[3] || '') : null;

    const treatAsFourColPlusTps =
      !headerIsFiveColNonStudent &&
      cols.length === 5 &&
      Boolean(fourColCatCheck) &&
      !fiveColCatCheck;

    const isFivePlusCol =
      !treatAsFourColPlusTps &&
      (cols.length >= 5 || (headerIsFiveColNonStudent && cols.length >= 4));

    if (isFivePlusCol) {
      const rawNomor = cols[0] || '';
      const rawNipNik = cols[1] || '';
      const name = (cols[2] || '').trim();
      const classOrRole = (cols[3] || '').trim();
      const rawCat = cols[4] || '';
      const rawTps = cols[5] || '';

      if (!name || !classOrRole) {
        errors.push(`Baris ${index + 1}: Nama atau Jabatan tidak boleh kosong.`);
        return;
      }

      const catParsed = normalizeCsvCategory(rawCat, classOrRole);
      if (!catParsed) {
        errors.push(
          `Baris ${index + 1}: Kategori "${rawCat}" harus berupa siswa, guru, kepala sekolah, atau tenaga kependidikan.`
        );
        return;
      }

      const tpsRes = parseTpsColumn(rawTps, index + 1);
      if (!tpsRes.ok) return;

      if (catParsed.category === 'siswa') {
        const nisn = sanitizeVoterId(rawNipNik || rawNomor);
        if (!nisn) {
          errors.push(`Baris ${index + 1}: NISN siswa tidak valid.`);
          return;
        }
        if (seenIdsInCsv.has(nisn) || existingIds.has(nisn) || existingNomor.has(nisn)) {
          errors.push(`Baris ${index + 1}: NISN ${nisn} (${name}) sudah terdaftar/duplikat.`);
          return;
        }
        seenIdsInCsv.add(nisn);
        validRows.push({
          voterNumber: nisn,
          name: name.slice(0, 120),
          classOrRole: classOrRole.slice(0, 80),
          category: 'siswa',
          nomorPemilih: '',
          nipNik: '',
          jabatanKelompok: '',
          assignedTpsId: tpsRes.tpsId,
        });
        return;
      }

      // Non-siswa (5/6 kolom: nomor_pemilih, nip_nik, nama, jabatan, kategori [, tps])
      const cleanedNipNik = sanitizeIdentityId(rawNipNik.replace(/[^a-zA-Z0-9]/g, ''));
      let nomorPemilih = '';
      if (rawNomor.trim()) {
        const parsedNum = parseNomorPemilihNumeric(rawNomor);
        if (parsedNum !== null) {
          nomorPemilih = formatNomorPemilih(parsedNum);
          if (parsedNum > maxNomor) maxNomor = parsedNum;
        } else {
          nomorPemilih = normalizeLookupInput(rawNomor);
        }
      }

      if (!nomorPemilih && !cleanedNipNik) {
        errors.push(
          `Baris ${index + 1}: Non-siswa (${name}) harus memiliki minimal Nomor Pemilih atau NIP/NIK.`
        );
        return;
      }

      if (nomorPemilih) {
        if (
          seenNomorInCsv.has(nomorPemilih) ||
          existingNomor.has(nomorPemilih) ||
          existingIds.has(nomorPemilih)
        ) {
          errors.push(
            `Baris ${index + 1}: Nomor Pemilih "${nomorPemilih}" (${name}) duplikat atau sudah digunakan.`
          );
          return;
        }
        seenNomorInCsv.add(nomorPemilih);
      }

      const canonicalId = cleanedNipNik || `NS_${nomorPemilih}`;
      if (seenIdsInCsv.has(canonicalId) || existingIds.has(canonicalId)) {
        errors.push(
          `Baris ${index + 1}: NIP/NIK atau ID "${canonicalId}" (${name}) sudah terdaftar/duplikat.`
        );
        return;
      }
      seenIdsInCsv.add(canonicalId);

      const jabatanKelompok = inferJabatanKelompok(
        catParsed.category,
        classOrRole,
        catParsed.groupHint
      );

      const rowIndex = validRows.length;
      validRows.push({
        voterNumber: canonicalId,
        name: name.slice(0, 120),
        classOrRole: classOrRole.slice(0, 80),
        category: catParsed.category,
        nomorPemilih,
        nipNik: cleanedNipNik.slice(0, 40),
        jabatanKelompok,
        assignedTpsId: tpsRes.tpsId,
      });

      if (!nomorPemilih) {
        pendingAutoNumberIndices.push(rowIndex);
      }
      return;
    }

    // Format 4 kolom (+ opsional kolom ke-5 tps): NISN/NIP/NIK, Nama, Kelas/Jabatan, Kategori [, tps]
    if (cols.length < 4) {
      errors.push(
        `Baris ${index + 1}: kolom kurang (gunakan format 4 kolom untuk siswa atau 5 kolom nomor_pemilih, nip_nik, nama, jabatan, kategori).`
      );
      return;
    }

    const rawId = cols[0];
    const voterNumber = sanitizeVoterId(rawId.replace(/[^a-zA-Z0-9]/g, ''));
    const name = cols[1];
    const classOrRole = cols[2];
    const rawCat = cols[3];
    const rawTps = cols[4] || '';

    if (!voterNumber) {
      errors.push(`Baris ${index + 1}: NISN/NIP/NIK tidak valid ("${rawId}").`);
      return;
    }

    if (!name || !classOrRole) {
      errors.push(`Baris ${index + 1}: Nama atau Kelas/Jabatan kosong.`);
      return;
    }

    const catParsed = normalizeCsvCategory(rawCat, classOrRole);
    if (!catParsed) {
      errors.push(
        `Baris ${index + 1}: Kategori "${rawCat}" harus berupa siswa, guru, atau tenaga kependidikan.`
      );
      return;
    }

    const tpsRes = parseTpsColumn(rawTps, index + 1);
    if (!tpsRes.ok) return;

    if (
      seenIdsInCsv.has(voterNumber) ||
      existingIds.has(voterNumber) ||
      existingNomor.has(voterNumber)
    ) {
      errors.push(
        `Baris ${index + 1}: Nomor ${voterNumber} (${name}) sudah terdaftar atau duplikat.`
      );
      return;
    }

    seenIdsInCsv.add(voterNumber);
    const isNonStudent = catParsed.category !== 'siswa';
    const rowIndex = validRows.length;
    validRows.push({
      voterNumber,
      name: name.slice(0, 120),
      classOrRole: classOrRole.slice(0, 80),
      category: catParsed.category,
      nomorPemilih: '',
      nipNik: isNonStudent ? voterNumber.slice(0, 40) : '',
      jabatanKelompok: isNonStudent
        ? inferJabatanKelompok(catParsed.category, classOrRole, catParsed.groupHint)
        : '',
      assignedTpsId: tpsRes.tpsId,
    });

    if (isNonStudent) {
      pendingAutoNumberIndices.push(rowIndex);
    }
  });

  // Isi otomatis Nomor Pemilih untuk baris non-siswa yang kolom nomor_pemilih-nya kosong
  let nextNum = maxNomor + 1;
  pendingAutoNumberIndices.forEach((rowIdx) => {
    while (
      existingNomor.has(formatNomorPemilih(nextNum)) ||
      seenNomorInCsv.has(formatNomorPemilih(nextNum))
    ) {
      nextNum += 1;
    }
    const assigned = formatNomorPemilih(nextNum);
    seenNomorInCsv.add(assigned);
    validRows[rowIdx].nomorPemilih = assigned;
    if (!validRows[rowIdx].voterNumber) {
      validRows[rowIdx].voterNumber = `NS_${assigned}`;
    }
    nextNum += 1;
  });

  return { validRows, errors };
}

/**
 * Mengunduh daftar pemilih sebagai file CSV (UTF-8 BOM agar rapi di Excel).
 * Menyertakan kolom Nomor Pemilih dan mengurutkan non-siswa berdasarkan Nomor Pemilih.
 */
export function exportVotersToCsv(
  voters: Voter[],
  filename: string,
  tpsList: TpsConfig[] = DEFAULT_TPS_LIST
): void {
  const sorted = sortVotersList(voters);
  const escapeCell = (val: string) => `"${val.replace(/"/g, '""')}"`;
  const header = [
    'Nomor Pemilih',
    'NISN/NIP/NIK',
    'Nama',
    'Jabatan/Kelas',
    'Kelompok',
    'Kategori',
    'TPS Arahan',
    'Status Memilih',
  ];
  const rows = sorted.map((v) => {
    const nipOrNisn = getDisplayNipNik(v) || '—';
    const groupText =
      v.category === 'siswa'
        ? v.classOrRole
        : v.jabatanKelompok || inferJabatanKelompok(v.category, v.classOrRole);
    const tpsText = v.assignedTpsId ? getTpsLabel(v.assignedTpsId, tpsList) : 'Belum diatur';
    return [
      escapeCell(v.category === 'siswa' ? '' : v.nomorPemilih || ''),
      escapeCell(nipOrNisn),
      escapeCell(v.name),
      escapeCell(v.classOrRole),
      escapeCell(groupText),
      escapeCell(getCategoryLabel(v.category)),
      escapeCell(tpsText),
      escapeCell(v.hasVoted ? 'Sudah Memilih' : 'Belum Memilih'),
    ];
  });

  const csvContent =
    '\uFEFF' + [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Mengunduh backup data pemilih dalam format persis seperti format Impor CSV
 * (nomor_pemilih, nip_nik, nama, jabatan, kategori, tps) sehingga dapat langsung diimpor ulang
 * bila diperlukan pemulihan data tanpa mengubah Nomor Pemilih maupun NISN/NIP/NIK.
 */
export function exportBackupVotersCsv(
  voters: Voter[],
  filename: string,
  tpsList: TpsConfig[] = DEFAULT_TPS_LIST
): void {
  const sorted = sortVotersList(voters);
  const escapeCell = (val: string) => `"${val.replace(/"/g, '""')}"`;
  const header = ['nomor_pemilih', 'nip_nik', 'nama', 'jabatan', 'kategori', 'tps'];

  const rows = sorted.map((v) => {
    const isStudent = v.category === 'siswa';
    const nomorCol = isStudent ? '' : v.nomorPemilih || '';
    const nipNikCol = isStudent ? v.voterNumber : getDisplayNipNik(v);
    let kategoriCol = 'siswa';
    if (!isStudent) {
      const group = v.jabatanKelompok || inferJabatanKelompok(v.category, v.classOrRole);
      if (group === 'Kepala Sekolah') kategoriCol = 'kepala sekolah';
      else if (group === 'Wakil Kepala Sekolah') kategoriCol = 'wakil kepala sekolah';
      else if (v.category === 'karyawan') kategoriCol = 'tenaga kependidikan';
      else kategoriCol = 'guru';
    }
    const tpsCol = v.assignedTpsId ? getTpsLabel(v.assignedTpsId, tpsList) : '';

    return [
      escapeCell(nomorCol),
      escapeCell(nipNikCol),
      escapeCell(v.name),
      escapeCell(v.classOrRole),
      escapeCell(kategoriCol),
      escapeCell(tpsCol),
    ];
  });

  const csvContent =
    '\uFEFF' + [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
