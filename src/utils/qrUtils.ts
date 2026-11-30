/**
 * Utilitas pembuatan QR Code (teks polos Nomor Pemilih untuk non-siswa atau NISN untuk siswa),
 * pemformatan waktu kehadiran, pembuatan nama file NOMOR_Nama.png, serta ekspor CSV Daftar Hadir & Mail Merge.
 */

import QRCode from 'qrcode';
import { AttendanceRecord, Candidate, Organization, VoteBallot, Voter } from '../types';
import {
  getCategoryLabel,
  getDisplayNipNik,
  inferJabatanKelompok,
  sortVotersList,
} from './voterLookup';
import { timestampToMillis } from './timestamp';

export { timestampToMillis };

/**
 * Menentukan isi teks QR Code untuk pemilih:
 * - Non-siswa yang memiliki Nomor Pemilih -> Nomor Pemilih (misal "001")
 * - Siswa (atau non-siswa yang belum bernomor) -> NISN / ID kanonik
 */
export function getQrPayloadForVoter(voter: Voter): string {
  if (voter.category !== 'siswa' && voter.nomorPemilih?.trim()) {
    return voter.nomorPemilih.trim();
  }
  return voter.voterNumber;
}

/**
 * Menghasilkan nama file PNG yang rapi dan aman untuk sistem berkas: NOMOR_Nama.png
 */
export function buildQrFileName(codeOrNumber: string, name: string): string {
  const safeNumber = codeOrNumber.trim().replace(/[^a-zA-Z0-9_-]/g, '');
  const safeName = name
    .trim()
    .replace(/[^a-zA-Z0-9\s_-]/g, '')
    .replace(/\s+/g, '_')
    .slice(0, 60);
  return `${safeNumber}_${safeName || 'Pemilih'}.png`;
}

export function buildQrFileNameForVoter(voter: Voter): string {
  return buildQrFileName(getQrPayloadForVoter(voter), voter.name);
}

/**
 * Menghasilkan gambar QR Code beresolusi tinggi (Data URL PNG) berisi HANYA nomor pemilih / NISN.
 * Menggunakan koreksi kesalahan level M dan margin kosong (quiet zone) agar mudah dipindai.
 */
export async function generateVoterQrDataUrl(
  qrPayload: string,
  widthPx = 400
): Promise<string> {
  return QRCode.toDataURL(qrPayload, {
    errorCorrectionLevel: 'M',
    margin: 4,
    width: widthPx,
    color: {
      dark: '#000000',
      light: '#ffffff',
    },
  });
}

/**
 * Menghasilkan Blob PNG QR Code untuk pengunduhan tunggal maupun pengemasan ZIP massal.
 */
export async function generateVoterQrBlob(
  qrPayload: string,
  widthPx = 420
): Promise<Blob> {
  const dataUrl = await generateVoterQrDataUrl(qrPayload, widthPx);
  const res = await fetch(dataUrl);
  return res.blob();
}

/**
 * Mengunduh Blob ke perangkat pengguna.
 */
