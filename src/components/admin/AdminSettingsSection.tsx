import React, { useEffect, useMemo, useRef, useState } from 'react';
import { EmailAuthProvider, reauthenticateWithCredential, updatePassword, User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Download,
  History,
  KeyRound,
  RotateCcw,
  Save,
  ShieldAlert,
  Trash2,
  Wrench,
} from 'lucide-react';
import { DUMMY_CANDIDATES, DUMMY_VOTERS, resetDummyData } from '../../data/seedData';
import { auth, db, handleFirestoreError, OperationType } from '../../firebase';
import {
  AttendanceRecord,
  AuditLogEntry,
  Candidate,
  DEFAULT_SETTINGS,
  ElectionSettings,
  PanitiaUser,
  TpsEnforcementMode,
  VoteBallot,
  Voter,
} from '../../types';
import {
  AttendanceExportRow,
  exportAttendanceToCsv,
  exportElectionResultsCsv,
} from '../../utils/qrUtils';
import {
  formatTimestampId,
  isValidFirestoreTimestamp,
  timestampToMillis,
} from '../../utils/timestamp';
import {
  buildSettingsWritePayload,
  getEffectiveTpsList,
  normalizeTpsList,
} from '../../utils/tpsUtils';
import { mapVoterDoc } from '../../utils/voterLookup';
import { DriveImage } from '../DriveImage';

interface AdminSettingsSectionProps {
  settings: ElectionSettings;
  isSuperAdmin?: boolean;
  candidates?: Candidate[];
  voters?: Voter[];
  votes?: VoteBallot[];
  attendance?: AttendanceRecord[];
  currentUser?: User | null;
  panitiaProfile?: PanitiaUser | null;
}

function formatBackupStamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours()
  )}${pad(date.getMinutes())}`;
}

/**
 * Halaman Pengaturan Admin:
 * - Timer sesi bilik (detik memilih & reset setelah submit) yang berlaku realtime di semua perangkat
 * - Toggle Mode Petugas & Tampilkan hasil ke publik
 * - Input Link Logo Sekolah (Google Drive) + pratinjau
 * - Reset data uji coba (5 siswa, 1 kepala sekolah, 2 guru, 1 tenaga kependidikan, 2 paslon per organisasi)
 * - Reset Hasil Pemilihan Ketua & Wakil (hapus suara, reset status memilih, kosongkan daftar hadir + cadangan CSV)
 * - Alat pemulihan timestamp dokumen rusak khusus Admin Utama
 * - Riwayat penghapusan data pemilih & reset hasil pemilihan (Audit Log khusus Admin)
 * - Petunjuk setup Firebase & contoh aturan keamanan Firestore
 */
export const AdminSettingsSection: React.FC<AdminSettingsSectionProps> = ({
  settings,
  isSuperAdmin = false,
  candidates = [],
  voters = [],
  votes = [],
  attendance = [],
  currentUser = null,
  panitiaProfile = null,
}) => {
  const [schoolName, setSchoolName] = useState(
    settings?.schoolName || DEFAULT_SETTINGS.schoolName
  );
  const [schoolLogoUrl, setSchoolLogoUrl] = useState(
    settings?.schoolLogoUrl ?? DEFAULT_SETTINGS.schoolLogoUrl
  );
  const [voteTimeoutSeconds, setVoteTimeoutSeconds] = useState(
    typeof settings?.voteTimeoutSeconds === 'number'
      ? settings.voteTimeoutSeconds
      : DEFAULT_SETTINGS.voteTimeoutSeconds
  );
  const [resetAfterSubmitSeconds, setResetAfterSubmitSeconds] = useState(
    typeof settings?.resetAfterSubmitSeconds === 'number'
      ? settings.resetAfterSubmitSeconds
      : DEFAULT_SETTINGS.resetAfterSubmitSeconds
  );
  const [officerMode, setOfficerMode] = useState(
    typeof settings?.officerMode === 'boolean'
      ? settings.officerMode
      : DEFAULT_SETTINGS.officerMode
  );
  const [showPublicResults, setShowPublicResults] = useState(
    typeof settings?.showPublicResults === 'boolean'
      ? settings.showPublicResults
      : DEFAULT_SETTINGS.showPublicResults
  );
  const [announcement, setAnnouncement] = useState(
    settings?.announcement ?? DEFAULT_SETTINGS.announcement
  );
  const [requireAttendanceBeforeVote, setRequireAttendanceBeforeVote] = useState(
    typeof settings?.requireAttendanceBeforeVote === 'boolean'
      ? settings.requireAttendanceBeforeVote
      : DEFAULT_SETTINGS.requireAttendanceBeforeVote
  );
  const [attendanceResultSeconds, setAttendanceResultSeconds] = useState(
    typeof settings?.attendanceResultSeconds === 'number'
      ? settings.attendanceResultSeconds
      : DEFAULT_SETTINGS.attendanceResultSeconds
  );
  const [attendanceSoundEnabled, setAttendanceSoundEnabled] = useState(
    typeof settings?.attendanceSoundEnabled === 'boolean'
      ? settings.attendanceSoundEnabled
      : DEFAULT_SETTINGS.attendanceSoundEnabled
  );
  const [tpsEnforcementMode, setTpsEnforcementMode] = useState<TpsEnforcementMode>(
    settings?.tpsEnforcementMode === 'strict' ? 'strict' : 'warning'
  );
  const [tpsMinVotesDisplay, setTpsMinVotesDisplay] = useState<number>(
    typeof settings?.tpsMinVotesDisplay === 'number'
      ? settings.tpsMinVotesDisplay
      : DEFAULT_SETTINGS.tpsMinVotesDisplay ?? 20
  );

  const [logoStatus, setLogoStatus] = useState<'empty' | 'loaded' | 'error'>(
    (settings?.schoolLogoUrl || '').trim() ? 'loaded' : 'empty'
  );
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  // Reset Hasil Pemilihan Ketua & Wakil (khusus admin utama)
  const [showResetResultsConfirm, setShowResetResultsConfirm] = useState(false);
  const [resetResultsPhrase, setResetResultsPhrase] = useState('');
  const [resettingResults, setResettingResults] = useState(false);
  const [resetResultsError, setResetResultsError] = useState<string | null>(null);
  const [resetResultsSuccess, setResetResultsSuccess] = useState<string | null>(null);
  const resetResultsLockRef = useRef(false);

  const votedCount = useMemo(
    () => voters.filter((v) => v.hasVoted).length,
    [voters]
  );

  // Alat pemulihan timestamp dokumen rusak (sekali jalan khusus admin utama)
  const [repairingTimestamps, setRepairingTimestamps] = useState(false);
  const [repairMessage, setRepairMessage] = useState<string | null>(null);

  // Ubah password manual oleh panitia/admin yang sedang login (tidak pernah otomatis)
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [pwdSaving, setPwdSaving] = useState(false);
  const [pwdFeedback, setPwdFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);

  useEffect(() => {
    if (!isSuperAdmin) return;
    const auditQuery = query(
      collection(db, 'auditLog'),
      where('action', 'in', ['bulk_delete_voters', 'delete_voter', 'reset_votes'])
    );
    const unsub = onSnapshot(
      auditQuery,
      (snap) => {
        const items: AuditLogEntry[] = [];
        snap.docs.forEach((d) => {
          try {
            const data = d.data({ serverTimestamps: 'estimate' });
            const action: AuditLogEntry['action'] =
              data.action === 'delete_voter'
                ? 'delete_voter'
                : data.action === 'reset_votes'
                ? 'reset_votes'
                : 'bulk_delete_voters';
            items.push({
              id: d.id,
              action,
              adminUid: String(data.adminUid || ''),
              adminName: String(data.adminName || ''),
              adminEmail: String(data.adminEmail || ''),
              scopeSummary: String(data.scopeSummary || ''),
              deletedCount: Number(data.deletedCount || 0),
              failedCount: Number(data.failedCount || 0),
              attendanceDeletedCount: Number(data.attendanceDeletedCount || 0),
              electionOpenAtDelete: Boolean(data.electionOpenAtDelete),
              backupDownloaded: Boolean(data.backupDownloaded),
              createdAt: data.createdAt ?? null,
            });
          } catch (docErr) {
            console.warn(`Melewati dokumen auditLog ${d.id} yang tidak valid:`, docErr);
          }
        });
        items.sort(
          (a, b) => timestampToMillis(b.createdAt) - timestampToMillis(a.createdAt)
        );
        setAuditLogs(items.slice(0, 10));
      },
      (err) => {
        console.warn('Gagal memuat auditLog:', err);
      }
    );
    return () => unsub();
  }, [isSuperAdmin]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveMessage(null);

    const safeVoteTimeout = Math.min(600, Math.max(15, Math.trunc(voteTimeoutSeconds || 90)));
    const safeResetSec = Math.min(60, Math.max(1, Math.trunc(resetAfterSubmitSeconds || 3)));
    const safeAttendanceResultSec = Math.min(
      30,
      Math.max(2, Math.trunc(attendanceResultSeconds || 4))
    );
    const safeMinVotes = Math.min(
      1000,
      Math.max(0, Math.trunc(Number.isFinite(tpsMinVotesDisplay) ? tpsMinVotesDisplay : 20))
    );

    try {
      await setDoc(
        doc(db, 'settings', 'election'),
        buildSettingsWritePayload(settings, {
          schoolName: (schoolName.trim() || 'SMP Negeri 1 Tambak').slice(0, 120),
          schoolLogoUrl: schoolLogoUrl.trim().slice(0, 500),
          voteTimeoutSeconds: safeVoteTimeout,
          resetAfterSubmitSeconds: safeResetSec,
          officerMode,
          showPublicResults,
          announcement: announcement.trim().slice(0, 300),
          requireAttendanceBeforeVote,
          attendanceResultSeconds: safeAttendanceResultSec,
          attendanceSoundEnabled,
          tpsEnforcementMode,
          tpsMinVotesDisplay: safeMinVotes,
        })
      );
      setSaveMessage('Pengaturan tersimpan dan langsung berlaku realtime di semua perangkat.');
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'settings/election');
    } finally {
      setSaving(false);
    }
  };

  const handleRepairCorruptedTimestamps = async () => {
    if (!isSuperAdmin || repairingTimestamps) return;
    setRepairingTimestamps(true);
    setRepairMessage(null);
    let fixedCount = 0;

    try {
      // 1. Periksa settings/election tanpa menghapus/mengubah pengaturan aktif
      const settingsSnap = await getDoc(doc(db, 'settings', 'election'));
      if (settingsSnap.exists()) {
        const sData = settingsSnap.data({ serverTimestamps: 'estimate' });
        if (!isValidFirestoreTimestamp(sData?.updatedAt)) {
          await setDoc(doc(db, 'settings', 'election'), {
            schoolName: (String(sData?.schoolName || DEFAULT_SETTINGS.schoolName)).slice(0, 120),
            schoolLogoUrl: String(sData?.schoolLogoUrl || '').slice(0, 500),
            isElectionOpen: Boolean(sData?.isElectionOpen),
            voteTimeoutSeconds:
              typeof sData?.voteTimeoutSeconds === 'number'
                ? Math.min(600, Math.max(15, Math.trunc(sData.voteTimeoutSeconds)))
                : DEFAULT_SETTINGS.voteTimeoutSeconds,
            resetAfterSubmitSeconds:
              typeof sData?.resetAfterSubmitSeconds === 'number'
                ? Math.min(60, Math.max(1, Math.trunc(sData.resetAfterSubmitSeconds)))
                : DEFAULT_SETTINGS.resetAfterSubmitSeconds,
            officerMode: Boolean(sData?.officerMode),
            showPublicResults: Boolean(sData?.showPublicResults),
            announcement: String(sData?.announcement || '').slice(0, 300),
            requireAttendanceBeforeVote:
              typeof sData?.requireAttendanceBeforeVote === 'boolean'
                ? sData.requireAttendanceBeforeVote
                : DEFAULT_SETTINGS.requireAttendanceBeforeVote,
            attendanceResultSeconds:
              typeof sData?.attendanceResultSeconds === 'number'
                ? Math.min(30, Math.max(2, Math.trunc(sData.attendanceResultSeconds)))
                : DEFAULT_SETTINGS.attendanceResultSeconds,
            attendanceSoundEnabled:
              typeof sData?.attendanceSoundEnabled === 'boolean'
                ? sData.attendanceSoundEnabled
                : DEFAULT_SETTINGS.attendanceSoundEnabled,
            lastNomorPemilih:
              typeof sData?.lastNomorPemilih === 'number' ? sData.lastNomorPemilih : 0,
            tpsList: normalizeTpsList(sData?.tpsList),
            tpsEnforcementMode:
              sData?.tpsEnforcementMode === 'strict' ? 'strict' : 'warning',
            tpsMinVotesDisplay:
              typeof sData?.tpsMinVotesDisplay === 'number'
                ? Math.min(1000, Math.max(0, Math.trunc(sData.tpsMinVotesDisplay)))
                : DEFAULT_SETTINGS.tpsMinVotesDisplay ?? 20,
            updatedAt: serverTimestamp(),
          });
          fixedCount += 1;
        }
      }

      // 2. Periksa voters, candidates, dan panitia bila updatedAt kosong/rusak (tanpa menghapus data)
      const [votersSnap, candidatesSnap, panitiaSnap] = await Promise.all([
        getDocs(query(collection(db, 'voters'), where('category', 'in', ['siswa', 'guru', 'karyawan']))),
        getDocs(query(collection(db, 'candidates'), where('org', 'in', ['OSIS', 'PRAMUKA', 'PMR']))),
        getDocs(query(collection(db, 'panitia'), where('role', 'in', ['admin', 'panitia']))),
      ]);

      for (const d of votersSnap.docs) {
        const data = d.data({ serverTimestamps: 'estimate' });
        if (!isValidFirestoreTimestamp(data?.updatedAt)) {
          await updateDoc(doc(db, 'voters', d.id), { updatedAt: serverTimestamp() });
          fixedCount += 1;
        }
      }

      for (const d of candidatesSnap.docs) {
        const data = d.data({ serverTimestamps: 'estimate' });
        if (!isValidFirestoreTimestamp(data?.updatedAt)) {
          await updateDoc(doc(db, 'candidates', d.id), { updatedAt: serverTimestamp() });
          fixedCount += 1;
        }
      }

      for (const d of panitiaSnap.docs) {
        const data = d.data({ serverTimestamps: 'estimate' });
        if (!isValidFirestoreTimestamp(data?.updatedAt)) {
          await updateDoc(doc(db, 'panitia', d.id), { updatedAt: serverTimestamp() });
          fixedCount += 1;
        }
      }

      setRepairMessage(
        fixedCount > 0
          ? `Berhasil memulihkan ${fixedCount} dokumen yang memiliki field timestamp kosong/rusak.`
          : 'Pemeriksaan selesai: seluruh dokumen sudah memiliki timestamp yang valid.'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setRepairMessage(`Pemeriksaan/perbaikan timestamp sebagian tertunda: ${msg}`);
    } finally {
      setRepairingTimestamps(false);
    }
  };

  const formatResetError = (err: unknown): string => {
    const raw = err instanceof Error ? err.message : String(err);
    const opLabels: Record<string, string> = {
      list: 'membaca daftar dokumen',
      get: 'mengambil dokumen',
      create: 'membuat dokumen',
      update: 'memperbarui dokumen',
      delete: 'menghapus dokumen',
      write: 'menyimpan data',
    };
    try {
      const parsed = JSON.parse(raw) as {
        error?: string;
        operationType?: string;
        path?: string | null;
      };
      if (parsed && typeof parsed.error === 'string') {
        const opText = parsed.operationType
          ? opLabels[parsed.operationType] || parsed.operationType
          : 'memproses data';
        const pathText = parsed.path ? ` pada "${parsed.path}"` : '';
        const isPermission =
          parsed.error.toLowerCase().includes('permission') ||
          parsed.error.toLowerCase().includes('insufficient');
        const hint = isPermission
          ? ' Pastikan akun memiliki peran Admin Utama dan aturan Firestore terbaru sudah dipublikasikan.'
          : '';
        return `Reset gagal saat ${opText}${pathText}: ${parsed.error}.${hint}`;
      }
    } catch {
      // Bukan JSON terstruktur dari handleFirestoreError
    }
    return `Reset gagal: ${raw}`;
  };

  const handleResetDummy = async () => {
    setSaveMessage(null);
    setResetError(null);

    if (!isSuperAdmin) {
      setResetError('Reset gagal: Hanya admin utama yang dapat mereset data uji coba.');
      return;
    }

    setResetting(true);
    try {
      await resetDummyData(true, schoolLogoUrl.trim(), settings.isElectionOpen);
      setConfirmReset(false);
      setSaveMessage(
        `Data uji coba berhasil direset (${DUMMY_VOTERS.length} pemilih dan ${DUMMY_CANDIDATES.length} paslon).`
      );
    } catch (err) {
      setResetError(formatResetError(err));
    } finally {
      setResetting(false);
    }
  };

  const handleResetElectionResults = async () => {
    if (resetResultsLockRef.current || resettingResults) return;
    setResetResultsError(null);
    setResetResultsSuccess(null);

    if (!isSuperAdmin) {
      setResetResultsError('Hanya admin utama yang dapat mereset hasil pemilihan.');
      return;
    }

    if (resetResultsPhrase.trim() !== 'RESET') {
      setResetResultsError('Ketik kata RESET dengan huruf besar terlebih dahulu untuk konfirmasi.');
      return;
    }

    const activeUser = currentUser || auth.currentUser;
    if (!activeUser) {
      setResetResultsError('Sesi login tidak ditemukan. Silakan masuk ulang sebagai Admin Utama.');
      return;
    }

    resetResultsLockRef.current = true;
    setResettingResults(true);

    let deletedVotesCount = 0;
    let resetVotersCount = 0;
    let deletedAttendanceCount = 0;
    let currentStep = 'mengambil data terbaru dari Firestore';

    try {
      const [votesSnap, votersSnap, attendanceSnap] = await Promise.all([
        getDocs(query(collection(db, 'votes'), where('electionScope', '==', 'smpn1tambak'))),
        getDocs(query(collection(db, 'voters'), where('category', 'in', ['siswa', 'guru', 'karyawan']))),
        getDocs(query(collection(db, 'attendance'), where('category', 'in', ['siswa', 'guru', 'karyawan']))),
      ]);

      // (a) Unduh dua file cadangan CSV otomatis sebelum menghapus apa pun
      currentStep = 'mengunduh cadangan CSV';
      try {
        const stamp = formatBackupStamp(new Date());

        const freshVotes = votesSnap.docs.map((d) => {
          const data = d.data({ serverTimestamps: 'estimate' });
          return {
            osisCandidateId: String(data.osisCandidateId || ''),
            pramukaCandidateId: String(data.pramukaCandidateId || ''),
            pmrCandidateId: String(data.pmrCandidateId || ''),
          };
        });

        const voterMap = new Map<string, Voter>();
        votersSnap.docs.forEach((d) => {
          const v = mapVoterDoc(d.id, d.data({ serverTimestamps: 'estimate' }));
          voterMap.set(v.id, v);
        });

        const freshAttendanceRows: AttendanceExportRow[] = attendanceSnap.docs.map((d) => {
          const data = d.data({ serverTimestamps: 'estimate' });
          const rec: AttendanceRecord = {
            id: d.id,
            voterNumber: String(data.voterNumber || d.id),
            name: String(data.name || ''),
            classOrRole: String(data.classOrRole || ''),
            category:
              data.category === 'guru' || data.category === 'karyawan'
                ? data.category
                : 'siswa',
            tpsId: typeof data.tpsId === 'string' ? data.tpsId : '',
            assignedTpsId: typeof data.assignedTpsId === 'string' ? data.assignedTpsId : '',
            isDifferentTps: Boolean(data.isDifferentTps),
            checkedInAt: data.checkedInAt,
            checkedInBy: String(data.checkedInBy || ''),
            method: data.method === 'qr' ? 'qr' : 'manual',
          };
          const matchedVoter: Voter = voterMap.get(d.id) || {
            id: d.id,
            voterNumber: rec.voterNumber,
            name: rec.name,
            classOrRole: rec.classOrRole,
            category: rec.category,
            hasVoted: false,
            votedAt: null,
          };
          return { voter: matchedVoter, attendance: rec };
        });

        exportElectionResultsCsv(
          candidates,
          freshVotes,
          `cadangan-hasil-pemilihan-${stamp}.csv`
        );
        await new Promise((r) => setTimeout(r, 250));
        exportAttendanceToCsv(
          freshAttendanceRows,
          `cadangan-daftar-hadir-${stamp}.csv`,
          getEffectiveTpsList(settings)
        );
      } catch (backupErr) {
        const msg = backupErr instanceof Error ? backupErr.message : String(backupErr);
        throw new Error(`Unduhan cadangan CSV gagal (${msg}). Reset dibatalkan demi keamanan data.`);
      }

      // (b) Hapus semua dokumen di koleksi votes
      currentStep = 'menghapus dokumen suara (votes)';
      const voteRefs = votesSnap.docs.map((d) => d.ref);
      for (let i = 0; i < voteRefs.length; i += 400) {
        const chunk = voteRefs.slice(i, i + 400);
        const batch = writeBatch(db);
        chunk.forEach((ref) => batch.delete(ref));
        await batch.commit();
        deletedVotesCount += chunk.length;
      }

      // (c) Kembalikan status pemilih hasVoted === true -> false
      currentStep = 'mengembalikan status pemilih (voters)';
      const votedVoterRefs = votersSnap.docs
        .filter((d) => Boolean(d.data({ serverTimestamps: 'estimate' }).hasVoted))
        .map((d) => d.ref);
      for (let i = 0; i < votedVoterRefs.length; i += 400) {
        const chunk = votedVoterRefs.slice(i, i + 400);
        const batch = writeBatch(db);
        chunk.forEach((ref) =>
          batch.update(ref, {
            hasVoted: false,
            votedAt: null,
            updatedAt: serverTimestamp(),
          })
        );
        await batch.commit();
        resetVotersCount += chunk.length;
      }

      // (d) Hapus semua dokumen di koleksi attendance
      currentStep = 'mengosongkan daftar hadir (attendance)';
      const attendanceRefs = attendanceSnap.docs.map((d) => d.ref);
      for (let i = 0; i < attendanceRefs.length; i += 400) {
        const chunk = attendanceRefs.slice(i, i + 400);
        const batch = writeBatch(db);
        chunk.forEach((ref) => batch.delete(ref));
        await batch.commit();
        deletedAttendanceCount += chunk.length;
      }

      // Catat ke koleksi auditLog dengan action 'reset_votes'
      let auditWarning = '';
      try {
        const logId = `rst_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const safeName = (
          panitiaProfile?.name ||
          activeUser.displayName ||
          'Admin'
        ).slice(0, 120);
        const safeEmail = (
          panitiaProfile?.email ||
          activeUser.email ||
          'admin@spensata.sch.id'
        ).slice(0, 160);
        const scopeSummary =
          `Reset hasil pemilihan: ${deletedVotesCount} suara dihapus, ${resetVotersCount} pemilih dikembalikan ke belum memilih, ${deletedAttendanceCount} data kehadiran dihapus`.slice(
            0,
            300
          );

        await setDoc(doc(db, 'auditLog', logId), {
          action: 'reset_votes',
          adminUid: activeUser.uid,
          adminName: safeName,
          adminEmail: safeEmail,
          scopeSummary,
          deletedCount: deletedVotesCount,
          failedCount: 0,
          attendanceDeletedCount: deletedAttendanceCount,
          electionOpenAtDelete: Boolean(settings.isElectionOpen),
          backupDownloaded: true,
          createdAt: serverTimestamp(),
        });
      } catch (auditErr) {
        const auditMsg =
          auditErr instanceof Error ? auditErr.message : String(auditErr);
        auditWarning = ` (Catatan: gagal menyimpan riwayat ke auditLog — ${auditMsg})`;
      }

      setShowResetResultsConfirm(false);
      setResetResultsPhrase('');
      setResetResultsSuccess(
        `Reset selesai. ${deletedVotesCount} suara dihapus, ${resetVotersCount} pemilih kembali berstatus belum memilih, dan ${deletedAttendanceCount} data kehadiran dihapus.${auditWarning}`
      );
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      setResetResultsError(
        `Reset hasil pemilihan gagal saat ${currentStep}: ${detail}. Progres yang sudah diproses: ${deletedVotesCount} suara dihapus, ${resetVotersCount} pemilih direset, ${deletedAttendanceCount} data kehadiran dihapus.`
      );
    } finally {
      resetResultsLockRef.current = false;
      setResettingResults(false);
    }
  };

  const handleManualChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdFeedback(null);

    const currentUser = auth.currentUser;
    if (!currentUser || !currentUser.email) {
      setPwdFeedback({
        type: 'error',
        message: 'Sesi login tidak ditemukan. Silakan masuk ulang.',
      });
      return;
    }

    if (!currentPassword) {
      setPwdFeedback({
        type: 'error',
        message: 'Masukkan password saat ini terlebih dahulu.',
      });
      return;
    }
    if (newPassword.length < 6) {
      setPwdFeedback({
        type: 'error',
        message: 'Password baru minimal harus 6 karakter.',
      });
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPwdFeedback({
        type: 'error',
        message: 'Konfirmasi password baru tidak cocok.',
      });
      return;
    }

    setPwdSaving(true);
    try {
      const credential = EmailAuthProvider.credential(
        currentUser.email,
        currentPassword
      );
      await reauthenticateWithCredential(currentUser, credential);
      await updatePassword(currentUser, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setPwdFeedback({
        type: 'success',
        message: 'Password akun Anda berhasil diperbarui.',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (
        msg.includes('wrong-password') ||
        msg.includes('invalid-credential')
      ) {
        setPwdFeedback({
          type: 'error',
          message: 'Password saat ini salah.',
        });
      } else if (msg.includes('requires-recent-login')) {
        setPwdFeedback({
          type: 'error',
          message: 'Silakan logout lalu masuk ulang sebelum mengganti password.',
        });
      } else {
        setPwdFeedback({
          type: 'error',
          message: `Gagal memperbarui password: ${msg}`,
        });
      }
    } finally {
      setPwdSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleSaveSettings}
        className="bg-[#1e293b] border border-slate-700/80 rounded-2xl p-6 space-y-6"
      >
        <div>
          <h2 className="text-lg font-bold text-white">Pengaturan Bilik &amp; Pemilihan</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Setiap perubahan disimpan ke Firestore dan otomatis aktif di semua perangkat tanpa deploy ulang.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              Nama Sekolah
            </label>
            <input
              type="text"
              value={schoolName}
              onChange={(e) => setSchoolName(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 text-white text-sm outline-none focus:border-blue-500"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              Pengumuman Bilik &amp; Dashboard
            </label>
            <input
              type="text"
              value={announcement}
              onChange={(e) => setAnnouncement(e.target.value)}
              placeholder="Kosongkan jika tidak ada pengumuman"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 text-white text-sm outline-none focus:border-blue-500"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              Batas Waktu Memilih (detik)
            </label>
            <input
              type="number"
              min={15}
              max={600}
              value={voteTimeoutSeconds}
              onChange={(e) => setVoteTimeoutSeconds(Number(e.target.value))}
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 text-white font-mono-num text-sm outline-none focus:border-blue-500"
            />
            <p className="text-xs text-slate-400 mt-1">
              Default 90 detik. Jika habis sebelum submit, suara tidak disimpan &amp; bilik kembali ke awal.
            </p>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              Reset Otomatis Setelah Submit (detik)
            </label>
            <input
              type="number"
              min={1}
              max={60}
              value={resetAfterSubmitSeconds}
              onChange={(e) => setResetAfterSubmitSeconds(Number(e.target.value))}
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 text-white font-mono-num text-sm outline-none focus:border-blue-500"
            />
            <p className="text-xs text-slate-400 mt-1">
              Default 3 detik untuk jeda layar &quot;Terima kasih&quot; sebelum pemilih berikutnya.
            </p>
          </div>
        </div>

        {/* Link Logo Sekolah Google Drive + Pratinjau */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-center pt-2 border-t border-slate-700/70">
          <div className="md:col-span-2 space-y-2">
            <label className="block text-xs font-semibold text-slate-300">
              Link Logo Sekolah (Google Drive)
            </label>
            <input
              type="url"
              value={schoolLogoUrl}
              onChange={(e) => setSchoolLogoUrl(e.target.value)}
              placeholder="https://drive.google.com/file/d/FILE_ID/view?usp=sharing"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 text-white text-sm outline-none focus:border-blue-500"
            />
            {schoolLogoUrl.trim() !== '' && logoStatus === 'error' && (
              <div className="rounded-xl bg-amber-500/10 border border-amber-500/40 p-2.5 text-xs text-amber-200 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                <span>
                  Logo gagal dimuat. Pastikan akses file Drive diatur &quot;Siapa saja yang memiliki link&quot;.
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-3">
            <div className="w-16 h-16 rounded-xl bg-[#0f172a] border border-slate-700 flex items-center justify-center overflow-hidden shrink-0">
              {schoolLogoUrl.trim() && logoStatus !== 'error' ? (
                <DriveImage
                  url={schoolLogoUrl}
                  alt="Pratinjau logo sekolah"
                  fallbackText={schoolName}
                  variant="logo"
                  className="w-14 h-14"
                  onStatusChange={setLogoStatus}
                />
              ) : (
                <span className="text-[11px] text-slate-500 text-center px-1">
                  Nama saja
                </span>
              )}
            </div>
            <div className="text-xs text-slate-400">
              Tampil di header bilik, sidebar admin, dan layar hasil.
            </div>
          </div>
        </div>

        {/* Toggle Mode Petugas & Hasil Publik */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-700/70">
          <label className="flex items-start justify-between gap-4 p-4 rounded-xl bg-[#0f172a] border border-slate-700/80 cursor-pointer">
            <div>
              <div className="text-sm font-bold text-white">Mode Petugas</div>
              <div className="text-xs text-slate-400 mt-0.5">
                Petugas memasukkan nomor pemilih untuk mengaktifkan sesi, lalu pemilih langsung memilih tanpa mengetik apa pun.
              </div>
            </div>
            <input
              type="checkbox"
              checked={officerMode}
              onChange={(e) => setOfficerMode(e.target.checked)}
              className="w-5 h-5 accent-blue-600 mt-0.5 shrink-0"
            />
          </label>

          <label className="flex items-start justify-between gap-4 p-4 rounded-xl bg-[#0f172a] border border-slate-700/80 cursor-pointer">
            <div>
              <div className="text-sm font-bold text-white">Tampilkan Hasil ke Publik</div>
              <div className="text-xs text-slate-400 mt-0.5">
                Jika nonaktif, hasil quick count hanya bisa dilihat panitia hingga pemilihan resmi ditutup.
              </div>
            </div>
            <input
              type="checkbox"
              checked={showPublicResults}
              onChange={(e) => setShowPublicResults(e.target.checked)}
              className="w-5 h-5 accent-blue-600 mt-0.5 shrink-0"
            />
          </label>
        </div>

        {/* Pengaturan Meja Registrasi & Daftar Hadir */}
        <div className="pt-4 border-t border-slate-700/70 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-white">
              Pengaturan Daftar Hadir &amp; Meja Registrasi (/absen)
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Mengatur kewajiban absen sebelum masuk bilik suara, durasi kartu hasil, dan suara notifikasi.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-stretch">
            <label className="flex items-start justify-between gap-3 p-4 rounded-xl bg-[#0f172a] border border-slate-700/80 cursor-pointer">
              <div>
                <div className="text-sm font-bold text-white">
                  Wajib hadir sebelum memilih
                </div>
                <div className="text-xs text-slate-400 mt-0.5">
                  Pemilih harus tercatat hadir di meja registrasi sebelum bisa masuk ke surat suara bilik.
                </div>
              </div>
              <input
                type="checkbox"
                checked={requireAttendanceBeforeVote}
                onChange={(e) => setRequireAttendanceBeforeVote(e.target.checked)}
                className="w-5 h-5 accent-emerald-600 mt-0.5 shrink-0"
              />
            </label>

            <label className="flex items-start justify-between gap-3 p-4 rounded-xl bg-[#0f172a] border border-slate-700/80 cursor-pointer">
              <div>
                <div className="text-sm font-bold text-white">
                  Suara notifikasi daftar hadir
                </div>
                <div className="text-xs text-slate-400 mt-0.5">
                  Putar efek bunyi singkat saat status hadir berhasil, duplikat, atau gagal.
                </div>
              </div>
              <input
                type="checkbox"
                checked={attendanceSoundEnabled}
                onChange={(e) => setAttendanceSoundEnabled(e.target.checked)}
                className="w-5 h-5 accent-blue-600 mt-0.5 shrink-0"
              />
            </label>

            <div className="p-4 rounded-xl bg-[#0f172a] border border-slate-700/80">
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Durasi tampil hasil absen (detik)
              </label>
              <input
                type="number"
                min={2}
                max={30}
                value={attendanceResultSeconds}
                onChange={(e) => setAttendanceResultSeconds(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg bg-[#1e293b] border border-slate-700 text-white font-mono-num text-sm outline-none focus:border-blue-500"
              />
              <p className="text-[11px] text-slate-400 mt-1">
                Default 4 detik sebelum kartu hasil otomatis hilang.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
            <div className="p-4 rounded-xl bg-[#0f172a] border border-slate-700/80 space-y-2">
              <label className="block text-xs font-semibold text-slate-300">
                Mode Validasi Meja TPS (/absen)
              </label>
              <select
                value={tpsEnforcementMode}
                onChange={(e) =>
                  setTpsEnforcementMode(e.target.value === 'strict' ? 'strict' : 'warning')
                }
                className="w-full px-3 py-2 rounded-lg bg-[#1e293b] border border-slate-700 text-white text-sm font-semibold outline-none focus:border-blue-500"
              >
                <option value="warning">Peringatan (Default — Bisa tetap dicatat)</option>
                <option value="strict">Wajib (Tolak jika beda TPS arahan)</option>
              </select>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Menentukan tindakan saat pemilih datang ke meja TPS yang berbeda dengan TPS arahan.
              </p>
            </div>

            <div className="p-4 rounded-xl bg-[#0f172a] border border-slate-700/80 space-y-2">
              <label
                htmlFor="tps-min-votes-display"
                className="block text-xs font-semibold text-slate-300"
              >
                Batas minimum pemilih per TPS untuk tampilan rekap
              </label>
              <input
                id="tps-min-votes-display"
                type="number"
                min={0}
                max={1000}
                value={tpsMinVotesDisplay}
                onChange={(e) => setTpsMinVotesDisplay(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg bg-[#1e293b] border border-slate-700 text-white font-mono-num text-sm outline-none focus:border-blue-500"
              />
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Default 20. Selama pemilihan berlangsung, TPS dengan suara masuk kurang dari batas ini disembunyikan rincian paslonnya demi menjaga rahasia suara.
              </p>
            </div>
          </div>
        </div>

        {saveMessage && (
          <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/40 p-3.5 text-xs text-emerald-200 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{saveMessage}</span>
          </div>
        )}

        {resetError && (
          <div
            role="alert"
            className="rounded-xl bg-rose-500/10 border border-rose-500/40 p-3.5 text-xs text-rose-200 flex items-start gap-2.5"
          >
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span className="leading-relaxed">{resetError}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <div>
            {!isSuperAdmin ? (
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled
                  title="Hanya admin utama yang dapat mereset data"
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800/60 border border-slate-700 text-slate-500 text-xs font-bold cursor-not-allowed"
                >
                  <RotateCcw className="w-4 h-4" />
                  <span>Reset Data Uji Coba</span>
                </button>
                <span className="text-[11px] text-slate-400">
                  Hanya admin utama yang dapat mereset data.
                </span>
              </div>
            ) : confirmReset ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-amber-300 font-semibold">
                  Hapus seluruh suara &amp; muat ulang {DUMMY_VOTERS.length} pemilih +{' '}
                  {DUMMY_CANDIDATES.length} paslon uji coba?
                </span>
                <button
                  type="button"
                  disabled={resetting}
                  onClick={handleResetDummy}
                  className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-60 text-white text-xs font-bold cursor-pointer"
                >
                  {resetting ? 'Mereset...' : 'Ya, Reset Sekarang'}
                </button>
                <button
                  type="button"
                  disabled={resetting}
                  onClick={() => {
                    setConfirmReset(false);
                    setResetError(null);
                  }}
                  className="px-3 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 disabled:opacity-60 text-slate-200 text-xs font-semibold cursor-pointer"
                >
                  Batal
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setResetError(null);
                  setConfirmReset(true);
                }}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-amber-300 text-xs font-bold cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                <span>Reset Data Uji Coba</span>
              </button>
            )}
          </div>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-sm font-bold cursor-pointer"
          >
            <Save className="w-4 h-4" />
            <span>{saving ? 'Menyimpan...' : 'Simpan Pengaturan'}</span>
          </button>
        </div>
      </form>

      {/* Kartu Terpisah: Reset Hasil Pemilihan Ketua & Wakil */}
      <section className="bg-[#1e293b] border border-rose-500/35 rounded-2xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-5 h-5 text-rose-400 shrink-0" />
              <h2 className="text-base font-bold text-white">Reset Hasil Pemilihan</h2>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed max-w-2xl">
              Menghapus semua suara, mengembalikan status pemilih menjadi belum memilih, dan
              mengosongkan daftar hadir. Data pemilih dan paslon tidak berubah.
            </p>
          </div>

          {!isSuperAdmin ? (
            <div className="flex flex-col items-start sm:items-end gap-1.5 shrink-0">
              <button
                type="button"
                disabled
                title="Hanya admin utama"
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800/60 border border-slate-700 text-slate-500 text-xs font-bold cursor-not-allowed"
              >
                <Trash2 className="w-4 h-4" />
                <span>Reset Hasil Pemilihan</span>
              </button>
              <span className="text-[11px] text-slate-400">Hanya admin utama</span>
            </div>
          ) : !showResetResultsConfirm ? (
            <button
              type="button"
              onClick={() => {
                setResetResultsError(null);
                setResetResultsSuccess(null);
                setResetResultsPhrase('');
                setShowResetResultsConfirm(true);
              }}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer shrink-0 shadow-lg shadow-rose-950/30"
            >
              <Trash2 className="w-4 h-4" />
              <span>Reset Hasil Pemilihan</span>
            </button>
          ) : null}
        </div>

        {resetResultsSuccess && (
          <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/40 p-3.5 text-xs text-emerald-200 flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span className="leading-relaxed">{resetResultsSuccess}</span>
          </div>
        )}

        {resetResultsError && (
          <div
            role="alert"
            className="rounded-xl bg-rose-500/10 border border-rose-500/40 p-3.5 text-xs text-rose-200 flex items-start gap-2.5"
          >
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span className="leading-relaxed">{resetResultsError}</span>
          </div>
        )}

        {isSuperAdmin && showResetResultsConfirm && (
          <div className="rounded-xl bg-[#0f172a] border border-rose-500/40 p-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="rounded-xl bg-[#1e293b] border border-slate-700/80 p-3.5">
                <div className="text-[11px] text-slate-400 uppercase font-semibold">
                  Jumlah Suara Saat Ini
                </div>
                <div className="font-mono-num text-xl font-extrabold text-rose-300 mt-1">
                  {votes.length} suara
                </div>
              </div>
              <div className="rounded-xl bg-[#1e293b] border border-slate-700/80 p-3.5">
                <div className="text-[11px] text-slate-400 uppercase font-semibold">
                  Pemilih Sudah Memilih
                </div>
                <div className="font-mono-num text-xl font-extrabold text-amber-300 mt-1">
                  {votedCount} pemilih
                </div>
              </div>
              <div className="rounded-xl bg-[#1e293b] border border-slate-700/80 p-3.5">
                <div className="text-[11px] text-slate-400 uppercase font-semibold">
                  Data Kehadiran Dihapus
                </div>
                <div className="font-mono-num text-xl font-extrabold text-sky-300 mt-1">
                  {attendance.length} hadir
                </div>
              </div>
            </div>

            {settings.isElectionOpen && (
              <div className="rounded-xl bg-rose-500/15 border border-rose-500/50 p-3.5 text-xs text-rose-200 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span className="font-semibold leading-relaxed">
                  Pemilihan sedang dibuka. Pemilih yang sedang di bilik mungkin terpengaruh.
                  Disarankan menutup pemilihan terlebih dahulu.
                </span>
              </div>
            )}

            <div className="space-y-2 text-xs text-slate-300 leading-relaxed">
              <div className="flex items-start gap-2 text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-xl p-3">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>
                  Jika &apos;Wajib hadir sebelum memilih&apos; aktif, semua pemilih harus absen
                  ulang di meja registrasi (/absen) sebelum bisa memilih.
                </span>
              </div>
              <div className="flex items-start gap-2 text-emerald-200 bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-3">
                <Download className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <span>
                  Sebelum menghapus data, sistem otomatis mengunduh 2 file cadangan CSV:{' '}
                  <code className="text-emerald-100">cadangan-hasil-pemilihan-*.csv</code> dan{' '}
                  <code className="text-emerald-100">cadangan-daftar-hadir-*.csv</code>.
                </span>
              </div>
            </div>

            <div className="space-y-2">
              <label
                htmlFor="reset-results-phrase-input"
                className="block text-xs font-semibold text-slate-200"
              >
                Ketik <span className="font-mono-num font-bold text-rose-300">RESET</span>{' '}
                (huruf besar) untuk mengaktifkan tombol konfirmasi:
              </label>
              <input
                id="reset-results-phrase-input"
                type="text"
                value={resetResultsPhrase}
                disabled={resettingResults}
                onChange={(e) => setResetResultsPhrase(e.target.value)}
                placeholder="Ketik RESET"
                autoComplete="off"
                className="w-full sm:max-w-xs px-3.5 py-2.5 rounded-xl bg-[#1e293b] border border-slate-700 focus:border-rose-500 text-white font-mono-num text-sm outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                disabled={resettingResults || resetResultsPhrase.trim() !== 'RESET'}
                onClick={() => void handleResetElectionResults()}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
                <span>{resettingResults ? 'Mereset...' : 'Ya, Reset Hasil'}</span>
              </button>

              <button
                type="button"
                disabled={resettingResults}
                onClick={() => {
                  setShowResetResultsConfirm(false);
                  setResetResultsPhrase('');
                  setResetResultsError(null);
                }}
                className="px-4 py-2.5 rounded-xl bg-slate-700 hover:bg-slate-600 disabled:opacity-50 text-slate-200 text-xs font-semibold cursor-pointer"
              >
                Batal
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Petunjuk Setup Firebase & Contoh Aturan Keamanan Firestore */}
      <section className="bg-[#1e293b] border border-slate-700/80 rounded-2xl p-6 space-y-4">
        <div className="flex items-center gap-2.5">
          <BookOpen className="w-5 h-5 text-blue-400" />
          <h2 className="text-base font-bold text-white">
            Panduan Setup Firebase &amp; Aturan Keamanan Firestore
          </h2>
        </div>

        <ol className="list-decimal list-inside text-xs sm:text-sm text-slate-300 space-y-1.5 leading-relaxed">
          <li>
            Buat proyek baru di <strong>Firebase Console</strong>, lalu aktifkan layanan{' '}
            <strong>Cloud Firestore</strong> dan <strong>Authentication (Google / Email-Password)</strong>.
          </li>
          <li>
            Daftarkan Web App pada pengaturan proyek Firebase dan salin konfigurasi ke file{' '}
            <code className="text-slate-100">firebase-applet-config.json</code>.
          </li>
          <li>
            Terapkan aturan keamanan <code className="text-slate-100">firestore.rules</code> berikut agar
            suara hanya masuk saat pemilihan terbuka, pemilih tidak bisa memilih dua kali, dan data suara tetap rahasia:
          </li>
        </ol>

        <pre className="rounded-xl bg-[#0f172a] border border-slate-800 p-4 text-[11px] font-mono-num text-emerald-300 overflow-x-auto leading-relaxed">
{`// Ringkasan aturan inti firestore.rules:
// 1. Koleksi voters/{voterId}: bilik hanya boleh get 1 ID persis & mengubah hasVoted: false -> true saat isElectionOpen().
// 2. Koleksi votes/{voteId}: dokumen suara tanpa ID pemilih, hanya boleh create saat isElectionOpen() & paslon valid.
// 3. Pembacaan koleksi votes hanya diizinkan untuk isAdmin() atau setelah pemilihan ditutup / showPublicResults == true.`}
        </pre>
      </section>

      {/* Alat Pemulihan Timestamp Rusak (Sekali Jalan — Khusus Admin Utama) */}
      {isSuperAdmin && (
        <section className="bg-[#1e293b] border border-slate-700/80 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-bold text-white">
              <Wrench className="w-4 h-4 text-sky-400" />
              <span>Pemulihan Timestamp Dokumen Rusak</span>
            </div>
            <p className="text-xs text-slate-400">
              Memeriksa dan mengisi ulang field timestamp yang kosong/rusak pada pengaturan,
              pemilih, paslon, dan panitia tanpa menghapus data suara maupun pemilih.
            </p>
            {repairMessage && (
              <p className="text-xs text-sky-300 font-semibold pt-1">{repairMessage}</p>
            )}
          </div>
          <button
            type="button"
            disabled={repairingTimestamps}
            onClick={() => void handleRepairCorruptedTimestamps()}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white text-xs font-bold cursor-pointer shrink-0"
          >
            <Wrench className="w-4 h-4" />
            <span>
              {repairingTimestamps ? 'Memeriksa...' : 'Perbaiki Timestamp Rusak'}
            </span>
          </button>
        </section>
      )}

      {/* Ubah Password Akun Saya (Manual via Menu Pengaturan) */}
      <form
        onSubmit={handleManualChangePassword}
        className="bg-[#1e293b] border border-slate-700/80 rounded-2xl p-6 space-y-5"
      >
        <div className="flex items-center gap-2.5">
          <KeyRound className="w-5 h-5 text-amber-400" />
          <div>
            <h2 className="text-base font-bold text-white">Ubah Password Akun Saya</h2>
            <p className="text-xs text-slate-400">
              Opsional: ganti password akun panel panitia yang sedang Anda gunakan.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              Password Saat Ini
            </label>
            <input
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder="Password sekarang"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 text-white text-sm outline-none focus:border-blue-500"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              Password Baru (min. 6 karakter)
            </label>
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Masukkan password baru"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 text-white text-sm outline-none focus:border-blue-500"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">
              Konfirmasi Password Baru
            </label>
            <input
              type="password"
              value={confirmNewPassword}
              onChange={(e) => setConfirmNewPassword(e.target.value)}
              placeholder="Ulangi password baru"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 text-white text-sm outline-none focus:border-blue-500"
            />
          </div>
        </div>

        {pwdFeedback && (
          <div
            className={`rounded-xl p-3 text-xs flex items-center gap-2 border ${
              pwdFeedback.type === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-200'
                : 'bg-rose-500/10 border-rose-500/40 text-rose-200'
            }`}
          >
            {pwdFeedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            )}
            <span>{pwdFeedback.message}</span>
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={pwdSaving}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 disabled:opacity-60 text-white text-xs font-bold cursor-pointer"
          >
            <KeyRound className="w-4 h-4 text-amber-400" />
            <span>{pwdSaving ? 'Memperbarui...' : 'Perbarui Password'}</span>
          </button>
        </div>
      </form>

      {/* Riwayat Penghapusan Data Pemilih & Reset Pemilihan (10 Terbaru — Khusus Admin) */}
      {isSuperAdmin && (
        <section className="bg-[#1e293b] border border-slate-700/80 rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <History className="w-5 h-5 text-rose-400" />
              <div>
                <h2 className="text-base font-bold text-white">
                  Riwayat Penghapusan &amp; Reset Pemilihan (Audit Log)
                </h2>
                <p className="text-xs text-slate-400">
                  Menampilkan 10 aktivitas penghapusan data pemilih dan reset hasil pemilihan terakhir oleh Admin.
                </p>
              </div>
            </div>
            <span className="text-xs font-mono-num text-slate-400">
              {auditLogs.length} / 10 terbaru
            </span>
          </div>

          {auditLogs.length === 0 ? (
            <div className="rounded-xl bg-[#0f172a] border border-slate-800 p-6 text-center text-xs text-slate-400">
              Belum ada riwayat penghapusan data pemilih atau reset pemilihan yang tercatat.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0f172a] text-slate-400 uppercase border-b border-slate-800">
                  <tr>
                    <th className="px-4 py-3">Waktu</th>
                    <th className="px-4 py-3">Jenis Aksi</th>
                    <th className="px-4 py-3">Admin</th>
                    <th className="px-4 py-3">Cakupan</th>
                    <th className="px-4 py-3">Hasil</th>
                    <th className="px-4 py-3">Keterangan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80 bg-[#0f172a]/40">
                  {auditLogs.map((log) => {
                    const isResetVotes = log.action === 'reset_votes';
                    return (
                      <tr key={log.id}>
                        <td className="px-4 py-3 text-slate-300 whitespace-nowrap font-mono-num">
                          {formatTimestampId(log.createdAt, 'Baru saja')}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {isResetVotes ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/40 text-amber-300 text-[11px] font-bold">
                              Reset hasil pemilihan
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-rose-500/15 border border-rose-500/40 text-rose-300 text-[11px] font-bold">
                              Hapus data pemilih
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-white">{log.adminName}</div>
                          <div className="text-[11px] text-slate-400">{log.adminEmail}</div>
                        </td>
                        <td className="px-4 py-3 text-slate-200 max-w-xs">
                          {log.scopeSummary}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {isResetVotes ? (
                            <>
                              <span className="text-amber-300 font-bold font-mono-num">
                                {log.deletedCount} suara dihapus
                              </span>
                              <div className="text-[11px] text-slate-400">
                                {log.attendanceDeletedCount} absen dihapus
                              </div>
                            </>
                          ) : (
                            <>
                              <span className="text-emerald-400 font-bold font-mono-num">
                                {log.deletedCount} dihapus
                              </span>
                              {log.failedCount > 0 && (
                                <span className="ml-2 text-rose-400 font-bold font-mono-num">
                                  · {log.failedCount} gagal
                                </span>
                              )}
                              {log.attendanceDeletedCount > 0 && (
                                <div className="text-[11px] text-slate-400">
                                  {log.attendanceDeletedCount} absen ikut dihapus
                                </div>
                              )}
                            </>
                          )}
                        </td>
                        <td className="px-4 py-3 text-[11px] text-slate-300 space-y-0.5 whitespace-nowrap">
                          <div>
                            {log.backupDownloaded ? (
                              <span className="text-emerald-300">✓ Backup CSV diunduh</span>
                            ) : (
                              <span className="text-slate-400">Tanpa backup CSV</span>
                            )}
                          </div>
                          {log.electionOpenAtDelete && (
                            <div className="text-rose-300 font-semibold">
                              Saat pemilihan dibuka
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
