/**
 * Utilitas pembuatan QR Code (teks polos Nomor Pemilih untuk non-siswa atau NISN untuk siswa),
 * pemformatan waktu kehadiran, pembuatan nama file NOMOR_Nama.png, serta ekspor CSV Daftar Hadir & Mail Merge.
 */

import QRCode from 'qrcode';
import {
  AttendanceRecord,
  Candidate,
  Organization,
  TpsConfig,
  VoteBallot,
  Voter,
} from '../types';
import {
  DEFAULT_TPS_LIST,
  getTpsLabel,
  NO_TPS_ID,
  normalizeVoteTpsId,
} from './tpsUtils';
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
  filename: string,
  tpsList: TpsConfig[] = DEFAULT_TPS_LIST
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
    'TPS Arahan',
    'Status Hadir',
    'TPS Meja',
    'Keterangan TPS',
    'Jam Hadir',
    'Metode',
    'Status Memilih',
  ];

  const body = orderedRows.map(({ voter, attendance }, idx) => {
    const groupText =
      voter.category === 'siswa'
        ? voter.classOrRole
        : voter.jabatanKelompok || inferJabatanKelompok(voter.category, voter.classOrRole);

    const assignedLabel = voter.assignedTpsId
      ? getTpsLabel(voter.assignedTpsId, tpsList)
      : 'Belum diatur';
    const actualTpsLabel = attendance
      ? getTpsLabel(attendance.tpsId, tpsList)
      : '—';
    const diffLabel = attendance
      ? attendance.isDifferentTps
        ? 'Beda TPS'
        : 'Sesuai'
      : '—';

    return [
      escapeCsvCell(String(idx + 1)),
      escapeCsvCell(voter.category === 'siswa' ? '' : voter.nomorPemilih || ''),
      escapeCsvCell(getDisplayNipNik(voter) || '—'),
      escapeCsvCell(voter.name),
      escapeCsvCell(voter.classOrRole),
      escapeCsvCell(groupText),
      escapeCellSafe(getCategoryLabel(voter.category)),
      escapeCsvCell(assignedLabel),
      escapeCsvCell(attendance ? 'Hadir' : 'Belum Hadir'),
      escapeCsvCell(actualTpsLabel),
      escapeCsvCell(diffLabel),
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

function escapeCellSafe(val: string): string {
  return escapeCsvCell(val);
}

/**
 * Mengekspor data Mail Merge CSV berisi Nomor Pemilih, NISN/NIP/NIK, Kode QR,
 * nama, kelas/jabatan, kategori, TPS Arahan, serta nama file QR PNG (NOMOR_Nama.png).
 */
export function exportMailMergeCsv(
  voters: Voter[],
  filename: string,
  tpsList: TpsConfig[] = DEFAULT_TPS_LIST
): void {
  const sorted = sortVotersList(voters);
  const header = [
    'Nomor Pemilih',
    'NISN/NIP/NIK',
    'Kode QR',
    'Nama',
    'Kelas/Jabatan',
    'Kategori',
    'TPS Arahan',
    'Nama File QR',
  ];

  const body = sorted.map((v) => [
    escapeCsvCell(v.category === 'siswa' ? '' : v.nomorPemilih || ''),
    escapeCsvCell(getDisplayNipNik(v) || '—'),
    escapeCsvCell(getQrPayloadForVoter(v)),
    escapeCsvCell(v.name),
    escapeCsvCell(v.classOrRole),
    escapeCsvCell(getCategoryLabel(v.category)),
    escapeCsvCell(v.assignedTpsId ? getTpsLabel(v.assignedTpsId, tpsList) : 'Belum diatur'),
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

/**
 * Mengekspor daftar pemilih yang belum memilih sesuai filter aktif ke file CSV (UTF-8 BOM)
 * dengan kolom: Nomor Pemilih, NISN/NIP/NIK, Nama, Jabatan/Kelas, Kategori, Status OSIS, Pramuka, PMR.
 */
export function exportNotVotedCsv(
  voters: Voter[],
  filename: string,
  tpsList: TpsConfig[] = DEFAULT_TPS_LIST
): void {
  const header = [
    'Nomor Pemilih',
    'NISN/NIP/NIK',
    'Nama',
    'Jabatan/Kelas',
    'Kategori',
    'TPS Arahan',
    'Status OSIS',
    'Status Pramuka',
    'Status PMR',
  ];

  const body = voters.map((v) => {
    const osisDone = v.hasVoted || Boolean(v.hasVotedOsis);
    const pramukaDone = v.hasVoted || Boolean(v.hasVotedPramuka);
    const pmrDone = v.hasVoted || Boolean(v.hasVotedPmr);
    return [
      escapeCsvCell(v.category === 'siswa' ? '' : v.nomorPemilih || ''),
      escapeCsvCell(getDisplayNipNik(v) || '—'),
      escapeCsvCell(v.name),
      escapeCsvCell(v.classOrRole),
      escapeCsvCell(getCategoryLabel(v.category)),
      escapeCsvCell(v.assignedTpsId ? getTpsLabel(v.assignedTpsId, tpsList) : 'Belum diatur'),
      escapeCsvCell(osisDone ? 'Sudah Memilih' : 'Belum Memilih'),
      escapeCsvCell(pramukaDone ? 'Sudah Memilih' : 'Belum Memilih'),
      escapeCsvCell(pmrDone ? 'Sudah Memilih' : 'Belum Memilih'),
    ];
  });

  const csvContent =
    '\uFEFF' + [header.join(','), ...body.map((r) => r.join(','))].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  downloadBlob(blob, filename);
}

/**
 * Mengekspor rekap suara per TPS ke file CSV (UTF-8 BOM),
 * menghormati batas minimum suara tampilan selama pemilihan dibuka.
 */
export function exportTpsRecapCsv(params: {
  candidates: Candidate[];
  votes: VoteBallot[];
  tpsList: TpsConfig[];
  isElectionOpen: boolean;
  minVotesDisplay: number;
  filename: string;
}): void {
  const { candidates, votes, tpsList, isElectionOpen, minVotesDisplay, filename } = params;

  const hasLegacyNoTps = votes.some((v) => normalizeVoteTpsId(v.tpsId) === NO_TPS_ID);
  const columns: Array<{ id: string; name: string }> = [
    ...tpsList.map((t) => ({ id: t.id, name: t.name })),
    ...(hasLegacyNoTps ? [{ id: NO_TPS_ID, name: NO_TPS_ID }] : []),
  ];

  const votesByTps = new Map<string, VoteBallot[]>();
  columns.forEach((c) => votesByTps.set(c.id, []));
  votes.forEach((v) => {
    const key = normalizeVoteTpsId(v.tpsId);
    const list = votesByTps.get(key) || [];
    list.push(v);
    votesByTps.set(key, list);
  });

  const hiddenByTps = new Map<string, boolean>();
  columns.forEach((col) => {
    const count = (votesByTps.get(col.id) || []).length;
    const isHidden = isElectionOpen && minVotesDisplay > 0 && count < minVotesDisplay;
    hiddenByTps.set(col.id, isHidden);
  });

  const header = [
    'Organisasi',
    'Nomor Urut',
    'Nama Paslon',
    ...columns.map((c) => `${c.name} (Suara)`),
    ...columns.map((c) => `${c.name} (%)`),
    'Total Suara',
    'Total (%)',
  ];

  const orgOrder: Organization[] = ['OSIS', 'PRAMUKA', 'PMR'];
  const totalAllVotes = votes.length;
  const body: string[][] = [];

  orgOrder.forEach((org) => {
    const orgCands = candidates
      .filter((c) => c.org === org)
      .sort((a, b) => a.number - b.number);

    orgCands.forEach((cand) => {
      let totalCandVotes = 0;
      const tpsCounts: string[] = [];
      const tpsPcts: string[] = [];

      columns.forEach((col) => {
        const list = votesByTps.get(col.id) || [];
        const candVotes = list.filter(
          (v) =>
            v.osisCandidateId === cand.id ||
            v.pramukaCandidateId === cand.id ||
            v.pmrCandidateId === cand.id
        ).length;
        totalCandVotes += candVotes;

        if (hiddenByTps.get(col.id)) {
          tpsCounts.push(escapeCsvCell(`< ${minVotesDisplay} (Tersembunyi)`));
          tpsPcts.push(escapeCsvCell('Tersembunyi'));
        } else {
          const pct = list.length > 0 ? ((candVotes / list.length) * 100).toFixed(1) : '0.0';
          tpsCounts.push(escapeCsvCell(String(candVotes)));
          tpsPcts.push(escapeCsvCell(`${pct}%`));
        }
      });

      const totalPct =
        totalAllVotes > 0 ? ((totalCandVotes / totalAllVotes) * 100).toFixed(1) : '0.0';

      body.push([
        escapeCsvCell(org),
        escapeCsvCell(String(cand.number)),
        escapeCsvCell(`${cand.ketuaName} & ${cand.wakilName}`),
        ...tpsCounts,
        ...tpsPcts,
        escapeCsvCell(String(totalCandVotes)),
        escapeCsvCell(`${totalPct}%`),
      ]);
    });
  });

  const csvContent =
    '\uFEFF' + [header.join(','), ...body.map((r) => r.join(','))].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  downloadBlob(blob, filename);
}
