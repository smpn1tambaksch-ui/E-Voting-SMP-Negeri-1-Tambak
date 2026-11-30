/**
 * Definisi tipe data utama untuk aplikasi E-Voting SMP Negeri 1 Tambak.
 * Struktur ini disinkronkan dengan schema di firebase-blueprint.json.
 */

export type Organization = 'OSIS' | 'PRAMUKA' | 'PMR';

export type VoterCategory = 'siswa' | 'guru' | 'karyawan';

export type NonStudentGroup =
  | 'Kepala Sekolah'
  | 'Wakil Kepala Sekolah'
  | 'Guru'
  | 'Tenaga Kependidikan';

export type PanitiaRole = 'admin' | 'panitia';

export interface PanitiaUser {
  id: string; // Sama dengan Firebase Auth UID
  email: string;
  name: string;
  role: PanitiaRole;
  active: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type AttendanceMethod = 'manual' | 'qr';

export interface AttendanceRecord {
  id: string; // Sama dengan ID kanonik pemilih (voter.id) untuk mencegah catatan ganda
  voterNumber: string;
  name: string;
  classOrRole: string;
  category: VoterCategory;
  checkedInAt?: unknown;
  checkedInBy: string;
  method: AttendanceMethod;
}

export interface ElectionSettings {
  schoolName: string;
  schoolLogoUrl: string;
  isElectionOpen: boolean;
  voteTimeoutSeconds: number;
  resetAfterSubmitSeconds: number;
  officerMode: boolean;
  showPublicResults: boolean;
  announcement: string;
  requireAttendanceBeforeVote: boolean;
  attendanceResultSeconds: number;
  attendanceSoundEnabled: boolean;
  lastNomorPemilih?: number;
  updatedAt?: unknown;
}

export interface Candidate {
  id: string;
  org: Organization;
  number: number;
  ketuaName: string;
  wakilName: string;
  photoUrl: string;
  vision: string;
  mission: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Voter {
  id: string; // ID kanonik dokumen di koleksi voters (sama dengan voterNumber)
  voterNumber: string;
  name: string;
  classOrRole: string;
  category: VoterCategory;
  nomorPemilih?: string; // Hanya untuk non-siswa (format 001, 002, dst; siswa kosong)
  nipNik?: string; // NIP/NIK untuk non-siswa (opsional jika hanya memakai nomor pemilih)
  jabatanKelompok?: string; // Kepala Sekolah / Guru / Tenaga Kependidikan
  hasVoted: boolean;
  votedAt: unknown | null;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface VoteBallot {
  id: string;
  electionScope?: string;
  osisCandidateId: string;
  pramukaCandidateId: string;
  pmrCandidateId: string;
  createdAt?: unknown;
}

export interface AuditLogEntry {
  id: string;
  action: 'bulk_delete_voters' | 'delete_voter' | 'reset_votes';
  adminUid: string;
  adminName: string;
  adminEmail: string;
  scopeSummary: string;
  deletedCount: number;
  failedCount: number;
  attendanceDeletedCount: number;
  electionOpenAtDelete: boolean;
  backupDownloaded: boolean;
  createdAt?: unknown;
}

export type AppView = 'booth' | 'results' | 'admin' | 'absen';

export type AdminMenuTab =
  | 'beranda'
  | 'quick-count'
  | 'daftar-hadir'
  | 'belum-memilih'
  | 'paslon'
  | 'pemilih'
  | 'qr-undangan'
  | 'kelola-panitia'
  | 'pengaturan';

export const DEFAULT_SETTINGS: ElectionSettings = {
  schoolName: 'SMP Negeri 1 Tambak',
  schoolLogoUrl: '',
  isElectionOpen: false,
  voteTimeoutSeconds: 90,
  resetAfterSubmitSeconds: 3,
  officerMode: false,
  showPublicResults: false,
  announcement: 'Gunakan hak suara Anda secara jujur, rahasia, dan bertanggung jawab.',
  requireAttendanceBeforeVote: true,
  attendanceResultSeconds: 4,
  attendanceSoundEnabled: true,
  lastNomorPemilih: 0,
};
