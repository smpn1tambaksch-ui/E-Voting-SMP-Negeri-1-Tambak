import React, { useEffect, useMemo, useState } from 'react';
import { doc, serverTimestamp, setDoc, writeBatch } from 'firebase/firestore';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  MapPin,
  Plus,
  Save,
  Trash2,
  Users,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../../firebase';
import {
  AttendanceRecord,
  ElectionSettings,
  TpsColorKey,
  TpsConfig,
  Voter,
} from '../../types';
import {
  buildSettingsWritePayload,
  getEffectiveTpsList,
  getTpsColorMeta,
  getTpsLabel,
  TPS_COLOR_OPTIONS,
} from '../../utils/tpsUtils';

interface AdminTpsSectionProps {
  settings: ElectionSettings;
  voters: Voter[];
  attendance: AttendanceRecord[];
}

interface PendingAssignmentAction {
  title: string;
  description: string;
  updates: Array<{ voterId: string; assignedTpsId: string }>;
}

function extractGradeLevel(classOrRole: string): '7' | '8' | '9' | null {
  const s = classOrRole.trim().toUpperCase();
  if (/^(KELAS\s*)?(7|VII)([^I0-9]|$)/.test(s)) return '7';
  if (/^(KELAS\s*)?(8|VIII)([^I0-9]|$)/.test(s)) return '8';
  if (/^(KELAS\s*)?(9|IX)([^0-9]|$)/.test(s)) return '9';
  return null;
}

/**
 * Menu Admin "TPS":
 * 1. Kelola daftar TPS (1-6 TPS), ubah nama, warna, serta salin link cepat /absen?tps=N
 * 2. Pembagian TPS arahan untuk Siswa (per angkatan 7/8/9 atau per kelas) & Non-Siswa (Guru / Tenaga Kependidikan)
 * 3. Ringkasan jumlah pemilih arahan & daftar hadir per TPS
 */
