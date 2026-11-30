import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { User, signOut } from 'firebase/auth';
import {
  collection,
  doc,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  where,
} from 'firebase/firestore';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  Clock,
  LayoutDashboard,
  LogOut,
  QrCode,
  RefreshCw,
  ScanLine,
  UserCheck,
  Volume2,
  VolumeX,
  XCircle,
} from 'lucide-react';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import {
  AttendanceMethod,
  AttendanceRecord,
  ElectionSettings,
  PanitiaUser,
  Voter,
} from '../types';
import { formatTimeHHMM, timestampToMillis } from '../utils/qrUtils';
import { playAttendanceSound } from '../utils/soundEffects';
import {
  getCategoryLabel,
  getDisplayNipNik,
  mapVoterDoc,
  resolveVoterByInput,
} from '../utils/voterLookup';
import { AnimatedNumber } from './AnimatedNumber';
import { DriveImage } from './DriveImage';

interface AttendanceDeskViewProps {
  user: User;
  panitiaProfile: PanitiaUser;
  settings: ElectionSettings;
  onNavigateAdmin: () => void;
}

type CheckInResultState =
  | {
      status: 'success';
      voter: Voter;
      timeText: string;
      method: AttendanceMethod;
    }
  | {
      status: 'already-checked-in';
      voter: Voter;
      timeText: string;
    }
  | {
      status: 'already-voted';
      voter: Voter;
    }
  | {
      status: 'not-found';
      enteredNumber: string;
    }
  | {
      status: 'error';
      message: string;
    };

const QR_READER_ELEMENT_ID = 'spensata-attendance-qr-reader';

/**
 * Halaman Daftar Hadir / Meja Registrasi (/absen).
 * Hanya dapat diakses setelah panitia/admin login.
 * Menggunakan logika pencarian bersama (NISN, Nomor Pemilih 001, NIP, NIK) dan ID kanonik voter.id.
 */
