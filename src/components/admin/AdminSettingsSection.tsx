import React, { useEffect, useState } from 'react';
import { EmailAuthProvider, reauthenticateWithCredential, updatePassword } from 'firebase/auth';
import { collection, doc, onSnapshot, query, serverTimestamp, setDoc, where } from 'firebase/firestore';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  History,
  KeyRound,
  RotateCcw,
  Save,
} from 'lucide-react';
import { resetDummyData } from '../../data/seedData';
import { auth, db, handleFirestoreError, OperationType } from '../../firebase';
import { AuditLogEntry, ElectionSettings } from '../../types';
import { DriveImage } from '../DriveImage';

interface AdminSettingsSectionProps {
  settings: ElectionSettings;
  isSuperAdmin?: boolean;
}

function getAuditTimestampMillis(ts: unknown): number {
  if (!ts) return 0;
  if (typeof ts === 'object' && ts !== null && 'toMillis' in ts) {
    const fn = (ts as { toMillis?: () => number }).toMillis;
    if (typeof fn === 'function') return fn();
  }
  if (ts instanceof Date) return ts.getTime();
  return 0;
}

function formatAuditTimestamp(ts: unknown): string {
  const ms = getAuditTimestampMillis(ts);
  if (!ms) return 'Baru saja';
  return new Date(ms).toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Halaman Pengaturan Admin:
 * - Timer sesi bilik (detik memilih & reset setelah submit) yang berlaku realtime di semua perangkat
 * - Toggle Mode Petugas & Tampilkan hasil ke publik
 * - Input Link Logo Sekolah (Google Drive) + pratinjau
 * - Reset data uji coba (5 siswa, 1 kepala sekolah, 2 guru, 1 tenaga kependidikan, 2 paslon per organisasi)
 * - Riwayat 10 penghapusan data pemilih terakhir (Audit Log khusus Admin)
 * - Petunjuk setup Firebase & contoh aturan keamanan Firestore
 */
export const AdminSettingsSection: React.FC<AdminSettingsSectionProps> = ({
  settings,
  isSuperAdmin = false,
}) => {
  const [schoolName, setSchoolName] = useState(settings.schoolName);
  const [schoolLogoUrl, setSchoolLogoUrl] = useState(settings.schoolLogoUrl);
  const [voteTimeoutSeconds, setVoteTimeoutSeconds] = useState(settings.voteTimeoutSeconds);
  const [resetAfterSubmitSeconds, setResetAfterSubmitSeconds] = useState(
    settings.resetAfterSubmitSeconds
  );
  const [officerMode, setOfficerMode] = useState(settings.officerMode);
  const [showPublicResults, setShowPublicResults] = useState(settings.showPublicResults);
  const [announcement, setAnnouncement] = useState(settings.announcement);
  const [requireAttendanceBeforeVote, setRequireAttendanceBeforeVote] = useState(
    settings.requireAttendanceBeforeVote
  );
  const [attendanceResultSeconds, setAttendanceResultSeconds] = useState(
    settings.attendanceResultSeconds
  );
  const [attendanceSoundEnabled, setAttendanceSoundEnabled] = useState(
    settings.attendanceSoundEnabled
  );

  const [logoStatus, setLogoStatus] = useState<'empty' | 'loaded' | 'error'>(
    settings.schoolLogoUrl.trim() ? 'loaded' : 'empty'
  );
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);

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
      where('action', 'in', ['bulk_delete_voters', 'delete_voter'])
    );
    const unsub = onSnapshot(
      auditQuery,
      (snap) => {
        const items: AuditLogEntry[] = snap.docs.map((d) => ({
          id: d.id,
          action: d.data().action,
          adminUid: String(d.data().adminUid || ''),
          adminName: String(d.data().adminName || ''),
          adminEmail: String(d.data().adminEmail || ''),
          scopeSummary: String(d.data().scopeSummary || ''),
          deletedCount: Number(d.data().deletedCount || 0),
          failedCount: Number(d.data().failedCount || 0),
          attendanceDeletedCount: Number(d.data().attendanceDeletedCount || 0),
          electionOpenAtDelete: Boolean(d.data().electionOpenAtDelete),
          backupDownloaded: Boolean(d.data().backupDownloaded),
          createdAt: d.data().createdAt,
        }));
        items.sort(
          (a, b) => getAuditTimestampMillis(b.createdAt) - getAuditTimestampMillis(a.createdAt)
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

    try {
      await setDoc(doc(db, 'settings', 'election'), {
        schoolName: (schoolName.trim() || 'SMP Negeri 1 Tambak').slice(0, 120),
        schoolLogoUrl: schoolLogoUrl.trim().slice(0, 500),
        isElectionOpen: settings.isElectionOpen,
        voteTimeoutSeconds: safeVoteTimeout,
        resetAfterSubmitSeconds: safeResetSec,
        officerMode,
        showPublicResults,
        announcement: announcement.trim().slice(0, 300),
        requireAttendanceBeforeVote,
        attendanceResultSeconds: safeAttendanceResultSec,
        attendanceSoundEnabled,
        lastNomorPemilih:
          typeof settings.lastNomorPemilih === 'number' ? settings.lastNomorPemilih : 0,
        updatedAt: serverTimestamp(),
      });
      setSaveMessage('Pengaturan tersimpan dan langsung berlaku realtime di semua perangkat.');
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'settings/election');
    } finally {
      setSaving(false);
    }
  };

  const handleResetDummy = async () => {
    setResetting(true);
    setSaveMessage(null);
    try {
      await resetDummyData(true, schoolLogoUrl.trim(), settings.isElectionOpen);
      setConfirmReset(false);
      setSaveMessage(
        'Data uji coba berhasil direset (5 siswa, 1 kepala sekolah, 2 guru, 1 tenaga kependidikan, dan 2 paslon per organisasi).'
      );
    } finally {
      setResetting(false);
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
        </div>

        {saveMessage && (
          <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/40 p-3.5 text-xs text-emerald-200 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{saveMessage}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <div>
            {confirmReset ? (
              <div className="flex items-center gap-2">
                <span className="text-xs text-amber-300 font-semibold">
                  Hapus seluruh suara &amp; muat ulang 8 pemilih + 6 paslon uji coba?
                </span>
                <button
                  type="button"
                  disabled={resetting}
                  onClick={handleResetDummy}
                  className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer"
                >
                  {resetting ? 'Mereset...' : 'Ya, Reset Sekarang'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReset(false)}
                  className="px-3 py-2 rounded-xl bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
                >
                  Batal
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmReset(true)}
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

      {/* Riwayat Penghapusan Data Pemilih (10 Terbaru — Khusus Admin) */}
      {isSuperAdmin && (
        <section className="bg-[#1e293b] border border-slate-700/80 rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <History className="w-5 h-5 text-rose-400" />
              <div>
                <h2 className="text-base font-bold text-white">
                  Riwayat Penghapusan Data Pemilih (Audit Log)
                </h2>
                <p className="text-xs text-slate-400">
                  Menampilkan 10 aktivitas penghapusan data pemilih terakhir oleh Admin.
                </p>
              </div>
            </div>
            <span className="text-xs font-mono-num text-slate-400">
              {auditLogs.length} / 10 terbaru
            </span>
          </div>

          {auditLogs.length === 0 ? (
            <div className="rounded-xl bg-[#0f172a] border border-slate-800 p-6 text-center text-xs text-slate-400">
              Belum ada riwayat penghapusan data pemilih yang tercatat.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0f172a] text-slate-400 uppercase border-b border-slate-800">
                  <tr>
                    <th className="px-4 py-3">Waktu</th>
                    <th className="px-4 py-3">Admin</th>
                    <th className="px-4 py-3">Cakupan</th>
                    <th className="px-4 py-3">Hasil</th>
                    <th className="px-4 py-3">Keterangan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80 bg-[#0f172a]/40">
                  {auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="px-4 py-3 text-slate-300 whitespace-nowrap font-mono-num">
                        {formatAuditTimestamp(log.createdAt)}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-white">{log.adminName}</div>
                        <div className="text-[11px] text-slate-400">{log.adminEmail}</div>
                      </td>
                      <td className="px-4 py-3 text-slate-200 max-w-xs">
                        {log.scopeSummary}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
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
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