export function downloadBlob(blob: Blob, filename: string): void {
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
 * Memformat timestamp Firestore menjadi jam HH:MM (waktu lokal Indonesia).
 */
export function formatTimeHHMM(value: unknown): string {
  const ms = timestampToMillis(value);
  if (!ms) return '—';
  const date = new Date(ms);
  return date.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function escapeCsvCell(val: string): string {
  return `"${String(val).replace(/"/g, '""')}"`;
}

export interface AttendanceExportRow {
  voter: Voter;
  attendance?: AttendanceRecord;
}

/**
 * Mengekspor daftar hadir pemilih ke file CSV (UTF-8 BOM) dengan kolom Nomor Pemilih
 * dan mengurutkan non-siswa berdasarkan Nomor Pemilih.
 */
export function exportAttendanceToCsv(
  rows: AttendanceExportRow[],
  filename: string
): void {
  const sortedVoters = sortVotersList(rows.map((r) => r.voter));
  const rowMap = new Map(rows.map((r) => [r.voter.id, r]));
  const orderedRows = sortedVoters
    .map((v) => rowMap.get(v.id))
    .filter((r): r is AttendanceExportRow => Boolean(r));

  const header = [
    'No',
    'Nomor Pemilih',
    'NISN/NIP/NIK',
    'Nama',
    'Kelas/Jabatan',
    'Kelompok',
    'Kategori',
    'Status Hadir',
    'Jam Hadir',
    'Metode',
    'Status Memilih',
  ];

  const body = orderedRows.map(({ voter, attendance }, idx) => {
    const groupText =
      voter.category === 'siswa'
        ? voter.classOrRole
        : voter.jabatanKelompok || inferJabatanKelompok(voter.category, voter.classOrRole);

    return [
      escapeCsvCell(String(idx + 1)),
      escapeCsvCell(voter.category === 'siswa' ? '' : voter.nomorPemilih || ''),
      escapeCsvCell(getDisplayNipNik(voter) || '—'),
      escapeCsvCell(voter.name),
      escapeCsvCell(voter.classOrRole),
      escapeCsvCell(groupText),
      escapeCsvCell(getCategoryLabel(voter.category)),
      escapeCsvCell(attendance ? 'Hadir' : 'Belum Hadir'),
      escapeCsvCell(attendance ? formatTimeHHMM(attendance.checkedInAt) : '-'),
      escapeCsvCell(attendance ? (attendance.method === 'qr' ? 'QR Code' : 'Manual') : '-'),
      escapeCsvCell(voter.hasVoted ? 'Sudah Memilih' : 'Belum Memilih'),
    ];
  });

  const csvContent =
    '\uFEFF' + [header.join(','), ...body.map((r) => r.join(','))].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  downloadBlob(blob, filename);
}

/**
 * Mengekspor data Mail Merge CSV berisi Nomor Pemilih, NISN/NIP/NIK, Kode QR,
 * nama, kelas/jabatan, kategori, serta nama file QR PNG (NOMOR_Nama.png).
 */
export function exportMailMergeCsv(voters: Voter[], filename: string): void {
  const sorted = sortVotersList(voters);
  const header = [
    'Nomor Pemilih',
    'NISN/NIP/NIK',
    'Kode QR',
    'Nama',
    'Kelas/Jabatan',
    'Kategori',
    'Nama File QR',
  ];

  const body = sorted.map((v) => [
    escapeCsvCell(v.category === 'siswa' ? '' : v.nomorPemilih || ''),
    escapeCsvCell(getDisplayNipNik(v) || '—'),
    escapeCsvCell(getQrPayloadForVoter(v)),
    escapeCsvCell(v.name),
    escapeCsvCell(v.classOrRole),
    escapeCsvCell(getCategoryLabel(v.category)),
    escapeCsvCell(buildQrFileNameForVoter(v)),
  ]);

  const csvContent =
    '\uFEFF' + [header.join(','), ...body.map((r) => r.join(','))].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  downloadBlob(blob, filename);
}

/**
 * Mengekspor cadangan hasil perolehan suara per organisasi (OSIS, PRAMUKA, PMR)
 * ke file CSV sebelum proses reset hasil pemilihan dijalankan.
 */
export function exportElectionResultsCsv(
  candidates: Candidate[],
  votes: Array<Pick<VoteBallot, 'osisCandidateId' | 'pramukaCandidateId' | 'pmrCandidateId'>>,
  filename: string
): void {
  const counts: Record<string, number> = {};
  votes.forEach((v) => {
    if (v.osisCandidateId) counts[v.osisCandidateId] = (counts[v.osisCandidateId] || 0) + 1;
    if (v.pramukaCandidateId)
      counts[v.pramukaCandidateId] = (counts[v.pramukaCandidateId] || 0) + 1;
    if (v.pmrCandidateId) counts[v.pmrCandidateId] = (counts[v.pmrCandidateId] || 0) + 1;
  });

  const totalVotes = votes.length;
  const orgOrder: Organization[] = ['OSIS', 'PRAMUKA', 'PMR'];

  const header = [
    'Organisasi',
    'Nomor Paslon',
    'Ketua & Wakil',
    'Jumlah Suara',
    'Persentase',
    'Total Suara',
  ];

  const body: string[][] = [];
  orgOrder.forEach((org) => {
    const orgCands = candidates
      .filter((c) => c.org === org)
      .sort((a, b) => a.number - b.number);

    orgCands.forEach((cand) => {
      const count = counts[cand.id] || 0;
      const pct = totalVotes > 0 ? ((count / totalVotes) * 100).toFixed(2) : '0.00';
      body.push([
        escapeCsvCell(org),
        escapeCsvCell(String(cand.number)),
        escapeCsvCell(`${cand.ketuaName} & ${cand.wakilName}`),
        escapeCsvCell(String(count)),
        escapeCsvCell(`${pct}%`),
        escapeCsvCell(String(totalVotes)),
      ]);
    });
  });

  const csvContent =
    '\uFEFF' + [header.join(','), ...body.map((r) => r.join(','))].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  downloadBlob(blob, filename);
}