export const AttendanceDeskView: React.FC<AttendanceDeskViewProps> = ({
  user,
  panitiaProfile,
  settings,
  onNavigateAdmin,
}) => {
  const [inputNumber, setInputNumber] = useState('');
  const [processing, setProcessing] = useState(false);
  const [result, setResult] = useState<CheckInResultState | null>(null);

  const [attendanceList, setAttendanceList] = useState<AttendanceRecord[]>([]);
  const [votersMap, setVotersMap] = useState<Map<string, Voter>>(new Map());
  const [totalVotersCount, setTotalVotersCount] = useState<number>(0);

  // State Kamera Scanner QR Code
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameras, setCameras] = useState<Array<{ id: string; label: string }>>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>('');
  const [cameraStatus, setCameraStatus] = useState<'idle' | 'starting' | 'active'>('idle');

  const inputRef = useRef<HTMLInputElement | null>(null);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const processingRef = useRef(false);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const resultTimerRef = useRef<number | null>(null);

  // Listener realtime koleksi attendance & voters
  useEffect(() => {
    const attQuery = query(
      collection(db, 'attendance'),
      where('category', 'in', ['siswa', 'guru', 'karyawan'])
    );
    const unsubAtt = onSnapshot(
      attQuery,
      (snap) => {
        const list: AttendanceRecord[] = [];
        snap.docs.forEach((d) => {
          try {
            const data = d.data({ serverTimestamps: 'estimate' });
            list.push({
              id: d.id,
              voterNumber: String(data.voterNumber || d.id),
              name: String(data.name || ''),
              classOrRole: String(data.classOrRole || ''),
              category: data.category,
              checkedInAt: data.checkedInAt,
              checkedInBy: String(data.checkedInBy || ''),
              method: data.method === 'qr' ? 'qr' : 'manual',
            });
          } catch (docErr) {
            console.warn(`Melewati dokumen daftar hadir ${d.id} yang tidak valid:`, docErr);
          }
        });
        setAttendanceList(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'attendance')
    );

    const votersQuery = query(
      collection(db, 'voters'),
      where('category', 'in', ['siswa', 'guru', 'karyawan'])
    );
    const unsubVoters = onSnapshot(
      votersQuery,
      (snap) => {
        const nextMap = new Map<string, Voter>();
        snap.docs.forEach((d) => {
          try {
            const data = d.data({ serverTimestamps: 'estimate' });
            nextMap.set(d.id, mapVoterDoc(d.id, data));
          } catch (docErr) {
            console.warn(`Melewati dokumen pemilih ${d.id} yang tidak valid:`, docErr);
          }
        });
        setVotersMap(nextMap);
        setTotalVotersCount(nextMap.size);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'voters')
    );

    return () => {
      unsubAtt();
      unsubVoters();
    };
  }, []);

  // Pastikan input selalu fokus untuk menerima ketikan atau scanner QR/barcode USB
  const focusInput = useCallback(() => {
    if (!cameraOpen) {
      window.setTimeout(() => {
        inputRef.current?.focus();
      }, 20);
    }
  }, [cameraOpen]);

  useEffect(() => {
    focusInput();
  }, [focusInput, result]);

  useEffect(() => {
    return () => {
      if (resultTimerRef.current) {
        window.clearTimeout(resultTimerRef.current);
      }
    };
  }, []);

  const showTimedResult = useCallback(
    (nextResult: CheckInResultState) => {
      if (resultTimerRef.current) {
        window.clearTimeout(resultTimerRef.current);
      }
      setResult(nextResult);

      const durationMs = Math.max(2, settings.attendanceResultSeconds || 4) * 1000;
      resultTimerRef.current = window.setTimeout(() => {
        setResult(null);
        setInputNumber('');
        focusInput();
      }, durationMs);
    },
    [settings.attendanceResultSeconds, focusInput]
  );

  // Memproses pencatatan kehadiran ke Firestore menggunakan ID kanonik pemilih (mencegah duplikasi alias)
  const processCheckIn = useCallback(
    async (rawNumber: string, method: AttendanceMethod) => {
      if (!rawNumber.trim() || processingRef.current) return;

      processingRef.current = true;
      setProcessing(true);

      try {
        const { voter, normalizedKey } = await resolveVoterByInput(rawNumber);
        if (!normalizedKey) {
          return;
        }

        if (!voter) {
          playAttendanceSound('error', settings.attendanceSoundEnabled);
          showTimedResult({
            status: 'not-found',
            enteredNumber: normalizedKey,
          });
          setInputNumber('');
          return;
        }

        type CheckInOutcome =
          | { kind: 'already-checked-in'; checkedInAt: unknown }
          | { kind: 'already-voted' }
          | { kind: 'created' };

        const attendanceRef = doc(db, 'attendance', voter.id);
        const outcome = await runTransaction(db, async (tx): Promise<CheckInOutcome> => {
          const existingAttSnap = await tx.get(attendanceRef);
          if (existingAttSnap.exists()) {
            const existingAttData = existingAttSnap.data({ serverTimestamps: 'estimate' });
            return {
              kind: 'already-checked-in',
              checkedInAt: existingAttData?.checkedInAt,
            };
          }

          if (voter.hasVoted) {
            return { kind: 'already-voted' };
          }

          tx.set(attendanceRef, {
            voterNumber: voter.id,
            name: voter.name,
            classOrRole: voter.classOrRole,
            category: voter.category,
            checkedInAt: serverTimestamp(),
            checkedInBy: user.uid,
            method,
          });
          return { kind: 'created' };
        });

        if (outcome.kind === 'already-checked-in') {
          playAttendanceSound('warning', settings.attendanceSoundEnabled);
          showTimedResult({
            status: 'already-checked-in',
            voter,
            timeText: formatTimeHHMM(outcome.checkedInAt),
          });
        } else if (outcome.kind === 'already-voted') {
          playAttendanceSound('warning', settings.attendanceSoundEnabled);
          showTimedResult({
            status: 'already-voted',
            voter,
          });
        } else {
          const nowText = new Date().toLocaleTimeString('id-ID', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          });
          playAttendanceSound('success', settings.attendanceSoundEnabled);
          showTimedResult({
            status: 'success',
            voter,
            timeText: nowText,
            method,
          });
        }

        setInputNumber('');
      } catch (err) {
        console.error('Gagal mencatat kehadiran:', err);
        playAttendanceSound('error', settings.attendanceSoundEnabled);
        showTimedResult({
          status: 'error',
          message: 'Terjadi kendala saat menyimpan daftar hadir. Silakan ulangi.',
        });
      } finally {
        processingRef.current = false;
        setProcessing(false);
        focusInput();
      }
    },
    [
      user.uid,
      settings.attendanceSoundEnabled,
      showTimedResult,
      focusInput,
    ]
  );

  // Hentikan kamera scanner secara bersih
  const stopScanner = useCallback(async () => {
    const instance = scannerRef.current;
    scannerRef.current = null;
    setCameraStatus('idle');
    if (instance) {
      try {
        if (instance.isScanning) {
          await instance.stop();
        }
        instance.clear();
      } catch {
        // Abaikan error saat scanner sudah berhenti
      }
    }
  }, []);

  // Mulai kamera scanner QR Code menggunakan html5-qrcode
  useEffect(() => {
    if (!cameraOpen) {
      void stopScanner();
      return;
    }

    let cancelled = false;

    const startScanner = async () => {
      setCameraError(null);
      setCameraStatus('starting');

      try {
        const availableCameras = await Html5Qrcode.getCameras();
        if (cancelled) return;
        setCameras(availableCameras);

        const targetCameraId =
          selectedCameraId ||
          availableCameras.find((c) => /back|rear|environment|belakang/i.test(c.label))?.id ||
          availableCameras[0]?.id;

        if (!targetCameraId) {
          setCameraError('Kamera tidak ditemukan pada perangkat ini.');
          setCameraStatus('idle');
          return;
        }

        if (!selectedCameraId) {
          setSelectedCameraId(targetCameraId);
        }

        const html5Qr = new Html5Qrcode(QR_READER_ELEMENT_ID, {
          formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
          verbose: false,
        });
        scannerRef.current = html5Qr;

        await html5Qr.start(
          targetCameraId,
          {
            fps: 10,
            qrbox: { width: 240, height: 240 },
            aspectRatio: 1.3333,
          },
          (decodedText) => {
            if (!decodedText.trim()) return;

            const nowMs = Date.now();
            if (
              lastScanRef.current.code === decodedText &&
              nowMs - lastScanRef.current.at < 2500
            ) {
              return;
            }
            if (processingRef.current) return;

            lastScanRef.current = { code: decodedText, at: nowMs };
            void processCheckIn(decodedText, 'qr');
          },
          () => {
            // Frame tidak mengandung QR
          }
        );

        if (!cancelled) {
          setCameraStatus('active');
        }
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : '';
        if (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('notallowed')) {
          setCameraError(
            'Izin akses kamera ditolak. Berikan izin kamera di browser lalu coba lagi.'
          );
        } else {
          setCameraError(
            'Kamera tidak dapat dibuka. Pastikan perangkat memiliki kamera dan tidak sedang dipakai aplikasi lain.'
          );
        }
        setCameraStatus('idle');
      }
    };

    void startScanner();

    return () => {
      cancelled = true;
      void stopScanner();
    };
  }, [cameraOpen, selectedCameraId, processCheckIn, stopScanner]);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputNumber.trim() || processing) return;
    void processCheckIn(inputNumber, 'manual');
  };

  // 5 kehadiran terakhir diurutkan dari yang terbaru
  const recentCheckIns = useMemo(() => {
    return [...attendanceList]
      .sort((a, b) => timestampToMillis(b.checkedInAt) - timestampToMillis(a.checkedInAt))
      .slice(0, 5);
  }, [attendanceList]);

  const renderVoterDetailsInResult = (voter: Voter, accentTextClass: string) => {
    const nipOrNisn = getDisplayNipNik(voter);
    return (
      <div className="space-y-2">
        {voter.category !== 'siswa' && voter.nomorPemilih && (
          <div className="inline-flex items-baseline gap-2.5 px-3.5 py-1.5 rounded-xl bg-black/25 border border-white/15">
            <span className="text-xs font-bold uppercase tracking-wider opacity-80">
              No. Pemilih
            </span>
            <span className="font-mono-num text-3xl font-extrabold text-white">
              {voter.nomorPemilih}
            </span>
          </div>
        )}
        <div className="text-3xl sm:text-4xl font-extrabold leading-tight text-white">
          {voter.name}
        </div>
        <div className={`text-xl sm:text-2xl font-bold ${accentTextClass}`}>
          {voter.classOrRole} · {getCategoryLabel(voter.category)}
        </div>
        <div className={`font-mono-num text-sm ${accentTextClass} opacity-80`}>
          {voter.category === 'siswa' ? 'NISN' : 'NIP/NIK'}: {nipOrNisn || '—'}
        </div>
      </div>
    );
  };

  return (
    <div
      className="min-h-screen bg-[#0f172a] text-slate-100 flex flex-col"
      onClick={(e) => {
        const tag = (e.target as HTMLElement).tagName;
        if (!['INPUT', 'BUTTON', 'SELECT', 'OPTION', 'A'].includes(tag)) {
          focusInput();
        }
      }}
    >
      {/* Header Meja Registrasi */}
      <header className="sticky top-0 z-30 bg-[#1e293b]/95 backdrop-blur-md border-b border-slate-800">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            {settings.schoolLogoUrl.trim() !== '' && (
              <DriveImage
                url={settings.schoolLogoUrl}
                alt={`Logo ${settings.schoolName}`}
                fallbackText={settings.schoolName}
                variant="logo"
                className="w-10 h-10 rounded-lg shrink-0"
              />
            )}
            <div className="min-w-0">
              <div className="text-base sm:text-lg font-bold text-white truncate">
                Meja Registrasi Daftar Hadir
              </div>
              <div className="text-xs text-slate-400 truncate">
                {settings.schoolName} · Petugas: {panitiaProfile.name}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-[#0f172a] border border-slate-700 text-xs">
              {settings.attendanceSoundEnabled ? (
                <>
                  <Volume2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="text-slate-300 hidden sm:inline">Suara Aktif</span>
                </>
              ) : (
                <>
                  <VolumeX className="w-4 h-4 text-slate-500 shrink-0" />
                  <span className="text-slate-400 hidden sm:inline">Suara Nonaktif</span>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={onNavigateAdmin}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold transition-colors cursor-pointer whitespace-nowrap"
            >
              <LayoutDashboard className="w-4 h-4" />
              <span>Dashboard Admin</span>
            </button>

            <button
              type="button"
              onClick={() => void signOut(auth)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap"
            >
              <LogOut className="w-4 h-4" />
              <span>Logout</span>
            </button>
          </div>
        </div>
      </header>

      {/* Area Utama Meja Registrasi */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Kolom Kiri: Input Nomor & Scanner QR */}
          <section className="lg:col-span-7 bg-[#1e293b] border border-slate-700/80 rounded-2xl p-6 sm:p-7 shadow-xl space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h1 className="text-xl sm:text-2xl font-extrabold text-white tracking-tight">
                  Catat Kehadiran Pemilih
                </h1>
                <p className="text-sm text-slate-300 mt-1">
                  Siswa: NISN. Guru &amp; tenaga kependidikan: Nomor Pemilih (misal 001), NIP, atau NIK.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCameraOpen((prev) => !prev)}
                className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold transition-colors cursor-pointer shrink-0 ${
                  cameraOpen
                    ? 'bg-rose-600 hover:bg-rose-500 text-white'
                    : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                }`}
              >
                {cameraOpen ? (
                  <>
                    <CameraOff className="w-4 h-4" />
                    <span>Tutup Kamera</span>
                  </>
                ) : (
                  <>
                    <Camera className="w-4 h-4" />
                    <span>Scan QR Code</span>
                  </>
                )}
              </button>
            </div>

            <form onSubmit={handleManualSubmit} className="space-y-3">
              <label
                htmlFor="attendance-voter-input"
                className="block text-xs font-bold uppercase tracking-wider text-slate-300"
              >
                Nomor Pemilih / NISN / NIP / NIK
              </label>
              <div className="flex flex-col sm:flex-row gap-3">
                <div className="relative flex-1">
                  <ScanLine className="w-5 h-5 text-blue-400 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    ref={inputRef}
                    id="attendance-voter-input"
                    type="text"
                    inputMode="text"
                    autoComplete="off"
                    autoFocus
                    value={inputNumber}
                    onChange={(e) => setInputNumber(e.target.value)}
                    placeholder="Scan QR atau ketik NISN / Nomor Pemilih / NIP / NIK..."
                    className="w-full min-h-[60px] pl-12 pr-4 rounded-xl bg-[#0f172a] border-2 border-slate-600 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/30 text-white font-mono-num text-xl placeholder:text-slate-500 placeholder:text-sm outline-none transition-all"
                  />
                </div>
                <button
                  type="submit"
                  disabled={processing || !inputNumber.trim()}
                  className="min-h-[60px] px-7 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-base font-bold transition-colors cursor-pointer whitespace-nowrap"
                >
                  {processing ? 'Memeriksa...' : 'Catat Hadir'}
                </button>
              </div>
              <p className="text-xs text-slate-400">
                Alat scanner USB otomatis mengirim tombol Enter. Kamera QR otomatis mencatat dan siap memindai pemilih berikutnya.
              </p>
            </form>

            {/* Panel Kamera Scanner QR Code */}
            {cameraOpen && (
              <div className="pt-4 border-t border-slate-700/80 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-sm font-bold text-emerald-300">
                    <QrCode className="w-4 h-4" />
                    <span>
                      {cameraStatus === 'starting'
                        ? 'Menyiapkan kamera...'
                        : cameraStatus === 'active'
                        ? 'Kamera Aktif — Arahkan QR Undangan ke Kotak'
                        : 'Kamera Tidak Aktif'}
                    </span>
                  </div>

                  {cameras.length > 1 && (
                    <select
                      value={selectedCameraId}
                      onChange={(e) => setSelectedCameraId(e.target.value)}
                      aria-label="Pilih kamera scanner"
                      className="px-3 py-1.5 rounded-lg bg-[#0f172a] border border-slate-700 text-xs text-slate-200 outline-none"
                    >
                      {cameras.map((cam, idx) => (
                        <option key={cam.id} value={cam.id}>
                          {cam.label || `Kamera ${idx + 1}`}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                {cameraError ? (
                  <div className="rounded-xl bg-rose-500/10 border border-rose-500/40 p-4 text-sm text-rose-200 flex items-center justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                      <span>{cameraError}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setCameraOpen(false);
                        window.setTimeout(() => setCameraOpen(true), 120);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-bold cursor-pointer shrink-0"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Coba Lagi</span>
                    </button>
                  </div>
                ) : (
                  <div
                    id={QR_READER_ELEMENT_ID}
                    className="w-full max-w-md mx-auto overflow-hidden rounded-xl bg-black border border-slate-700 min-h-[240px]"
                  />
                )}
              </div>
            )}
          </section>

          {/* Kolom Kanan: Kartu Hasil Besar Verifikasi Visual */}
          <section className="lg:col-span-5">
            {result ? (
              <div
                aria-live="assertive"
                className={`rounded-2xl p-6 sm:p-7 border-2 shadow-2xl space-y-4 ${
                  result.status === 'success'
                    ? 'bg-emerald-950/70 border-emerald-500 text-white'
                    : result.status === 'already-checked-in' || result.status === 'already-voted'
                    ? 'bg-amber-950/70 border-amber-500 text-white'
                    : 'bg-rose-950/70 border-rose-500 text-white'
                }`}
              >
                {result.status === 'success' && (
                  <>
                    <div className="flex items-center gap-3 text-emerald-300">
                      <CheckCircle2 className="w-8 h-8 shrink-0" />
                      <span className="text-base sm:text-lg font-extrabold">
                        Hadir tercatat pukul {result.timeText}
                      </span>
                    </div>
                    <div className="pt-3 border-t border-emerald-500/30 space-y-2">
                      <div className="text-xs uppercase tracking-wider text-emerald-300/80 font-bold">
                        Identitas Pemilih (Cocokkan Wajah / Kartu)
                      </div>
                      {renderVoterDetailsInResult(result.voter, 'text-emerald-200')}
                      <div className="text-xs text-emerald-200/75 pt-1">
                        Metode: {result.method === 'qr' ? 'Scan QR' : 'Input Manual'}
                      </div>
                    </div>
                  </>
                )}

                {result.status === 'already-checked-in' && (
                  <>
                    <div className="flex items-center gap-3 text-amber-300">
                      <AlertTriangle className="w-8 h-8 shrink-0" />
                      <span className="text-base sm:text-lg font-extrabold">
                        Sudah tercatat hadir pukul {result.timeText}
                      </span>
                    </div>
                    <div className="pt-3 border-t border-amber-500/30 space-y-2">
                      {renderVoterDetailsInResult(result.voter, 'text-amber-200')}
                      {result.voter.hasVoted && (
                        <div className="mt-3 rounded-xl bg-rose-600/30 border border-rose-400/50 p-3 text-sm font-bold text-rose-100">
                          Pemilih ini sudah menggunakan hak pilih
                        </div>
                      )}
                    </div>
                  </>
                )}

                {result.status === 'already-voted' && (
                  <>
                    <div className="flex items-center gap-3 text-amber-300">
                      <AlertTriangle className="w-8 h-8 shrink-0" />
                      <span className="text-base sm:text-lg font-extrabold">
                        Pemilih ini sudah menggunakan hak pilih
                      </span>
                    </div>
                    <div className="pt-3 border-t border-amber-500/30 space-y-2">
                      {renderVoterDetailsInResult(result.voter, 'text-amber-200')}
                    </div>
                  </>
                )}

                {result.status === 'not-found' && (
                  <>
                    <div className="flex items-center gap-3 text-rose-300">
                      <XCircle className="w-8 h-8 shrink-0" />
                      <span className="text-lg font-extrabold">
                        Nomor tidak terdaftar sebagai pemilih
                      </span>
                    </div>
                    <div className="pt-3 border-t border-rose-500/30 text-sm text-rose-100">
                      Nomor yang dipindai/diketik:{' '}
                      <span className="font-mono-num font-bold">{result.enteredNumber}</span>
                    </div>
                  </>
                )}

                {result.status === 'error' && (
                  <div className="flex items-center gap-3 text-rose-200">
                    <XCircle className="w-7 h-7 shrink-0 text-rose-400" />
                    <span className="text-sm font-bold">{result.message}</span>
                  </div>
                )}

                <div className="pt-2 text-xs text-white/70 flex items-center justify-between">
                  <span>Kartu menutup otomatis dalam {settings.attendanceResultSeconds} detik</span>
                  <button
                    type="button"
                    onClick={() => {
                      setResult(null);
                      focusInput();
                    }}
                    className="underline hover:text-white cursor-pointer"
                  >
                    Tutup sekarang
                  </button>
                </div>
              </div>
            ) : (
              <div className="rounded-2xl bg-[#1e293b] border border-slate-700/80 p-7 text-center space-y-3">
                <div className="w-14 h-14 rounded-2xl bg-[#0f172a] border border-slate-700 flex items-center justify-center mx-auto text-slate-400">
                  <UserCheck className="w-7 h-7" />
                </div>
                <h2 className="text-lg font-bold text-white">Siap Mencatat Kehadiran</h2>
                <p className="text-sm text-slate-400 leading-relaxed">
                  Nama, Nomor Pemilih (untuk guru &amp; tenaga kependidikan), dan kelas/jabatan akan tampil berukuran besar untuk pencocokan visual.
                </p>
              </div>
            )}
          </section>
        </div>

        {/* Bagian Bawah: Penghitung Hadir Hari Ini & 5 Kehadiran Terakhir */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-4 rounded-2xl bg-[#1e293b] border border-slate-700/80 p-6 flex flex-col justify-between">
            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-emerald-400">
                Hadir Hari Ini
              </div>
              <div className="mt-3 flex items-baseline gap-2">
                <span className="font-mono-num text-5xl font-extrabold text-white">
                  <AnimatedNumber value={attendanceList.length} />
                </span>
                <span className="font-mono-num text-lg text-slate-400">
                  / {totalVotersCount} pemilih
                </span>
              </div>
            </div>
            <div className="mt-5 pt-4 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400">
              <span>Persentase Kehadiran</span>
              <span className="font-mono-num font-bold text-emerald-400">
                {totalVotersCount > 0
                  ? `${Math.round((attendanceList.length / totalVotersCount) * 100)}%`
                  : '0%'}
              </span>
            </div>
          </div>

          <div className="lg:col-span-8 rounded-2xl bg-[#1e293b] border border-slate-700/80 p-6">
            <div className="flex items-center justify-between gap-2 mb-4">
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <Clock className="w-4 h-4 text-blue-400" />
                <span>5 Kehadiran Terakhir</span>
              </h2>
              <span className="text-xs text-slate-400">Realtime</span>
            </div>

            {recentCheckIns.length === 0 ? (
              <div className="py-8 text-center text-sm text-slate-400">
                Belum ada pemilih yang tercatat hadir hari ini.
              </div>
            ) : (
              <div className="divide-y divide-slate-800">
                {recentCheckIns.map((item) => {
                  const matchedVoter = votersMap.get(item.voterNumber);
                  const nomorPemilih =
                    matchedVoter && matchedVoter.category !== 'siswa'
                      ? matchedVoter.nomorPemilih
                      : '';
                  return (
                    <div
                      key={item.id}
                      className="py-3 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-white truncate">
                          {nomorPemilih && (
                            <span className="font-mono-num text-emerald-400 mr-2">
                              [{nomorPemilih}]
                            </span>
                          )}
                          {item.name}
                        </div>
                        <div className="text-xs text-slate-400">
                          <span className="font-mono-num">
                            {matchedVoter ? getDisplayNipNik(matchedVoter) || '—' : item.voterNumber}
                          </span>{' '}
                          · {item.classOrRole} · {getCategoryLabel(item.category)}
                        </div>
                      </div>
                      <div className="flex items-center gap-3 text-xs shrink-0">
                        <span className="text-slate-400 uppercase font-mono-num">
                          {item.method === 'qr' ? 'QR' : 'Manual'}
                        </span>
                        <span className="font-mono-num font-bold text-emerald-400">
                          {formatTimeHHMM(item.checkedInAt)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
};
