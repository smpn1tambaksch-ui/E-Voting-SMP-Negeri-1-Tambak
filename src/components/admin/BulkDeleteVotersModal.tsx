import React, { useMemo, useState } from 'react';
import { User } from 'firebase/auth';
import {
  collection,
  doc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Download,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { db } from '../../firebase';
import {
  AttendanceRecord,
  ElectionSettings,
  NonStudentGroup,
  PanitiaUser,
  Voter,
  VoterCategory,
} from '../../types';
import { exportBackupVotersCsv } from '../../utils/driveImage';
import { getEffectiveTpsList } from '../../utils/tpsUtils';
import {
  deleteVoterLookupsFromBatch,
  getCategoryLabel,
  getKeysForVoter,
  getMaxNomorFromVoters,
  inferJabatanKelompok,
  sortVotersList,
  updateLastNomorPemilihFloor,
} from '../../utils/voterLookup';

type DeleteScopeMode =
  | 'category'
  | 'class'
  | 'role'
  | 'selected'
  | 'search-results'
  | 'all'
  | null;

type ModalStep = 'filter' | 'confirm' | 'executing' | 'result';

interface BulkDeleteVotersModalProps {
  voters: Voter[];
  attendance: AttendanceRecord[];
  filteredVoters: Voter[];
  selectedTableIds: Set<string>;
  settings: ElectionSettings;
  currentUser: User;
  panitiaProfile: PanitiaUser;
  hasActiveTableFilter: boolean;
  onClose: () => void;
  onRemoveDeletedFromSelection: (deletedIds: string[]) => void;
}

const NON_STUDENT_ROLES: NonStudentGroup[] = [
  'Kepala Sekolah',
  'Wakil Kepala Sekolah',
  'Guru',
  'Tenaga Kependidikan',
];

function extractGradeLevel(classOrRole: string): '7' | '8' | '9' | null {
  const s = classOrRole.trim().toUpperCase();
  if (/^(KELAS\s*)?(7|VII)([^I0-9]|$)/.test(s)) return '7';
  if (/^(KELAS\s*)?(8|VIII)([^I0-9]|$)/.test(s)) return '8';
  if (/^(KELAS\s*)?(9|IX)([^0-9]|$)/.test(s)) return '9';
  return null;
}

/**
 * Dialog Hapus Data Pemilih Massal (hanya untuk peran Admin):
 * 1. Pemilihan cakupan filter tanpa opsi default "Semua" + pratinjau live jumlah & 5 nama pertama
 * 2. Konfirmasi dua langkah (ketik HAPUS / HAPUS SEMUA, cek pemilihan dibuka, backup CSV otomatis)
 * 3. Eksekusi batch <= 450 operasi/batch dengan progress bar, log audit, retry gagal, & hasil 2 kolom
 */
export const BulkDeleteVotersModal: React.FC<BulkDeleteVotersModalProps> = ({
  voters,
  attendance,
  filteredVoters,
  selectedTableIds,
  settings,
  currentUser,
  panitiaProfile,
  hasActiveTableFilter,
  onClose,
  onRemoveDeletedFromSelection,
}) => {
  const [step, setStep] = useState<ModalStep>('filter');

  // Langkah 1: Filter cakupan (WAJIB null di awal, tidak ada default "Semua")
  const [scopeMode, setScopeMode] = useState<DeleteScopeMode>(null);
  const [selectedCategories, setSelectedCategories] = useState<VoterCategory[]>([]);
  const [selectedGrades, setSelectedGrades] = useState<Array<'7' | '8' | '9'>>([]);
  const [selectedClasses, setSelectedClasses] = useState<string[]>([]);
  const [selectedRoles, setSelectedRoles] = useState<NonStudentGroup[]>([]);

  // Langkah 2: Pengaman Konfirmasi
  const [confirmPhrase, setConfirmPhrase] = useState('');
  const [acknowledgeOpenElection, setAcknowledgeOpenElection] = useState(false);
  const [downloadBackup, setDownloadBackup] = useState(true);

  // Langkah 3: Progres & Hasil Eksekusi
  const [progressProcessed, setProgressProcessed] = useState(0);
  const [progressTotal, setProgressTotal] = useState(0);
  const [progressStatusText, setProgressStatusText] = useState('');
  const [deletedVoters, setDeletedVoters] = useState<Voter[]>([]);
  const [failedVoters, setFailedVoters] = useState<Array<{ voter: Voter; reason: string }>>([]);
  const [attendanceDeletedTotal, setAttendanceDeletedTotal] = useState(0);
  const [backupWasDownloaded, setBackupWasDownloaded] = useState(false);
  const [isRetrying, setIsRetrying] = useState(false);

  const attendanceIdSet = useMemo(() => {
    return new Set(attendance.map((a) => a.id));
  }, [attendance]);

  const distinctStudentClasses = useMemo(() => {
    const set = new Set<string>();
    voters.forEach((v) => {
      if (v.category === 'siswa' && v.classOrRole.trim()) {
        set.add(v.classOrRole.trim());
      }
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'id'));
  }, [voters]);

  const selectedTableVoters = useMemo(() => {
    return sortVotersList(voters.filter((v) => selectedTableIds.has(v.id)));
  }, [voters, selectedTableIds]);

  const targetVoters = useMemo(() => {
    if (!scopeMode) return [];
    let matched: Voter[] = [];

    if (scopeMode === 'category') {
      if (selectedCategories.length === 0) return [];
      const catSet = new Set(selectedCategories);
      matched = voters.filter((v) => catSet.has(v.category));
    } else if (scopeMode === 'class') {
      if (selectedGrades.length === 0 && selectedClasses.length === 0) return [];
      const gradeSet = new Set(selectedGrades);
      const classSet = new Set(selectedClasses);
      matched = voters.filter((v) => {
        if (v.category !== 'siswa') return false;
        const cls = v.classOrRole.trim();
        if (classSet.has(cls)) return true;
        const grade = extractGradeLevel(cls);
        return grade !== null && gradeSet.has(grade);
      });
    } else if (scopeMode === 'role') {
      if (selectedRoles.length === 0) return [];
      const roleSet = new Set(selectedRoles);
      matched = voters.filter((v) => {
        if (v.category === 'siswa') return false;
        const group = inferJabatanKelompok(
          v.category,
          v.classOrRole,
          v.jabatanKelompok
        ) as NonStudentGroup;
        return roleSet.has(group);
      });
    } else if (scopeMode === 'selected') {
      matched = selectedTableVoters;
    } else if (scopeMode === 'search-results') {
      matched = filteredVoters;
    } else if (scopeMode === 'all') {
      matched = voters;
    }

    return sortVotersList(matched);
  }, [
    scopeMode,
    selectedCategories,
    selectedGrades,
    selectedClasses,
    selectedRoles,
    selectedTableVoters,
    filteredVoters,
    voters,
  ]);

  const impactStats = useMemo(() => {
    let checkedInCount = 0;
    let votedCount = 0;
    targetVoters.forEach((v) => {
      if (attendanceIdSet.has(v.id)) checkedInCount += 1;
      if (v.hasVoted) votedCount += 1;
    });
    return { checkedInCount, votedCount };
  }, [targetVoters, attendanceIdSet]);

  const scopeSummaryText = useMemo(() => {
    if (!scopeMode) return '-';
    if (scopeMode === 'category') {
      return `Kategori: ${selectedCategories.map((c) => getCategoryLabel(c)).join(', ')}`;
    }
    if (scopeMode === 'class') {
      const parts: string[] = [];
      if (selectedGrades.length > 0) {
        parts.push(`Angkatan Kelas ${selectedGrades.join(', ')}`);
      }
      if (selectedClasses.length > 0) {
        parts.push(`Kelas ${selectedClasses.join(', ')}`);
      }
      return `Kelas Siswa: ${parts.join(' + ')}`;
    }
    if (scopeMode === 'role') {
      return `Jabatan Non-Siswa: ${selectedRoles.join(', ')}`;
    }
    if (scopeMode === 'selected') {
      return `Pemilih terpilih di tabel (${selectedTableVoters.length} baris dicentang)`;
    }
    if (scopeMode === 'search-results') {
      return hasActiveTableFilter
        ? `Hasil pencarian/filter tabel (${filteredVoters.length} pemilih)`
        : `Semua tampilan tabel saat ini (${filteredVoters.length} pemilih)`;
    }
    return `SEMUA PEMILIH (${voters.length} pemilih)`;
  }, [
    scopeMode,
    selectedCategories,
    selectedGrades,
    selectedClasses,
    selectedRoles,
    selectedTableVoters.length,
    hasActiveTableFilter,
    filteredVoters.length,
    voters.length,
  ]);

  const expectedKeyword = scopeMode === 'all' ? 'HAPUS SEMUA' : 'HAPUS';
  const canProceedToConfirm = scopeMode !== null && targetVoters.length > 0;
  const canExecuteDelete =
    confirmPhrase.trim() === expectedKeyword &&
    (!settings.isElectionOpen || acknowledgeOpenElection) &&
    targetVoters.length > 0;

  const toggleCategory = (cat: VoterCategory) => {
    setScopeMode('category');
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  const toggleGrade = (grade: '7' | '8' | '9') => {
    setScopeMode('class');
    setSelectedGrades((prev) =>
      prev.includes(grade) ? prev.filter((g) => g !== grade) : [...prev, grade]
    );
  };

  const toggleClass = (cls: string) => {
    setScopeMode('class');
    setSelectedClasses((prev) =>
      prev.includes(cls) ? prev.filter((c) => c !== cls) : [...prev, cls]
    );
  };

  const toggleRole = (role: NonStudentGroup) => {
    setScopeMode('role');
    setSelectedRoles((prev) =>
      prev.includes(role) ? prev.filter((r) => r !== role) : [...prev, role]
    );
  };

  const executeBatchDeletion = async (
    listToDelete: Voter[],
    isRetryRun: boolean,
    backupAlreadyDone: boolean
  ) => {
    setStep('executing');
    setProgressProcessed(0);
    setProgressTotal(listToDelete.length);
    setProgressStatusText('Mengamankan riwayat Nomor Pemilih & memeriksa indeks pencarian...');

    // 1. Pastikan Nomor Pemilih tertinggi tersimpan di settings/election agar tidak dipakai ulang
    const maxCurrentNomor = Math.max(
      typeof settings.lastNomorPemilih === 'number' ? settings.lastNomorPemilih : 0,
      getMaxNomorFromVoters(voters),
      getMaxNomorFromVoters(listToDelete)
    );
    try {
      await updateLastNomorPemilihFloor(settings, maxCurrentNomor);
    } catch (err) {
      console.warn('Gagal memperbarui lastNomorPemilih sebelum hapus massal:', err);
    }

    // 2. Unduh backup CSV sebelum menghapus (bila dicentang dan bukan retry)
    let didBackup = backupAlreadyDone;
    if (!isRetryRun && downloadBackup && listToDelete.length > 0) {
      setProgressStatusText('Mengunduh file backup CSV sebelum menghapus...');
      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
      exportBackupVotersCsv(
        listToDelete,
        `backup-pemilih-sebelum-hapus-${stamp}.csv`,
        getEffectiveTpsList(settings)
      );
      didBackup = true;
      setBackupWasDownloaded(true);
      await new Promise((r) => setTimeout(r, 300));
    }

    // 3. Kumpulkan seluruh kunci voterLookup dan status kehadiran untuk setiap target pemilih
    const targetIdSet = new Set(listToDelete.map((v) => v.id));
    const lookupKeysByVoterId = new Map<string, Set<string>>();

    listToDelete.forEach((v) => {
      lookupKeysByVoterId.set(v.id, new Set(getKeysForVoter(v)));
    });

    try {
      const lookupSnap = await getDocs(
        query(collection(db, 'voterLookup'), where('voterId', '>=', ''))
      );
      lookupSnap.docs.forEach((d) => {
        const vId = String(d.data().voterId || '');
        if (targetIdSet.has(vId)) {
          const set = lookupKeysByVoterId.get(vId) || new Set<string>();
          set.add(d.id);
          lookupKeysByVoterId.set(vId, set);
        }
      });
    } catch (err) {
      console.warn('Gagal memindai voterLookup lengkap, memakai kunci standar pemilih:', err);
    }

    // 4. Susun batch penghapusan dengan batas aman <= 450 operasi per batch (< 500 batas Firestore)
    const MAX_OPS_PER_BATCH = 450;
    interface BatchGroup {
      voters: Voter[];
      attendanceCount: number;
    }
    const batches: BatchGroup[] = [];
    let currentGroup: Voter[] = [];
    let currentOps = 0;
    let currentAttCount = 0;

    listToDelete.forEach((v) => {
      const keysCount = lookupKeysByVoterId.get(v.id)?.size || 1;
      const hasAttendance = attendanceIdSet.has(v.id);
      const opsNeeded = 1 + keysCount + (hasAttendance ? 1 : 0);

      if (currentGroup.length > 0 && currentOps + opsNeeded > MAX_OPS_PER_BATCH) {
        batches.push({ voters: currentGroup, attendanceCount: currentAttCount });
        currentGroup = [];
        currentOps = 0;
        currentAttCount = 0;
      }

      currentGroup.push(v);
      currentOps += opsNeeded;
      if (hasAttendance) currentAttCount += 1;
    });

    if (currentGroup.length > 0) {
      batches.push({ voters: currentGroup, attendanceCount: currentAttCount });
    }

    // 5. Jalankan tiap batch secara berurutan dengan jeda singkat agar UI tetap responsif
    const newlyDeleted: Voter[] = [];
    const newlyFailed: Array<{ voter: Voter; reason: string }> = [];
    let newlyDeletedAttendance = 0;
    let processed = 0;

    for (let idx = 0; idx < batches.length; idx++) {
      const group = batches[idx];
      setProgressStatusText(
        `Menghapus ${Math.min(processed + group.voters.length, listToDelete.length)} dari ${listToDelete.length} pemilih...`
      );

      try {
        const batch = writeBatch(db);
        group.voters.forEach((v) => {
          batch.delete(doc(db, 'voters', v.id));
          const keys = Array.from(lookupKeysByVoterId.get(v.id) || []);
          deleteVoterLookupsFromBatch(batch, keys);
          if (attendanceIdSet.has(v.id)) {
            batch.delete(doc(db, 'attendance', v.id));
          }
        });
        await batch.commit();

        newlyDeleted.push(...group.voters);
        newlyDeletedAttendance += group.attendanceCount;
      } catch (err) {
        const errMsg =
          err instanceof Error ? err.message : 'Gagal menghapus batch dari Firestore';
        group.voters.forEach((v) => {
          newlyFailed.push({ voter: v, reason: errMsg });
        });
      }

      processed += group.voters.length;
      setProgressProcessed(processed);
      await new Promise((r) => setTimeout(r, 15));
    }

    // 6. Catat hasil penghapusan ke koleksi auditLog
    const finalDeletedIds = newlyDeleted.map((v) => v.id);
    if (finalDeletedIds.length > 0) {
      onRemoveDeletedFromSelection(finalDeletedIds);
    }

    try {
      const logId = `del_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const safeName = (panitiaProfile.name || currentUser.displayName || 'Admin').slice(0, 120);
      const safeEmail = (panitiaProfile.email || currentUser.email || 'admin@spensata.sch.id').slice(0, 160);
      const summaryForLog = isRetryRun
        ? `[Ulangi Gagal] ${scopeSummaryText}`.slice(0, 300)
        : scopeSummaryText.slice(0, 300);

      await setDoc(doc(db, 'auditLog', logId), {
        action: 'bulk_delete_voters',
        adminUid: currentUser.uid,
        adminName: safeName,
        adminEmail: safeEmail,
        scopeSummary: summaryForLog,
        deletedCount: newlyDeleted.length,
        failedCount: newlyFailed.length,
        attendanceDeletedCount: newlyDeletedAttendance,
        electionOpenAtDelete: Boolean(settings.isElectionOpen),
        backupDownloaded: didBackup,
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      console.warn('Gagal mencatat riwayat penghapusan ke auditLog:', err);
    }

    if (isRetryRun) {
      setDeletedVoters((prev) => [...prev, ...newlyDeleted]);
      setAttendanceDeletedTotal((prev) => prev + newlyDeletedAttendance);
    } else {
      setDeletedVoters(newlyDeleted);
      setAttendanceDeletedTotal(newlyDeletedAttendance);
    }
    setFailedVoters(newlyFailed);
    setStep('result');
  };

  const handleStartDelete = async () => {
    if (!canExecuteDelete) return;
    setIsRetrying(false);
    await executeBatchDeletion(targetVoters, false, false);
  };

  const handleRetryFailed = async () => {
    if (failedVoters.length === 0 || isRetrying) return;
    setIsRetrying(true);
    await executeBatchDeletion(
      failedVoters.map((f) => f.voter),
      true,
      backupWasDownloaded
    );
    setIsRetrying(false);
  };

  const progressPercent =
    progressTotal > 0 ? Math.min(100, Math.round((progressProcessed / progressTotal) * 100)) : 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Hapus Data Pemilih Massal"
    >
      <div className="bg-[#1e293b] border border-slate-700 rounded-2xl max-w-3xl w-full max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header Modal */}
        <div className="px-6 py-4 bg-[#0f172a] border-b border-slate-700/80 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-500/35 flex items-center justify-center text-rose-400 shrink-0">
              <Trash2 className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-white">Hapus Data Pemilih Massal</h2>
              <p className="text-xs text-slate-400">
                Khusus Admin · Data suara anonim di kotak suara tetap aman tidak ikut terhapus
              </p>
            </div>
          </div>

          {step !== 'executing' && (
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              aria-label="Tutup dialog"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Konten Berdasarkan Langkah */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {step === 'filter' && (
            <>
              <div className="rounded-xl bg-blue-500/10 border border-blue-500/30 p-3.5 text-xs text-blue-200">
                Pilih salah satu cakupan penghapusan terlebih dahulu. Tidak ada pilihan default
                &quot;Semua&quot; untuk mencegah salah hapus.
              </div>

              {/* Opsi 1: Kategori */}
              <div
                className={`rounded-2xl border p-4 transition-colors ${
                  scopeMode === 'category'
                    ? 'bg-rose-500/5 border-rose-500/50'
                    : 'bg-[#0f172a] border-slate-700/80'
                }`}
              >
                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="radio"
                    name="delete-scope"
                    checked={scopeMode === 'category'}
                    onChange={() => setScopeMode('category')}
                    className="w-4 h-4 accent-rose-500"
                  />
                  <span className="text-sm font-bold text-white">Berdasarkan Kategori</span>
                </label>
                <div className="flex flex-wrap gap-2.5 mt-3 pl-6">
                  {(['siswa', 'guru', 'karyawan'] as VoterCategory[]).map((cat) => {
                    const active = scopeMode === 'category' && selectedCategories.includes(cat);
                    return (
                      <label
                        key={cat}
                        className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border text-xs font-semibold cursor-pointer ${
                          active
                            ? 'bg-rose-600/20 border-rose-500 text-rose-200'
                            : 'bg-[#1e293b] border-slate-700 text-slate-300 hover:text-white'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={selectedCategories.includes(cat)}
                          onChange={() => toggleCategory(cat)}
                          className="accent-rose-500"
                        />
                        <span>{getCategoryLabel(cat)}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Opsi 2: Kelas (Khusus Siswa) */}
              <div
                className={`rounded-2xl border p-4 transition-colors ${
                  scopeMode === 'class'
                    ? 'bg-rose-500/5 border-rose-500/50'
                    : 'bg-[#0f172a] border-slate-700/80'
                }`}
              >
                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="radio"
                    name="delete-scope"
                    checked={scopeMode === 'class'}
                    onChange={() => setScopeMode('class')}
                    className="w-4 h-4 accent-rose-500"
                  />
                  <span className="text-sm font-bold text-white">
                    Berdasarkan Kelas / Angkatan (Khusus Siswa)
                  </span>
                </label>

                <div className="mt-3 pl-6 space-y-3">
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                      Per Angkatan
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {(['7', '8', '9'] as const).map((grade) => {
                        const active = scopeMode === 'class' && selectedGrades.includes(grade);
                        return (
                          <label
                            key={grade}
                            className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-semibold cursor-pointer ${
                              active
                                ? 'bg-rose-600/20 border-rose-500 text-rose-200'
                                : 'bg-[#1e293b] border-slate-700 text-slate-300 hover:text-white'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={selectedGrades.includes(grade)}
                              onChange={() => toggleGrade(grade)}
                              className="accent-rose-500"
                            />
                            <span>Kelas {grade}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                      Atau Pilih Kelas Spesifik
                    </div>
                    {distinctStudentClasses.length === 0 ? (
                      <div className="text-xs text-slate-500 italic">
                        Belum ada data kelas siswa.
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-2 max-h-28 overflow-y-auto">
                        {distinctStudentClasses.map((cls) => {
                          const active = scopeMode === 'class' && selectedClasses.includes(cls);
                          return (
                            <label
                              key={cls}
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold cursor-pointer ${
                                active
                                  ? 'bg-rose-600/20 border-rose-500 text-rose-200'
                                  : 'bg-[#1e293b] border-slate-700 text-slate-300 hover:text-white'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={selectedClasses.includes(cls)}
                                onChange={() => toggleClass(cls)}
                                className="accent-rose-500"
                              />
                              <span>{cls}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Opsi 3: Jabatan (Khusus Non-Siswa) */}
              <div
                className={`rounded-2xl border p-4 transition-colors ${
                  scopeMode === 'role'
                    ? 'bg-rose-500/5 border-rose-500/50'
                    : 'bg-[#0f172a] border-slate-700/80'
                }`}
              >
                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="radio"
                    name="delete-scope"
                    checked={scopeMode === 'role'}
                    onChange={() => setScopeMode('role')}
                    className="w-4 h-4 accent-rose-500"
                  />
                  <span className="text-sm font-bold text-white">
                    Berdasarkan Jabatan (Khusus Non-Siswa)
                  </span>
                </label>

                <div className="flex flex-wrap gap-2.5 mt-3 pl-6">
                  {NON_STUDENT_ROLES.map((role) => {
                    const active = scopeMode === 'role' && selectedRoles.includes(role);
                    return (
                      <label
                        key={role}
                        className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border text-xs font-semibold cursor-pointer ${
                          active
                            ? 'bg-rose-600/20 border-rose-500 text-rose-200'
                            : 'bg-[#1e293b] border-slate-700 text-slate-300 hover:text-white'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={selectedRoles.includes(role)}
                          onChange={() => toggleRole(role)}
                          className="accent-rose-500"
                        />
                        <span>{role}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Opsi 4 & 5: Pemilih Terpilih & Hasil Pencarian */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label
                  className={`rounded-2xl border p-4 cursor-pointer transition-colors ${
                    scopeMode === 'selected'
                      ? 'bg-rose-500/5 border-rose-500/50'
                      : 'bg-[#0f172a] border-slate-700/80'
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <input
                      type="radio"
                      name="delete-scope"
                      checked={scopeMode === 'selected'}
                      onChange={() => setScopeMode('selected')}
                      className="w-4 h-4 accent-rose-500"
                    />
                    <span className="text-sm font-bold text-white">Pemilih Terpilih di Tabel</span>
                  </div>
                  <p className="text-xs text-slate-400 mt-1.5 pl-6">
                    {selectedTableVoters.length > 0
                      ? `${selectedTableVoters.length} baris sedang dicentang di tabel.`
                      : 'Belum ada baris yang dicentang pada tabel Data Pemilih.'}
                  </p>
                </label>

                <label
                  className={`rounded-2xl border p-4 cursor-pointer transition-colors ${
                    scopeMode === 'search-results'
                      ? 'bg-rose-500/5 border-rose-500/50'
                      : 'bg-[#0f172a] border-slate-700/80'
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <input
                      type="radio"
                      name="delete-scope"
                      checked={scopeMode === 'search-results'}
                      onChange={() => setScopeMode('search-results')}
                      className="w-4 h-4 accent-rose-500"
                    />
                    <span className="text-sm font-bold text-white">Hasil Pencarian Saat Ini</span>
                  </div>
                  <p className="text-xs text-slate-400 mt-1.5 pl-6">
                    {filteredVoters.length} pemilih tampil sesuai pencarian &amp; filter tabel.
                  </p>
                </label>
              </div>

              {/* Pratinjau Langsung Jumlah & 5 Nama Pertama */}
              <div className="rounded-2xl bg-[#0f172a] border border-slate-700 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-extrabold text-white">
                    {scopeMode === null ? (
                      <span className="text-slate-400 font-normal">
                        Pilih cakupan di atas untuk melihat jumlah pemilih
                      </span>
                    ) : (
                      <span className={targetVoters.length > 0 ? 'text-rose-400' : 'text-amber-300'}>
                        {targetVoters.length} pemilih akan dihapus
                      </span>
                    )}
                  </div>
                  {scopeMode !== null && targetVoters.length > 0 && (
                    <span className="text-xs text-slate-400">
                      {impactStats.checkedInCount} sudah hadir · {impactStats.votedCount} sudah memilih
                    </span>
                  )}
                </div>

                {scopeMode !== null && targetVoters.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Pratinjau {Math.min(5, targetVoters.length)} Nama Pertama:
                    </div>
                    <ul className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-[#1e293b]/50">
                      {targetVoters.slice(0, 5).map((v) => (
                        <li
                          key={v.id}
                          className="px-3 py-2 text-xs flex items-center justify-between gap-2"
                        >
                          <span className="font-semibold text-white truncate">{v.name}</span>
                          <span className="text-slate-400 shrink-0">
                            {v.category !== 'siswa' && v.nomorPemilih ? `No. ${v.nomorPemilih} · ` : ''}
                            {v.classOrRole} ({getCategoryLabel(v.category)})
                          </span>
                        </li>
                      ))}
                    </ul>
                    {targetVoters.length > 5 && (
                      <div className="text-[11px] text-slate-400">
                        ...dan {targetVoters.length - 5} pemilih lainnya.
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Opsi 6: Semua Pemilih (Paling Bawah, Terpisah dengan Peringatan Merah) */}
              <div className="pt-4 mt-2 border-t-2 border-rose-500/40">
                <label
                  className={`block rounded-2xl border-2 p-4 cursor-pointer transition-colors ${
                    scopeMode === 'all'
                      ? 'bg-rose-950/50 border-rose-500'
                      : 'bg-rose-950/20 border-rose-500/40 hover:border-rose-500/70'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <input
                      type="radio"
                      name="delete-scope"
                      checked={scopeMode === 'all'}
                      onChange={() => setScopeMode('all')}
                      className="w-4 h-4 accent-rose-500 mt-1 shrink-0"
                    />
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-sm font-extrabold text-rose-300">
                        <AlertOctagon className="w-4 h-4 text-rose-400 shrink-0" />
                        <span>Semua Pemilih ({voters.length} pemilih)</span>
                      </div>
                      <p className="text-xs text-rose-200/80">
                        PERINGATAN BERBAHAYA: Menghapus seluruh data pemilih terdaftar (siswa, guru,
                        dan tenaga kependidikan) beserta status daftar hadirnya.
                      </p>
                    </div>
                  </div>
                </label>
              </div>
            </>
          )}

          {step === 'confirm' && (
            <div className="space-y-4">
              {/* Peringatan pemilihan sedang dibuka */}
              {settings.isElectionOpen && (
                <div className="rounded-2xl bg-rose-600/20 border-2 border-rose-500 p-4 space-y-3">
                  <div className="flex items-start gap-3">
                    <ShieldAlert className="w-6 h-6 text-rose-400 shrink-0 mt-0.5" />
                    <div>
                      <div className="text-sm font-extrabold text-rose-200">
                        PERHATIAN: PEMILIHAN SEDANG DIBUKA!
                      </div>
                      <p className="text-xs text-rose-100/90 mt-1">
                        Menghapus data pemilih saat pemilihan berlangsung dapat mengganggu pemilih
                        yang sedang antre di meja registrasi maupun bilik suara.
                      </p>
                    </div>
                  </div>

                  <label className="flex items-start gap-2.5 pl-9 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={acknowledgeOpenElection}
                      onChange={(e) => setAcknowledgeOpenElection(e.target.checked)}
                      className="w-4 h-4 accent-rose-500 mt-0.5 shrink-0"
                    />
                    <span className="text-xs font-bold text-rose-100">
                      Saya memahami pemilihan sedang berlangsung dan tetap ingin menghapus data
                      pemilih terpilih.
                    </span>
                  </label>
                </div>
              )}

              {/* Ringkasan Dampak */}
              <div className="rounded-2xl bg-[#0f172a] border border-slate-700 p-5 space-y-3">
                <h3 className="text-sm font-extrabold text-white">Ringkasan Penghapusan</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="rounded-xl bg-[#1e293b] p-3">
                    <div className="text-slate-400">Cakupan</div>
                    <div className="font-bold text-white mt-0.5">{scopeSummaryText}</div>
                  </div>
                  <div className="rounded-xl bg-[#1e293b] p-3">
                    <div className="text-slate-400">Jumlah Pemilih Dihapus</div>
                    <div className="font-extrabold text-rose-400 text-base mt-0.5">
                      {targetVoters.length} pemilih
                    </div>
                  </div>
                </div>

                <div className="rounded-xl bg-amber-500/10 border border-amber-500/35 p-3.5 text-xs text-amber-200 space-y-1">
                  <div className="font-bold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>
                      Dampak data: {impactStats.checkedInCount} sudah hadir, {impactStats.votedCount}{' '}
                      sudah memilih
                    </span>
                  </div>
                  <p className="text-amber-100/85">
                    Catatan daftar hadir dan status memilih (<code>hasVoted</code>) milik pemilih
                    yang dihapus akan ikut terhapus permanen.{' '}
                    <strong>Suara anonim di kotak suara tetap utuh dan tidak ikut dihapus.</strong>{' '}
                    Nomor Pemilih yang pernah terpakai tidak akan dipakai ulang secara otomatis.
                  </p>
                </div>
              </div>

              {/* Backup CSV Otomatis */}
              <label className="flex items-start gap-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/35 p-4 cursor-pointer">
                <input
                  type="checkbox"
                  checked={downloadBackup}
                  onChange={(e) => setDownloadBackup(e.target.checked)}
                  className="w-4 h-4 accent-emerald-500 mt-0.5 shrink-0"
                />
                <div className="text-xs space-y-0.5">
                  <div className="font-bold text-emerald-200 flex items-center gap-1.5">
                    <Download className="w-3.5 h-3.5" />
                    <span>Unduh backup CSV otomatis sebelum menghapus (Disarankan)</span>
                  </div>
                  <p className="text-emerald-100/80">
                    File CSV berisi data pemilih yang akan dihapus dalam format persis seperti
                    Impor CSV (<code>nomor_pemilih, nip_nik, nama, jabatan, kategori</code>) agar
                    mudah dipulihkan bila diperlukan.
                  </p>
                </div>
              </label>

              {/* Input Ketik Kata Kunci Konfirmasi */}
              <div className="rounded-2xl bg-[#0f172a] border border-rose-500/40 p-4 space-y-2.5">
                <label className="block text-xs font-bold text-slate-200">
                  Ketik <code className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 font-mono-num">{expectedKeyword}</code> untuk melanjutkan penghapusan permanen:
                </label>
                <input
                  type="text"
                  value={confirmPhrase}
                  onChange={(e) => setConfirmPhrase(e.target.value)}
                  placeholder={`Ketik ${expectedKeyword}`}
                  autoFocus
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#1e293b] border border-slate-600 focus:border-rose-500 text-white font-mono-num text-sm outline-none"
                />
              </div>
            </div>
          )}

          {step === 'executing' && (
            <div className="py-10 space-y-5 text-center">
              <div className="w-12 h-12 border-4 border-rose-500 border-t-transparent rounded-full animate-spin mx-auto" />
              <div className="space-y-1">
                <div className="text-base font-extrabold text-white">{progressStatusText}</div>
                <div className="text-xs text-slate-400 font-mono-num">
                  {progressProcessed} / {progressTotal} pemilih ({progressPercent}%)
                </div>
              </div>
              <div className="max-w-md mx-auto w-full h-3 rounded-full bg-[#0f172a] border border-slate-700 overflow-hidden">
                <div
                  className="h-full bg-rose-500 transition-all duration-200"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>
          )}

          {step === 'result' && (
            <div className="space-y-4">
              <div className="rounded-2xl bg-[#0f172a] border border-slate-700 p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-300 space-y-0.5">
                  <div>
                    <span className="text-slate-400">Cakupan:</span>{' '}
                    <strong className="text-white">{scopeSummaryText}</strong>
                  </div>
                  <div>
                    <span className="text-slate-400">Daftar hadir ikut terhapus:</span>{' '}
                    <strong className="text-white font-mono-num">{attendanceDeletedTotal}</strong>{' '}
                    catatan
                    {backupWasDownloaded && (
                      <span className="ml-2 text-emerald-400 font-semibold">
                        · Backup CSV telah diunduh
                      </span>
                    )}
                  </div>
                </div>

                {failedVoters.length > 0 && (
                  <button
                    type="button"
                    disabled={isRetrying}
                    onClick={() => void handleRetryFailed()}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Coba lagi untuk sisanya ({failedVoters.length})</span>
                  </button>
                )}
              </div>

              {/* Tampilan Hasil 2 Kolom: Dihapus vs Tidak terhapus (gagal) */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-2xl bg-emerald-500/5 border border-emerald-500/35 overflow-hidden flex flex-col max-h-72">
                  <div className="px-4 py-3 bg-emerald-500/15 border-b border-emerald-500/30 flex items-center justify-between">
                    <span className="text-xs font-extrabold text-emerald-300 flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4" />
                      Dihapus
                    </span>
                    <span className="text-xs font-mono-num font-bold text-emerald-200">
                      {deletedVoters.length}
                    </span>
                  </div>
                  <div className="flex-1 overflow-y-auto divide-y divide-slate-800/70 p-2">
                    {deletedVoters.length === 0 ? (
                      <div className="p-4 text-center text-xs text-slate-500">
                        Tidak ada pemilih yang dihapus.
                      </div>
                    ) : (
                      deletedVoters.map((v) => (
                        <div key={v.id} className="px-2.5 py-2 text-xs flex justify-between gap-2">
                          <span className="text-white font-medium truncate">{v.name}</span>
                          <span className="text-slate-400 shrink-0 font-mono-num">
                            {v.nomorPemilih || v.voterNumber}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="rounded-2xl bg-rose-500/5 border border-rose-500/35 overflow-hidden flex flex-col max-h-72">
                  <div className="px-4 py-3 bg-rose-500/15 border-b border-rose-500/30 flex items-center justify-between">
                    <span className="text-xs font-extrabold text-rose-300 flex items-center gap-1.5">
                      <XCircle className="w-4 h-4" />
                      Tidak terhapus (gagal)
                    </span>
                    <span className="text-xs font-mono-num font-bold text-rose-200">
                      {failedVoters.length}
                    </span>
                  </div>
                  <div className="flex-1 overflow-y-auto divide-y divide-slate-800/70 p-2">
                    {failedVoters.length === 0 ? (
                      <div className="p-4 text-center text-xs text-emerald-300/80">
                        Semua data terpilih berhasil dihapus tanpa kendala.
                      </div>
                    ) : (
                      failedVoters.map(({ voter, reason }) => (
                        <div key={voter.id} className="px-2.5 py-2 text-xs space-y-0.5">
                          <div className="flex justify-between gap-2">
                            <span className="text-white font-medium truncate">{voter.name}</span>
                            <span className="text-slate-400 shrink-0 font-mono-num">
                              {voter.nomorPemilih || voter.voterNumber}
                            </span>
                          </div>
                          <div className="text-[11px] text-rose-300 truncate">{reason}</div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Aksi */}
        {step !== 'executing' && (
          <div className="px-6 py-4 bg-[#0f172a] border-t border-slate-700/80 flex flex-wrap items-center justify-between gap-3">
            {step === 'filter' && (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={!canProceedToConfirm}
                  onClick={() => {
                    setConfirmPhrase('');
                    setAcknowledgeOpenElection(false);
                    setStep('confirm');
                  }}
                  className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold cursor-pointer"
                >
                  Lanjutkan ke Konfirmasi ({targetVoters.length})
                </button>
              </>
            )}

            {step === 'confirm' && (
              <>
                <button
                  type="button"
                  onClick={() => setStep('filter')}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold cursor-pointer"
                >
                  Kembali Pilih Filter
                </button>
                <button
                  type="button"
                  disabled={!canExecuteDelete}
                  onClick={() => void handleStartDelete()}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Hapus Permanen Sekarang ({targetVoters.length})</span>
                </button>
              </>
            )}

            {step === 'result' && (
              <div className="w-full flex justify-end">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold cursor-pointer"
                >
                  Selesai &amp; Tutup
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
