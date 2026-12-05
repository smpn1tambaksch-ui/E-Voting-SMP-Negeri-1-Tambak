import React, { useMemo, useState } from 'react';
import { deleteDoc, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Download,
  Printer,
  Search,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  UserX,
  X,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../../firebase';
import {
  AttendanceRecord,
  DEFAULT_SETTINGS,
  ElectionSettings,
  Voter,
  VoterCategory,
} from '../../types';
import { exportAttendanceToCsv, formatTimeHHMM } from '../../utils/qrUtils';
import {
  getEffectiveTpsList,
  getTpsById,
  getTpsColorMeta,
  getTpsLabel,
} from '../../utils/tpsUtils';
import {
  getCategoryLabel,
  getDisplayNipNik,
  matchesVoterSearch,
  sortVotersList,
} from '../../utils/voterLookup';
import { AnimatedNumber } from '../AnimatedNumber';

interface AdminAttendanceSectionProps {
  voters: Voter[];
  attendance: AttendanceRecord[];
  schoolName: string;
  settings?: ElectionSettings;
  currentUserId: string;
  isSuperAdmin: boolean;
}

type AttendanceStatusFilter =
  | 'all'
  | 'checked-in'
  | 'not-checked-in'
  | 'checked-in-not-voted';

/**
 * Menu Admin "Daftar Hadir" realtime:
 * - Ringkasan total pemilih, sudah hadir, belum hadir, hadir tapi belum memilih, beda TPS, serta % per kategori
 * - Tabel lengkap dengan kolom Nomor Pemilih, TPS Meja, pencarian, filter kategori, kelas, status, dan filter TPS
 * - Aksi admin: Catat Hadir Manual (pilih TPS), Ubah TPS, dan Batalkan Kehadiran (dengan peringatan suara tetap aman)
 * - Ekspor CSV dan cetak daftar hadir A4
 */
export const AdminAttendanceSection: React.FC<AdminAttendanceSectionProps> = ({
  voters,
  attendance,
  schoolName,
  settings = DEFAULT_SETTINGS,
  currentUserId,
  isSuperAdmin,
}) => {
  const [categoryFilter, setCategoryFilter] = useState<'all' | VoterCategory>('all');
  const [classFilter, setClassFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<AttendanceStatusFilter>('all');
  const [tpsFilter, setTpsFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const tpsList = useMemo(() => getEffectiveTpsList(settings), [settings]);

  const [confirmAction, setConfirmAction] = useState<{
    type: 'check-in' | 'cancel' | 'edit-tps';
    voter: Voter;
    attendance?: AttendanceRecord;
  } | null>(null);
  const [selectedActionTpsId, setSelectedActionTpsId] = useState<string>('');
  const [actionBusy, setActionBusy] = useState(false);

  const attendanceMap = useMemo(() => {
    const map = new Map<string, AttendanceRecord>();
    attendance.forEach((rec) => map.set(rec.voterNumber, rec));
    return map;
  }, [attendance]);

  const summary = useMemo(() => {
    const total = voters.length;
    let checkedIn = 0;
    let checkedInNotVoted = 0;
    let differentTpsCount = 0;

    const byCat: Record<VoterCategory, { total: number; present: number }> = {
      siswa: { total: 0, present: 0 },
      guru: { total: 0, present: 0 },
      karyawan: { total: 0, present: 0 },
    };

    voters.forEach((v) => {
      byCat[v.category].total += 1;
      const att = attendanceMap.get(v.id);
      if (att) {
        checkedIn += 1;
        byCat[v.category].present += 1;
        if (!v.hasVoted) {
          checkedInNotVoted += 1;
        }
        if (att.isDifferentTps) {
          differentTpsCount += 1;
        }
      }
    });

    const pct = (part: number, whole: number) =>
      whole > 0 ? Math.round((part / whole) * 100) : 0;

    return {
      total,
      checkedIn,
      notCheckedIn: total - checkedIn,
      checkedInNotVoted,
      differentTpsCount,
      siswaPct: pct(byCat.siswa.present, byCat.siswa.total),
      guruPct: pct(byCat.guru.present, byCat.guru.total),
      karyawanPct: pct(byCat.karyawan.present, byCat.karyawan.total),
      byCat,
    };
  }, [voters, attendanceMap]);

  const classOptions = useMemo(() => {
    const set = new Set<string>();
    voters.forEach((v) => {
      if (categoryFilter === 'all' || v.category === categoryFilter) {
        if (v.classOrRole) set.add(v.classOrRole);
      }
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'id'));
  }, [voters, categoryFilter]);

  const filteredRows = useMemo(() => {
    const matchingVoters = voters
      .filter((voter) => (categoryFilter === 'all' ? true : voter.category === categoryFilter))
      .filter((voter) => (classFilter === 'all' ? true : voter.classOrRole === classFilter))
      .filter((voter) => {
        const att = attendanceMap.get(voter.id);
        if (statusFilter === 'checked-in') return Boolean(att);
        if (statusFilter === 'not-checked-in') return !att;
        if (statusFilter === 'checked-in-not-voted') return Boolean(att) && !voter.hasVoted;
        return true;
      })
      .filter((voter) => {
        if (tpsFilter === 'all') return true;
        const att = attendanceMap.get(voter.id);
        if (tpsFilter === 'diff-tps') return Boolean(att?.isDifferentTps);
        if (tpsFilter === 'no-tps') return Boolean(att && !att.tpsId);
        // Cocokkan dengan TPS Meja (jika sudah hadir) atau TPS Arahan (jika belum hadir)
        return att ? att.tpsId === tpsFilter : voter.assignedTpsId === tpsFilter;
      })
      .filter((voter) => matchesVoterSearch(voter, searchQuery));

    const sortedVoters = sortVotersList(matchingVoters);
    return sortedVoters.map((voter) => ({
      voter,
      attendance: attendanceMap.get(voter.id),
    }));
  }, [voters, attendanceMap, categoryFilter, classFilter, statusFilter, tpsFilter, searchQuery]);

  // Pengelompokan untuk layout Cetak Daftar Hadir A4
  const groupedForPrint = useMemo(() => {
    const groups = new Map<string, typeof filteredRows>();
    filteredRows.forEach((row) => {
      const key =
        row.voter.category === 'siswa'
          ? row.voter.classOrRole || 'Siswa'
          : row.voter.jabatanKelompok || getCategoryLabel(row.voter.category);
      const list = groups.get(key) ?? [];
      list.push(row);
      groups.set(key, list);
    });
    return Array.from(groups.entries());
  }, [filteredRows]);

  const openActionModal = (
    type: 'check-in' | 'cancel' | 'edit-tps',
    voter: Voter,
    att?: AttendanceRecord
  ) => {
    const fallbackTps = tpsList[0]?.id || 'tps_1';
    if (type === 'edit-tps') {
      setSelectedActionTpsId(att?.tpsId || voter.assignedTpsId || fallbackTps);
    } else if (type === 'check-in') {
      setSelectedActionTpsId(
        voter.assignedTpsId && getTpsById(voter.assignedTpsId, tpsList)
          ? voter.assignedTpsId
          : fallbackTps
      );
    }
    setConfirmAction({ type, voter, attendance: att });
  };

  const handleConfirmAdminAction = async () => {
    if (!confirmAction || !isSuperAdmin) return;
    const { type, voter } = confirmAction;

    setActionBusy(true);
    try {
      const ref = doc(db, 'attendance', voter.id);
      if (type === 'check-in') {
        const chosenTpsId = selectedActionTpsId || tpsList[0]?.id || 'tps_1';
        const assignedTpsId = voter.assignedTpsId || '';
        const isDifferentTps = Boolean(assignedTpsId && assignedTpsId !== chosenTpsId);
        await setDoc(ref, {
          voterNumber: voter.id,
          name: voter.name,
          classOrRole: voter.classOrRole,
          category: voter.category,
          tpsId: chosenTpsId,
          assignedTpsId,
          isDifferentTps,
          checkedInAt: serverTimestamp(),
          checkedInBy: currentUserId,
          method: 'manual',
        });
      } else if (type === 'edit-tps') {
        const chosenTpsId = selectedActionTpsId || tpsList[0]?.id || 'tps_1';
        const assignedTpsId = voter.assignedTpsId || '';
        const isDifferentTps = Boolean(assignedTpsId && assignedTpsId !== chosenTpsId);
        await updateDoc(ref, {
          tpsId: chosenTpsId,
          assignedTpsId,
          isDifferentTps,
          updatedAt: serverTimestamp(),
          updatedBy: currentUserId,
        });
      } else {
        await deleteDoc(ref);
      }
      setConfirmAction(null);
    } catch (err) {
      handleFirestoreError(
        err,
        type === 'cancel' ? OperationType.DELETE : OperationType.WRITE,
        `attendance/${voter.id}`
      );
    } finally {
      setActionBusy(false);
    }
  };

  const todayStr = new Date().toLocaleDateString('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  return (
    <>
      {/* Tampilan Layar Dashboard (disembunyikan saat mencetak) */}
      <div className="space-y-6 print:hidden">
        {/* Ringkasan Angka Kehadiran */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <div className="rounded-2xl bg-[#1e293b] border border-slate-700/80 p-5">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold text-slate-400">Total Pemilih</span>
              <Users className="w-4 h-4 text-indigo-400" />
            </div>
            <div className="font-mono-num text-3xl font-extrabold text-white">
              <AnimatedNumber value={summary.total} />
            </div>
          </div>

          <div className="rounded-2xl bg-[#1e293b] border border-emerald-500/30 p-5">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold text-emerald-300">Sudah Hadir</span>
              <UserCheck className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="font-mono-num text-3xl font-extrabold text-white">
              <AnimatedNumber value={summary.checkedIn} />
            </div>
          </div>

          <div className="rounded-2xl bg-[#1e293b] border border-amber-500/30 p-5">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold text-amber-300">Belum Hadir</span>
              <UserX className="w-4 h-4 text-amber-400" />
            </div>
            <div className="font-mono-num text-3xl font-extrabold text-white">
              <AnimatedNumber value={summary.notCheckedIn} />
            </div>
          </div>

          <div className="rounded-2xl bg-[#1e293b] border border-blue-500/30 p-5">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold text-blue-300">Hadir, Belum Memilih</span>
              <CheckCircle2 className="w-4 h-4 text-blue-400" />
            </div>
            <div className="font-mono-num text-3xl font-extrabold text-white">
              <AnimatedNumber value={summary.checkedInNotVoted} />
            </div>
          </div>

          <div className="rounded-2xl bg-[#1e293b] border border-yellow-500/35 p-5">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold text-yellow-300">Beda TPS</span>
              <ArrowLeftRight className="w-4 h-4 text-yellow-400" />
            </div>
            <div className="font-mono-num text-3xl font-extrabold text-white">
              <AnimatedNumber value={summary.differentTpsCount} />
            </div>
          </div>
        </section>

        {/* Persentase Kehadiran Per Kategori */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {(
            [
              { key: 'siswa', label: 'Siswa', pct: summary.siswaPct, bar: 'bg-blue-500' },
              { key: 'guru', label: 'Guru', pct: summary.guruPct, bar: 'bg-emerald-500' },
              {
                key: 'karyawan',
                label: 'Tenaga Kependidikan',
                pct: summary.karyawanPct,
                bar: 'bg-amber-500',
              },
            ] as const
          ).map((item) => {
            const counts = summary.byCat[item.key];
            return (
              <div
                key={item.key}
                className="rounded-2xl bg-[#1e293b] border border-slate-700/80 p-4 space-y-2.5"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-slate-200">{item.label}</span>
                  <span className="font-mono-num text-slate-400">
                    {counts.present} / {counts.total} ({item.pct}%)
                  </span>
                </div>
                <div className="w-full h-2 rounded-full bg-[#0f172a] overflow-hidden">
                  <div
                    className={`h-full ${item.bar} transition-all duration-300`}
                    style={{ width: `${item.pct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </section>

        {/* Toolbar Filter, Pencarian, Ekspor & Cetak */}
        <section className="bg-[#1e293b] border border-slate-700/80 rounded-2xl p-5 space-y-4">
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-2">
              {(['all', 'siswa', 'guru', 'karyawan'] as const).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => {
                    setCategoryFilter(cat);
                    setClassFilter('all');
                  }}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                    categoryFilter === cat
                      ? 'bg-blue-600 text-white'
                      : 'bg-[#0f172a] border border-slate-700 text-slate-300 hover:text-white'
                  }`}
                >
                  {cat === 'all' ? 'Semua Kategori' : getCategoryLabel(cat)}
                </button>
              ))}

              <select
                value={classFilter}
                onChange={(e) => setClassFilter(e.target.value)}
                aria-label="Filter kelas atau jabatan"
                className="px-3 py-2 rounded-xl bg-[#0f172a] border border-slate-700 text-xs font-semibold text-slate-200 outline-none"
              >
                <option value="all">Semua Kelas / Jabatan</option>
                {classOptions.map((cls) => (
                  <option key={cls} value={cls}>
                    {cls}
                  </option>
                ))}
              </select>

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as AttendanceStatusFilter)}
                aria-label="Filter status kehadiran"
                className="px-3 py-2 rounded-xl bg-[#0f172a] border border-slate-700 text-xs font-semibold text-slate-200 outline-none"
              >
                <option value="all">Semua Status</option>
                <option value="checked-in">Hadir</option>
                <option value="not-checked-in">Belum Hadir</option>
                <option value="checked-in-not-voted">Hadir tapi Belum Memilih</option>
              </select>

              <select
                value={tpsFilter}
                onChange={(e) => setTpsFilter(e.target.value)}
                aria-label="Filter TPS meja registrasi"
                className="px-3 py-2 rounded-xl bg-[#0f172a] border border-slate-700 text-xs font-semibold text-slate-200 outline-none"
              >
                <option value="all">Semua TPS</option>
                {tpsList.map((tps) => (
                  <option key={tps.id} value={tps.id}>
                    {tps.name}
                  </option>
                ))}
                <option value="diff-tps">Beda TPS ({summary.differentTpsCount})</option>
                <option value="no-tps">Tanpa TPS</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  exportAttendanceToCsv(filteredRows, 'daftar-hadir-smpn1-tambak.csv', tpsList)
                }
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <Download className="w-4 h-4" />
                <span>Ekspor CSV ({filteredRows.length})</span>
              </button>

              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <Printer className="w-4 h-4" />
                <span>Cetak Daftar Hadir</span>
              </button>
            </div>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari Nomor Pemilih (001), NISN, NIP/NIK, nama lengkap, atau kelas/jabatan..."
              className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
            />
          </div>
        </section>

        {/* Tabel Daftar Hadir */}
        <section className="bg-[#1e293b] border border-slate-700/80 rounded-2xl overflow-hidden">
          {filteredRows.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-400">
              Tidak ada data pemilih yang cocok dengan filter daftar hadir.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#0f172a] text-xs uppercase text-slate-400 border-b border-slate-700/80">
                  <tr>
                    <th className="px-4 py-3.5 w-12">No</th>
                    <th className="px-4 py-3.5">Nomor Pemilih</th>
                    <th className="px-4 py-3.5">NISN / NIP / NIK</th>
                    <th className="px-4 py-3.5">Nama</th>
                    <th className="px-4 py-3.5">Jabatan / Kelas</th>
                    <th className="px-4 py-3.5">Kategori</th>
                    <th className="px-4 py-3.5">TPS</th>
                    <th className="px-4 py-3.5">Status Hadir</th>
                    <th className="px-4 py-3.5">Jam Hadir</th>
                    <th className="px-4 py-3.5">Status Memilih</th>
                    {isSuperAdmin && <th className="px-4 py-3.5 text-right">Aksi Admin</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {filteredRows.map(({ voter, attendance: att }, idx) => {
                    const actualTps = att ? getTpsById(att.tpsId, tpsList) : undefined;
                    const actualTpsColor = getTpsColorMeta(actualTps?.color);
                    const assignedTps = voter.assignedTpsId
                      ? getTpsById(voter.assignedTpsId, tpsList)
                      : undefined;
                    return (
                      <tr key={voter.id} className="hover:bg-slate-800/40 transition-colors">
                        <td className="px-4 py-3 font-mono-num text-slate-400">{idx + 1}</td>
                        <td className="px-4 py-3 font-mono-num">
                          {voter.category === 'siswa' ? (
                            <span className="text-slate-600">—</span>
                          ) : voter.nomorPemilih ? (
                            <span className="inline-flex px-2.5 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 font-bold text-xs">
                              {voter.nomorPemilih}
                            </span>
                          ) : (
                            <span className="text-slate-500">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono-num text-slate-300">
                          {getDisplayNipNik(voter) || '—'}
                        </td>
                        <td className="px-4 py-3 font-semibold text-white">{voter.name}</td>
                        <td className="px-4 py-3 text-slate-300">{voter.classOrRole}</td>
                        <td className="px-4 py-3 text-slate-300">
                          {getCategoryLabel(voter.category)}
                        </td>
                        <td className="px-4 py-3">
                          {att ? (
                            <div className="space-y-1">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                {att.tpsId ? (
                                  <span
                                    className={`inline-flex px-2 py-0.5 rounded-md border text-[11px] font-bold ${actualTpsColor.badgeClass}`}
                                  >
                                    {getTpsLabel(att.tpsId, tpsList)}
                                  </span>
                                ) : (
                                  <span className="text-xs text-slate-500">Tanpa TPS</span>
                                )}
                                {att.isDifferentTps && (
                                  <span className="inline-flex px-1.5 py-0.5 rounded-md bg-amber-500/20 border border-amber-500/50 text-amber-300 text-[10px] font-bold">
                                    Beda TPS
                                  </span>
                                )}
                              </div>
                              {att.isDifferentTps && (att.assignedTpsId || voter.assignedTpsId) && (
                                <div className="text-[11px] text-amber-200/75">
                                  Arahan: {getTpsLabel(att.assignedTpsId || voter.assignedTpsId, tpsList)}
                                </div>
                              )}
                            </div>
                          ) : assignedTps ? (
                            <span className="text-[11px] text-slate-400">
                              Arahan: {assignedTps.name}
                            </span>
                          ) : (
                            <span className="text-slate-600">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {att ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold">
                              Hadir ({att.method === 'qr' ? 'QR' : 'Manual'})
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-400 text-xs font-semibold">
                              Belum Hadir
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono-num text-slate-200">
                          {att ? formatTimeHHMM(att.checkedInAt) : '—'}
                        </td>
                        <td className="px-4 py-3">
                          {voter.hasVoted ? (
                            <span className="text-xs font-bold text-emerald-400">
                              ✓ Sudah Memilih
                            </span>
                          ) : (
                            <span className="text-xs font-semibold text-amber-400">
                              Belum Memilih
                            </span>
                          )}
                        </td>
                        {isSuperAdmin && (
                          <td className="px-4 py-3 text-right">
                            {att ? (
                              <div className="inline-flex items-center justify-end gap-1.5 flex-wrap">
                                <button
                                  type="button"
                                  onClick={() => openActionModal('edit-tps', voter, att)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-700/70 hover:bg-slate-600 border border-slate-600 text-slate-200 text-xs font-semibold cursor-pointer whitespace-nowrap"
                                >
                                  <ArrowLeftRight className="w-3.5 h-3.5" />
                                  <span>Ubah TPS</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openActionModal('cancel', voter, att)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 text-xs font-semibold cursor-pointer whitespace-nowrap"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  <span>Batalkan</span>
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => openActionModal('check-in', voter)}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-blue-300 text-xs font-semibold cursor-pointer whitespace-nowrap"
                              >
                                <UserPlus className="w-3.5 h-3.5" />
                                <span>Catat Hadir Manual</span>
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Modal Konfirmasi Khusus Admin */}
        {confirmAction && (
          <div
            className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
          >
            <div className="bg-[#1e293b] border border-slate-700 rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-bold text-white">
                  {confirmAction.type === 'check-in'
                    ? 'Konfirmasi Catat Hadir Manual'
                    : confirmAction.type === 'edit-tps'
                    ? 'Ubah TPS Kehadiran Pemilih'
                    : 'Konfirmasi Batalkan Kehadiran'}
                </h3>
                <button
                  type="button"
                  onClick={() => setConfirmAction(null)}
                  className="p-1.5 rounded-lg bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="rounded-xl bg-[#0f172a] border border-slate-700 p-4 text-sm space-y-1">
                <div className="font-bold text-white">
                  {confirmAction.voter.category !== 'siswa' && confirmAction.voter.nomorPemilih && (
                    <span className="font-mono-num text-emerald-400 mr-2">
                      [{confirmAction.voter.nomorPemilih}]
                    </span>
                  )}
                  {confirmAction.voter.name}
                </div>
                <div className="text-xs text-slate-400">
                  <span className="font-mono-num">
                    {getDisplayNipNik(confirmAction.voter) || '—'}
                  </span>{' '}
                  · {confirmAction.voter.classOrRole} ({getCategoryLabel(confirmAction.voter.category)})
                </div>
                {confirmAction.voter.assignedTpsId && (
                  <div className="text-xs text-blue-300 pt-1">
                    TPS Arahan: {getTpsLabel(confirmAction.voter.assignedTpsId, tpsList)}
                  </div>
                )}
              </div>

              {(confirmAction.type === 'check-in' || confirmAction.type === 'edit-tps') && (
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-300">
                    Pilih Meja TPS
                  </label>
                  <select
                    value={selectedActionTpsId}
                    onChange={(e) => setSelectedActionTpsId(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 text-white text-sm font-semibold outline-none focus:border-blue-500"
                  >
                    {tpsList.map((tps) => (
                      <option key={tps.id} value={tps.id}>
                        {tps.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {confirmAction.type === 'cancel' ? (
                <div className="rounded-xl bg-amber-500/15 border border-amber-500/45 p-3.5 text-xs text-amber-200 flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span className="leading-relaxed">
                    Catatan kehadiran pemilih ini akan dihapus dari daftar hadir.{' '}
                    <strong>
                      Pembatalan kehadiran tidak mengubah atau menghapus suara yang sudah masuk.
                    </strong>
                  </span>
                </div>
              ) : (
                <p className="text-xs text-slate-300 leading-relaxed">
                  {confirmAction.type === 'check-in'
                    ? 'Tindakan darurat ini akan mencatat pemilih sebagai HADIR pada meja TPS terpilih sehingga dapat melanjutkan ke bilik suara.'
                    : 'Memindahkan catatan kehadiran pemilih ke TPS terpilih tanpa mengubah jam hadir atau suara yang telah masuk.'}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => setConfirmAction(null)}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-slate-200 text-xs font-semibold cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={handleConfirmAdminAction}
                  className={`px-5 py-2 rounded-xl text-white text-xs font-bold cursor-pointer ${
                    confirmAction.type === 'cancel'
                      ? 'bg-rose-600 hover:bg-rose-500'
                      : 'bg-blue-600 hover:bg-blue-500'
                  }`}
                >
                  {actionBusy
                    ? 'Memproses...'
                    : confirmAction.type === 'check-in'
                    ? 'Ya, Catat Hadir'
                    : confirmAction.type === 'edit-tps'
                    ? 'Simpan TPS'
                    : 'Ya, Batalkan'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Tata Letak Cetak Daftar Hadir A4 */}
      <div className="hidden print:block bg-white text-slate-900 p-2 space-y-6">
        {groupedForPrint.map(([groupName, rows], groupIdx) => (
          <div
            key={groupName}
            className={groupIdx < groupedForPrint.length - 1 ? 'print-page-break' : ''}
          >
            <div className="border-b-2 border-slate-900 pb-3 mb-4 flex items-end justify-between">
              <div>
                <h1 className="text-lg font-extrabold uppercase tracking-tight">
                  DAFTAR HADIR PEMILIH E-VOTING — {schoolName}
                </h1>
                <p className="text-xs text-slate-700 mt-0.5">
                  Pemilihan Ketua &amp; Wakil OSIS, Pramuka, dan PMR · {todayStr}
                </p>
              </div>
              <div className="text-right">
                <div className="text-xs text-slate-600">Kelas / Kelompok</div>
                <div className="text-base font-extrabold">{groupName}</div>
              </div>
            </div>

            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="bg-slate-100">
                  <th className="border border-slate-400 px-2 py-2 text-center w-9">No</th>
                  <th className="border border-slate-400 px-2 py-2 text-center w-20">
                    No. Pemilih
                  </th>
                  <th className="border border-slate-400 px-2 py-2 text-left w-36">
                    NISN / NIP / NIK
                  </th>
                  <th className="border border-slate-400 px-2 py-2 text-left">Nama Lengkap</th>
                  <th className="border border-slate-400 px-2 py-2 text-center w-20">
                    TPS
                  </th>
                  <th className="border border-slate-400 px-2 py-2 text-center w-20">
                    Status Hadir
                  </th>
                  <th className="border border-slate-400 px-2 py-2 text-center w-16">Jam</th>
                  <th className="border border-slate-400 px-2 py-2 text-center w-28">
                    Tanda Tangan
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ voter, attendance: att }, idx) => (
                  <tr key={voter.id} className="print-avoid-break">
                    <td className="border border-slate-400 px-2 py-2.5 text-center font-mono">
                      {idx + 1}
                    </td>
                    <td className="border border-slate-400 px-2 py-2.5 text-center font-mono font-bold">
                      {voter.category === 'siswa' ? '—' : voter.nomorPemilih || '—'}
                    </td>
                    <td className="border border-slate-400 px-2 py-2.5 font-mono">
                      {getDisplayNipNik(voter) || '—'}
                    </td>
                    <td className="border border-slate-400 px-2 py-2.5 font-semibold">
                      {voter.name}
                    </td>
                    <td className="border border-slate-400 px-2 py-2.5 text-center">
                      {att
                        ? getTpsLabel(att.tpsId, tpsList)
                        : voter.assignedTpsId
                        ? getTpsLabel(voter.assignedTpsId, tpsList)
                        : '—'}
                    </td>
                    <td className="border border-slate-400 px-2 py-2.5 text-center">
                      {att ? 'Hadir' : 'Belum'}
                    </td>
                    <td className="border border-slate-400 px-2 py-2.5 text-center font-mono">
                      {att ? formatTimeHHMM(att.checkedInAt) : ''}
                    </td>
                    <td className="border border-slate-400 px-2 py-2.5 text-[11px] text-slate-500">
                      {idx + 1}.
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="mt-6 flex justify-end text-xs">
              <div className="text-center w-52">
                <div>Panitia Pemungutan Suara</div>
                <div className="h-14" />
                <div className="border-t border-slate-800 pt-1 font-semibold">
                  ( ________________________ )
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>
    </>
  );
};