export const AdminTpsSection: React.FC<AdminTpsSectionProps> = ({
  settings,
  voters,
  attendance,
}) => {
  const savedTpsList = useMemo(() => getEffectiveTpsList(settings), [settings]);

  const [draftTpsList, setDraftTpsList] = useState<TpsConfig[]>(savedTpsList);
  const [savingTpsList, setSavingTpsList] = useState(false);
  const [tpsFeedback, setTpsFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [copiedTpsId, setCopiedTpsId] = useState<string | null>(null);

  // Sinkronkan draft saat settings/election diperbarui dari Firestore
  useEffect(() => {
    setDraftTpsList(savedTpsList);
  }, [savedTpsList]);

  const hasUnsavedTpsChanges = useMemo(() => {
    return JSON.stringify(draftTpsList) !== JSON.stringify(savedTpsList);
  }, [draftTpsList, savedTpsList]);

  // State pembagian TPS arahan
  const [gradeTargets, setGradeTargets] = useState<Record<'7' | '8' | '9', string>>({
    '7': '',
    '8': '',
    '9': '',
  });
  const [classTargets, setClassTargets] = useState<Record<string, string>>({});
  const [guruTarget, setGuruTarget] = useState<string>('');
  const [tendikTarget, setTendikTarget] = useState<string>('');

  const [assigning, setAssigning] = useState(false);
  const [assignFeedback, setAssignFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<PendingAssignmentAction | null>(null);

  // Daftar kelas siswa yang unik, diurutkan alami (7A, 7B, 8A, ...)
  const distinctClasses = useMemo(() => {
    const map = new Map<string, Voter[]>();
    voters.forEach((v) => {
      if (v.category === 'siswa') {
        const cls = (v.classOrRole || 'Tanpa Kelas').trim();
        const arr = map.get(cls) || [];
        arr.push(v);
        map.set(cls, arr);
      }
    });
    return Array.from(map.entries())
      .map(([className, list]) => ({ className, voters: list }))
      .sort((a, b) =>
        a.className.localeCompare(b.className, 'id', { numeric: true, sensitivity: 'base' })
      );
  }, [voters]);

  // Statistik arahan & kehadiran saat ini per TPS
  const tpsSummary = useMemo(() => {
    const validIds = new Set(savedTpsList.map((t) => t.id));
    const assignedCounts = new Map<string, number>();
    const attendanceCounts = new Map<string, number>();
    let unassignedCount = 0;

    savedTpsList.forEach((t) => {
      assignedCounts.set(t.id, 0);
      attendanceCounts.set(t.id, 0);
    });

    voters.forEach((v) => {
      const aId = (v.assignedTpsId || '').trim();
      if (aId && validIds.has(aId)) {
        assignedCounts.set(aId, (assignedCounts.get(aId) || 0) + 1);
      } else {
        unassignedCount += 1;
      }
    });

    attendance.forEach((att) => {
      const tId = (att.tpsId || '').trim();
      if (tId && validIds.has(tId)) {
        attendanceCounts.set(tId, (attendanceCounts.get(tId) || 0) + 1);
      }
    });

    return { assignedCounts, attendanceCounts, unassignedCount };
  }, [savedTpsList, voters, attendance]);

  const summarizeGroupTps = (groupVoters: Voter[]) => {
    if (groupVoters.length === 0) return 'Belum ada pemilih';
    const counts = new Map<string, number>();
    groupVoters.forEach((v) => {
      const key = v.assignedTpsId && savedTpsList.some((t) => t.id === v.assignedTpsId)
        ? getTpsLabel(v.assignedTpsId, savedTpsList)
        : 'Belum diatur';
      counts.set(key, (counts.get(key) || 0) + 1);
    });
    return Array.from(counts.entries())
      .map(([label, n]) => `${label} (${n})`)
      .join(', ');
  };

  const handleUpdateDraftName = (id: string, name: string) => {
    setDraftTpsList((prev) => prev.map((t) => (t.id === id ? { ...t, name } : t)));
  };

  const handleUpdateDraftColor = (id: string, color: TpsColorKey) => {
    setDraftTpsList((prev) => prev.map((t) => (t.id === id ? { ...t, color } : t)));
  };

  const handleAddTps = () => {
    if (draftTpsList.length >= 6) return;
    const usedIds = new Set(draftTpsList.map((t) => t.id));
    let nextNum = draftTpsList.length + 1;
    while (usedIds.has(`tps_${nextNum}`)) {
      nextNum += 1;
    }
    const usedColors = new Set(draftTpsList.map((t) => t.color));
    const nextColor =
      TPS_COLOR_OPTIONS.find((c) => !usedColors.has(c.key))?.key ||
      TPS_COLOR_OPTIONS[draftTpsList.length % TPS_COLOR_OPTIONS.length].key;

    setDraftTpsList((prev) => [
      ...prev,
      {
        id: `tps_${nextNum}`,
        name: `TPS ${nextNum}`,
        color: nextColor,
      },
    ]);
    setTpsFeedback(null);
  };

  const handleRemoveTps = (id: string) => {
    if (draftTpsList.length <= 1) return;
    setDraftTpsList((prev) => prev.filter((t) => t.id !== id));
    setTpsFeedback(null);
  };

  const handleCopyQuickLink = async (tpsIndex: number, tpsId: string) => {
    const link = `${window.location.origin}/absen?tps=${tpsIndex + 1}`;
    try {
      await navigator.clipboard.writeText(link);
      setCopiedTpsId(tpsId);
      window.setTimeout(() => {
        setCopiedTpsId((cur) => (cur === tpsId ? null : cur));
      }, 2000);
    } catch {
      setTpsFeedback({
        type: 'error',
        message: `Salin manual link berikut: ${link}`,
      });
    }
  };

  const handleSaveTpsList = async (e: React.FormEvent) => {
    e.preventDefault();
    setTpsFeedback(null);

    const cleaned: TpsConfig[] = draftTpsList.map((t, idx) => ({
      id: t.id,
      name: (t.name.trim() || `TPS ${idx + 1}`).slice(0, 40),
      color: t.color,
    }));

    if (cleaned.length < 1 || cleaned.length > 6) {
      setTpsFeedback({
        type: 'error',
        message: 'Jumlah TPS harus antara 1 sampai 6.',
      });
      return;
    }

    setSavingTpsList(true);
    try {
      await setDoc(
        doc(db, 'settings', 'election'),
        buildSettingsWritePayload(settings, { tpsList: cleaned })
      );
      setTpsFeedback({
        type: 'success',
        message: 'Daftar TPS tersimpan dan langsung aktif di semua meja registrasi & laporan.',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTpsFeedback({
        type: 'error',
        message: `Gagal menyimpan daftar TPS: ${msg}`,
      });
      handleFirestoreError(err, OperationType.WRITE, 'settings/election');
    } finally {
      setSavingTpsList(false);
    }
  };

  // Eksekusi batch pembaruan assignedTpsId pada koleksi voters
  const executeVoterTpsUpdates = async (action: PendingAssignmentAction) => {
    if (action.updates.length === 0) {
      setAssignFeedback({
        type: 'success',
        message: 'Seluruh pemilih pada kelompok tersebut sudah memiliki arahan TPS yang sama.',
      });
      return;
    }

    setAssigning(true);
    setAssignFeedback(null);
    let updatedCount = 0;

    try {
      for (let i = 0; i < action.updates.length; i += 400) {
        const chunk = action.updates.slice(i, i + 400);
        const batch = writeBatch(db);
        chunk.forEach(({ voterId, assignedTpsId }) => {
          batch.update(doc(db, 'voters', voterId), {
            assignedTpsId,
            updatedAt: serverTimestamp(),
          });
        });
        await batch.commit();
        updatedCount += chunk.length;
      }

      setAssignFeedback({
        type: 'success',
        message: `${action.title}: berhasil memperbarui TPS arahan untuk ${updatedCount} pemilih. Daftar hadir dan suara yang sudah masuk tidak berubah.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAssignFeedback({
        type: 'error',
        message: `Gagal memperbarui pembagian TPS: ${msg}`,
      });
    } finally {
      setAssigning(false);
      setPendingConfirm(null);
    }
  };

  const requestAssignmentAction = (action: PendingAssignmentAction) => {
    setAssignFeedback(null);
    if (action.updates.length === 0) {
      setAssignFeedback({
        type: 'success',
        message: 'Tidak ada perubahan arahan TPS yang perlu diterapkan.',
      });
      return;
    }

    if (settings.isElectionOpen) {
      setPendingConfirm(action);
      return;
    }
    void executeVoterTpsUpdates(action);
  };

  const handleApplyGrade = (grade: '7' | '8' | '9') => {
    const targetVal = gradeTargets[grade];
    if (!targetVal) return;
    const nextTpsId = targetVal === '__CLEAR__' ? '' : targetVal;
    const groupVoters = voters.filter(
      (v) => v.category === 'siswa' && extractGradeLevel(v.classOrRole) === grade
    );
    const updates = groupVoters
      .filter((v) => (v.assignedTpsId || '') !== nextTpsId)
      .map((v) => ({ voterId: v.id, assignedTpsId: nextTpsId }));

    requestAssignmentAction({
      title: `Angkatan Kelas ${grade}`,
      description:
        nextTpsId === ''
          ? `Mengosongkan TPS arahan untuk ${updates.length} siswa Kelas ${grade}`
          : `Mengarahkan ${updates.length} siswa Kelas ${grade} ke ${getTpsLabel(nextTpsId, savedTpsList)}`,
      updates,
    });
  };

  const handleApplyClass = (className: string, groupVoters: Voter[]) => {
    const targetVal = classTargets[className];
    if (!targetVal) return;
    const nextTpsId = targetVal === '__CLEAR__' ? '' : targetVal;
    const updates = groupVoters
      .filter((v) => (v.assignedTpsId || '') !== nextTpsId)
      .map((v) => ({ voterId: v.id, assignedTpsId: nextTpsId }));

    requestAssignmentAction({
      title: `Kelas ${className}`,
      description:
        nextTpsId === ''
          ? `Mengosongkan TPS arahan untuk ${updates.length} siswa kelas ${className}`
          : `Mengarahkan ${updates.length} siswa kelas ${className} ke ${getTpsLabel(nextTpsId, savedTpsList)}`,
      updates,
    });
  };

  const handleApplyAllClassDrafts = () => {
    const updates: Array<{ voterId: string; assignedTpsId: string }> = [];
    distinctClasses.forEach(({ className, voters: list }) => {
      const targetVal = classTargets[className];
      if (!targetVal) return;
      const nextTpsId = targetVal === '__CLEAR__' ? '' : targetVal;
      list.forEach((v) => {
        if ((v.assignedTpsId || '') !== nextTpsId) {
          updates.push({ voterId: v.id, assignedTpsId: nextTpsId });
        }
      });
    });

    requestAssignmentAction({
      title: 'Pembagian TPS per Kelas',
      description: `Memperbarui TPS arahan untuk ${updates.length} siswa sesuai pilihan kelas yang diisi`,
      updates,
    });
  };

  const handleApplyNonStudent = (category: 'guru' | 'karyawan') => {
    const targetVal = category === 'guru' ? guruTarget : tendikTarget;
    if (!targetVal) return;
    const nextTpsId = targetVal === '__CLEAR__' ? '' : targetVal;
    const label = category === 'guru' ? 'Guru' : 'Tenaga Kependidikan';

    const updates = voters
      .filter((v) => v.category === category && (v.assignedTpsId || '') !== nextTpsId)
      .map((v) => ({ voterId: v.id, assignedTpsId: nextTpsId }));

    requestAssignmentAction({
      title: label,
      description:
        nextTpsId === ''
          ? `Mengosongkan TPS arahan untuk ${updates.length} pemilih ${label}`
          : `Mengarahkan ${updates.length} pemilih ${label} ke ${getTpsLabel(nextTpsId, savedTpsList)}`,
      updates,
    });
  };

  const guruVoters = useMemo(() => voters.filter((v) => v.category === 'guru'), [voters]);
  const tendikVoters = useMemo(() => voters.filter((v) => v.category === 'karyawan'), [voters]);

  const hasPendingClassDrafts = useMemo(
    () => Object.values(classTargets).some((v) => Boolean(v)),
    [classTargets]
  );

  return (
    <div className="space-y-6">
      {/* Bagian 1: Ringkasan TPS & Link Meja Registrasi */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {savedTpsList.map((tps, idx) => {
          const color = getTpsColorMeta(tps.color);
          const assigned = tpsSummary.assignedCounts.get(tps.id) || 0;
          const checkedIn = tpsSummary.attendanceCounts.get(tps.id) || 0;
          return (
            <div
              key={tps.id}
              className={`rounded-2xl bg-[#1e293b] border border-slate-700/80 border-l-4 ${color.borderLeftClass} p-4 space-y-2`}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg border text-xs font-extrabold ${color.badgeClass}`}
                >
                  <span className={`w-2 h-2 rounded-full ${color.dotClass}`} />
                  {tps.name}
                </span>
                <span className="text-[11px] font-mono-num text-slate-400">
                  ?tps={idx + 1}
                </span>
              </div>
              <div className="flex items-baseline justify-between text-xs text-slate-300 pt-1">
                <span>Pemilih arahan</span>
                <span className="font-mono-num font-bold text-white text-base">
                  {assigned}
                </span>
              </div>
              <div className="flex items-baseline justify-between text-xs text-slate-400">
                <span>Hadir di meja ini</span>
                <span className="font-mono-num font-bold text-emerald-400">
                  {checkedIn}
                </span>
              </div>
            </div>
          );
        })}

        <div className="rounded-2xl bg-[#1e293b] border border-slate-700/80 p-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg border border-slate-600 bg-slate-800 text-slate-300 text-xs font-bold">
              Belum Diatur TPS
            </span>
          </div>
          <div className="flex items-baseline justify-between text-xs text-slate-300 pt-1">
            <span>Pemilih tanpa arahan</span>
            <span className="font-mono-num font-bold text-amber-300 text-base">
              {tpsSummary.unassignedCount}
            </span>
          </div>
          <div className="text-[11px] text-slate-400">
            Dapat absen di meja TPS mana saja.
          </div>
        </div>
      </section>

      {/* Bagian 2: Kelola Daftar TPS (1–6 TPS, Nama, Warna, Link Cepat) */}
      <form
        onSubmit={handleSaveTpsList}
        className="bg-[#1e293b] border border-slate-700/80 rounded-2xl p-6 space-y-5"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-500/15 border border-blue-500/35 flex items-center justify-center text-blue-400 shrink-0">
              <MapPin className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">Daftar TPS &amp; Link Meja Registrasi</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Atur hingga 6 TPS dengan nama dan warna berbeda. Bilik suara melayani seluruh pemilih tanpa terkunci TPS.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={draftTpsList.length >= 6}
            onClick={handleAddTps}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold cursor-pointer shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>Tambah TPS ({draftTpsList.length}/6)</span>
          </button>
        </div>

        <div className="space-y-3">
          {draftTpsList.map((tps, idx) => {
            const colorMeta = getTpsColorMeta(tps.color);
            const quickPath = `/absen?tps=${idx + 1}`;
            return (
              <div
                key={tps.id}
                className="rounded-xl bg-[#0f172a] border border-slate-700/80 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
              >
                <div className="flex flex-col sm:flex-row sm:items-center gap-3 flex-1 min-w-0">
                  <div className="flex items-center gap-2.5 shrink-0">
                    <span
                      className={`w-3.5 h-3.5 rounded-full ${colorMeta.dotClass}`}
                      aria-hidden="true"
                    />
                    <span className="font-mono-num text-xs font-bold text-slate-400 w-10">
                      #{idx + 1}
                    </span>
                  </div>

                  <div className="flex-1 min-w-0">
                    <input
                      type="text"
                      maxLength={40}
                      required
                      value={tps.name}
                      onChange={(e) => handleUpdateDraftName(tps.id, e.target.value)}
                      placeholder={`TPS ${idx + 1}`}
                      aria-label={`Nama TPS ${idx + 1}`}
                      className="w-full px-3.5 py-2 rounded-xl bg-[#1e293b] border border-slate-700 focus:border-blue-500 text-white text-sm font-semibold outline-none"
                    />
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap">
                    {TPS_COLOR_OPTIONS.map((opt) => {
                      const active = tps.color === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => handleUpdateDraftColor(tps.id, opt.key)}
                          title={opt.label}
                          aria-label={`Pilih warna ${opt.label} untuk ${tps.name}`}
                          className={`w-7 h-7 rounded-lg flex items-center justify-center border transition-all cursor-pointer ${
                            active
                              ? 'border-white scale-110 shadow-md'
                              : 'border-slate-700 opacity-70 hover:opacity-100'
                          }`}
                          style={{ backgroundColor: opt.hex }}
                        >
                          {active && <Check className="w-3.5 h-3.5 text-white drop-shadow" />}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex items-center justify-between lg:justify-end gap-2.5 flex-wrap shrink-0">
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#1e293b] border border-slate-700 text-xs text-slate-300 font-mono-num">
                    <span>{quickPath}</span>
                    <button
                      type="button"
                      onClick={() => void handleCopyQuickLink(idx, tps.id)}
                      title="Salin tautan meja registrasi"
                      className="text-blue-400 hover:text-blue-300 cursor-pointer ml-1"
                    >
                      {copiedTpsId === tps.id ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <a
                      href={quickPath}
                      target="_blank"
                      rel="noreferrer"
                      title="Buka di tab baru"
                      className="text-slate-400 hover:text-white ml-0.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>

                  <button
                    type="button"
                    disabled={draftTpsList.length <= 1}
                    onClick={() => handleRemoveTps(tps.id)}
                    title={
                      draftTpsList.length <= 1
                        ? 'Minimal harus ada 1 TPS'
                        : `Hapus ${tps.name}`
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 disabled:opacity-35 disabled:cursor-not-allowed border border-rose-500/30 text-rose-300 text-xs font-semibold cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Hapus</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {tpsFeedback && (
          <div
            className={`rounded-xl p-3.5 text-xs flex items-center gap-2 border ${
              tpsFeedback.type === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-200'
                : 'bg-rose-500/10 border-rose-500/40 text-rose-200'
            }`}
          >
            {tpsFeedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            )}
            <span>{tpsFeedback.message}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="text-xs text-slate-400">
            Mode validasi aktif:{' '}
            <strong className="text-white">
              {settings.tpsEnforcementMode === 'strict' ? 'Wajib sesuai TPS' : 'Peringatan'}
            </strong>{' '}
            · Batas privasi rekap:{' '}
            <strong className="text-white font-mono-num">
              {settings.tpsMinVotesDisplay ?? 20}
            </strong>{' '}
            suara (ubah di menu Pengaturan).
          </div>

          <button
            type="submit"
            disabled={savingTpsList}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-sm font-bold cursor-pointer"
          >
            <Save className="w-4 h-4" />
            <span>
              {savingTpsList
                ? 'Menyimpan...'
                : hasUnsavedTpsChanges
                ? 'Simpan Perubahan TPS*'
                : 'Simpan Daftar TPS'}
            </span>
          </button>
        </div>
      </form>

      {/* Bagian 3: Pembagian TPS Arahan Pemilih */}
      <section className="bg-[#1e293b] border border-slate-700/80 rounded-2xl p-6 space-y-6">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center text-emerald-400 shrink-0">
            <Users className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-white">Pembagian TPS Arahan Pemilih</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Tetapkan TPS arahan massal berdasarkan Angkatan, Kelas, atau kelompok Guru &amp; Tenaga Kependidikan. Kartu QR Undangan menampilkan TPS arahan ini.
            </p>
          </div>
        </div>

        {assignFeedback && (
          <div
            className={`rounded-xl p-3.5 text-xs flex items-center gap-2 border ${
              assignFeedback.type === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-200'
                : 'bg-rose-500/10 border-rose-500/40 text-rose-200'
            }`}
          >
            {assignFeedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            )}
            <span>{assignFeedback.message}</span>
          </div>
        )}

        {/* Siswa per Angkatan */}
        <div className="space-y-3">
          <h3 className="text-sm font-bold text-white">Siswa — Pembagian Cepat per Angkatan</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {(['7', '8', '9'] as const).map((grade) => {
              const gradeVoters = voters.filter(
                (v) => v.category === 'siswa' && extractGradeLevel(v.classOrRole) === grade
              );
              return (
                <div
                  key={grade}
                  className="rounded-xl bg-[#0f172a] border border-slate-700/80 p-4 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-extrabold text-white">Kelas {grade}</span>
                    <span className="font-mono-num text-xs text-slate-400">
                      {gradeVoters.length} siswa
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400 min-h-[30px]">
                    Saat ini: <span className="text-slate-200">{summarizeGroupTps(gradeVoters)}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={gradeTargets[grade]}
                      onChange={(e) =>
                        setGradeTargets((prev) => ({ ...prev, [grade]: e.target.value }))
                      }
                      aria-label={`Pilih TPS untuk angkatan Kelas ${grade}`}
                      className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#1e293b] border border-slate-700 text-xs text-white outline-none focus:border-blue-500"
                    >
                      <option value="">-- Pilih TPS --</option>
                      {savedTpsList.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                      <option value="__CLEAR__">Kosongkan Arahan</option>
                    </select>
                    <button
                      type="button"
                      disabled={assigning || !gradeTargets[grade] || gradeVoters.length === 0}
                      onClick={() => handleApplyGrade(grade)}
                      className="px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-bold cursor-pointer shrink-0"
                    >
                      Terapkan
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Siswa per Kelas Spesifik */}
        <div className="space-y-3 pt-2 border-t border-slate-700/70">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-white">Siswa — Pembagian per Kelas</h3>
              <p className="text-xs text-slate-400">
                Gunakan jika dalam satu angkatan dibagi ke beberapa TPS (misal 7A–7D ke TPS 1, 7E–7H ke TPS 2).
              </p>
            </div>
            {distinctClasses.length > 0 && (
              <button
                type="button"
                disabled={assigning || !hasPendingClassDrafts}
                onClick={handleApplyAllClassDrafts}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold cursor-pointer"
              >
                Terapkan Semua Kelas Terpilih
              </button>
            )}
          </div>

          {distinctClasses.length === 0 ? (
            <div className="rounded-xl bg-[#0f172a] border border-slate-800 p-4 text-xs text-slate-400">
              Belum ada data pemilih siswa.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {distinctClasses.map(({ className, voters: list }) => (
                <div
                  key={className}
                  className="rounded-xl bg-[#0f172a] border border-slate-700/80 p-3.5 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-sm text-white">{className}</span>
                    <span className="text-[11px] font-mono-num text-slate-400">
                      {list.length} siswa
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400 truncate" title={summarizeGroupTps(list)}>
                    Saat ini: <span className="text-slate-200">{summarizeGroupTps(list)}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={classTargets[className] || ''}
                      onChange={(e) =>
                        setClassTargets((prev) => ({
                          ...prev,
                          [className]: e.target.value,
                        }))
                      }
                      aria-label={`Pilih TPS untuk kelas ${className}`}
                      className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-[#1e293b] border border-slate-700 text-xs text-white outline-none focus:border-blue-500"
                    >
                      <option value="">-- Pilih TPS --</option>
                      {savedTpsList.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                      <option value="__CLEAR__">Kosongkan Arahan</option>
                    </select>
                    <button
                      type="button"
                      disabled={assigning || !classTargets[className]}
                      onClick={() => handleApplyClass(className, list)}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-700 hover:bg-blue-600 disabled:opacity-40 text-white text-xs font-bold cursor-pointer shrink-0"
                    >
                      Atur
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Non-Siswa (Guru & Tenaga Kependidikan) */}
        <div className="space-y-3 pt-2 border-t border-slate-700/70">
          <h3 className="text-sm font-bold text-white">Non-Siswa (Guru &amp; Tenaga Kependidikan)</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-xl bg-[#0f172a] border border-slate-700/80 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-extrabold text-white">
                  Guru (termasuk Kepala/Wakil Sekolah)
                </span>
                <span className="font-mono-num text-xs text-slate-400">
                  {guruVoters.length} pemilih
                </span>
              </div>
              <div className="text-[11px] text-slate-400">
                Saat ini: <span className="text-slate-200">{summarizeGroupTps(guruVoters)}</span>
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={guruTarget}
                  onChange={(e) => setGuruTarget(e.target.value)}
                  aria-label="Pilih TPS untuk kelompok Guru"
                  className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#1e293b] border border-slate-700 text-xs text-white outline-none focus:border-blue-500"
                >
                  <option value="">-- Pilih TPS --</option>
                  {savedTpsList.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                  <option value="__CLEAR__">Kosongkan Arahan</option>
                </select>
                <button
                  type="button"
                  disabled={assigning || !guruTarget || guruVoters.length === 0}
                  onClick={() => handleApplyNonStudent('guru')}
                  className="px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-bold cursor-pointer shrink-0"
                >
                  Terapkan
                </button>
              </div>
            </div>

            <div className="rounded-xl bg-[#0f172a] border border-slate-700/80 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-extrabold text-white">Tenaga Kependidikan</span>
                <span className="font-mono-num text-xs text-slate-400">
                  {tendikVoters.length} pemilih
                </span>
              </div>
              <div className="text-[11px] text-slate-400">
                Saat ini: <span className="text-slate-200">{summarizeGroupTps(tendikVoters)}</span>
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={tendikTarget}
                  onChange={(e) => setTendikTarget(e.target.value)}
                  aria-label="Pilih TPS untuk kelompok Tenaga Kependidikan"
                  className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#1e293b] border border-slate-700 text-xs text-white outline-none focus:border-blue-500"
                >
                  <option value="">-- Pilih TPS --</option>
                  {savedTpsList.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                  <option value="__CLEAR__">Kosongkan Arahan</option>
                </select>
                <button
                  type="button"
                  disabled={assigning || !tendikTarget || tendikVoters.length === 0}
                  onClick={() => handleApplyNonStudent('karyawan')}
                  className="px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-bold cursor-pointer shrink-0"
                >
                  Terapkan
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Modal Konfirmasi Jika Mengubah Pembagian Saat Pemilihan Berlangsung */}
      {pendingConfirm && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Konfirmasi Ubah Pembagian TPS Saat Pemilihan Dibuka"
        >
          <div className="bg-[#1e293b] border border-amber-500/50 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/40 flex items-center justify-center text-amber-400 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">
                  Pemilihan Sedang Berlangsung
                </h3>
                <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                  {pendingConfirm.description}.
                </p>
              </div>
            </div>

            <div className="rounded-xl bg-amber-500/10 border border-amber-500/35 p-3 text-xs text-amber-200 leading-relaxed">
              Perubahan TPS arahan hanya berlaku untuk pencatatan kehadiran berikutnya.{' '}
              <strong>
                Daftar hadir dan suara yang sudah tercatat sebelumnya TIDAK akan berubah.
              </strong>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={assigning}
                onClick={() => setPendingConfirm(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={assigning}
                onClick={() => void executeVoterTpsUpdates(pendingConfirm)}
                className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
              >
                {assigning ? 'Memperbarui...' : 'Ya, Terapkan Perubahan'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
