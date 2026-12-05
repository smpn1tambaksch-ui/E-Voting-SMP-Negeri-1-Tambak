import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  Download,
  Lock,
  Printer,
  Search,
  ShieldAlert,
  Trophy,
} from 'lucide-react';
import {
  AttendanceRecord,
  Candidate,
  DEFAULT_SETTINGS,
  ElectionSettings,
  Organization,
  VoteBallot,
  Voter,
  VoterCategory,
} from '../../types';
import { exportVotersToCsv } from '../../utils/driveImage';
import { exportTpsRecapCsv } from '../../utils/qrUtils';
import {
  getEffectiveTpsList,
  getTpsColorMeta,
  NO_TPS_ID,
  normalizeVoteTpsId,
} from '../../utils/tpsUtils';
import {
  getCategoryLabel,
  getDisplayNipNik,
  matchesVoterSearch,
  sortVotersList,
} from '../../utils/voterLookup';
import { AnimatedNumber } from '../AnimatedNumber';
import { DriveImage } from '../DriveImage';

interface AdminQuickCountSectionProps {
  candidates: Candidate[];
  voters: Voter[];
  votes: VoteBallot[];
  attendance?: AttendanceRecord[];
  settings?: ElectionSettings;
  showFullBreakdown?: boolean;
}

const ORGS: Array<{
  key: Organization;
  label: string;
  emoji: string;
  barGrad: string;
}> = [
  { key: 'OSIS', label: 'OSIS', emoji: '🎓', barGrad: 'from-blue-600 to-cyan-400' },
  { key: 'PRAMUKA', label: 'Pramuka', emoji: '⚜️', barGrad: 'from-amber-600 to-yellow-400' },
  { key: 'PMR', label: 'PMR', emoji: '🩺', barGrad: 'from-rose-600 to-pink-400' },
];

/**
 * Menampilkan Quick Count realtime per organisasi (OSIS, Pramuka, PMR),
 * mode Total maupun Rekap Per TPS (tabel kandidat x TPS, grafik batang SVG, tabel partisipasi TPS,
 * privasi batas minimum suara, ekspor CSV rekap per TPS, dan cetak A4 per TPS).
 */
export const AdminQuickCountSection: React.FC<AdminQuickCountSectionProps> = ({
  candidates,
  voters,
  votes,
  attendance = [],
  settings = DEFAULT_SETTINGS,
  showFullBreakdown = true,
}) => {
  const [selectedOrg, setSelectedOrg] = useState<Organization>('OSIS');
  const [subTab, setSubTab] = useState<'quick-count' | 'belum-memilih' | 'ekspor'>('quick-count');
  const [quickCountView, setQuickCountView] = useState<'total' | 'per-tps'>('total');
  const [catFilter, setCatFilter] = useState<'all' | VoterCategory>('all');
  const [searchTerm, setSearchTerm] = useState('');

  const tpsList = useMemo(() => getEffectiveTpsList(settings), [settings]);
  const isElectionOpen = Boolean(settings?.isElectionOpen);
  const minVotesDisplay =
    typeof settings?.tpsMinVotesDisplay === 'number'
      ? Math.max(0, settings.tpsMinVotesDisplay)
      : 20;

  // Hitung total suara per kandidat
  const voteCountMap = useMemo(() => {
    const map: Record<string, number> = {};
    votes.forEach((v) => {
      if (v.osisCandidateId) map[v.osisCandidateId] = (map[v.osisCandidateId] || 0) + 1;
      if (v.pramukaCandidateId) map[v.pramukaCandidateId] = (map[v.pramukaCandidateId] || 0) + 1;
      if (v.pmrCandidateId) map[v.pmrCandidateId] = (map[v.pmrCandidateId] || 0) + 1;
    });
    return map;
  }, [votes]);

  // Pengelompokan suara per TPS (+ kolom 'Tanpa TPS' hanya jika memang ada datanya)
  const tpsVoteData = useMemo(() => {
    const hasLegacyNoTps = votes.some((v) => normalizeVoteTpsId(v.tpsId) === NO_TPS_ID);
    const columns = [
      ...tpsList.map((t) => ({
        id: t.id,
        name: t.name,
        colorMeta: getTpsColorMeta(t.color),
        isNoTps: false,
      })),
      ...(hasLegacyNoTps
        ? [
            {
              id: NO_TPS_ID,
              name: NO_TPS_ID,
              colorMeta: {
                key: 'blue' as const,
                label: 'Netral',
                hex: '#64748b',
                badgeClass: 'bg-slate-700/60 border-slate-500/50 text-slate-200',
                solidClass: 'bg-slate-600 border-slate-500 text-white',
                dotClass: 'bg-slate-400',
                borderLeftClass: 'border-l-slate-500',
                textClass: 'text-slate-300',
                printBadgeStyle: {
                  backgroundColor: '#f1f5f9',
                  color: '#334155',
                  borderColor: '#64748b',
                },
              },
              isNoTps: true,
            },
          ]
        : []),
    ];

    const votesByTps = new Map<string, VoteBallot[]>();
    columns.forEach((c) => votesByTps.set(c.id, []));

    votes.forEach((v) => {
      const key = normalizeVoteTpsId(v.tpsId);
      if (!votesByTps.has(key)) {
        votesByTps.set(key, []);
      }
      votesByTps.get(key)!.push(v);
    });

    // Jika ada vote dengan tpsId lama yang tidak ada di tpsList dan bukan 'Tanpa TPS', tetap tampilkan
    const colIds = new Set(columns.map((c) => c.id));
    Array.from(votesByTps.keys()).forEach((key) => {
      if (!colIds.has(key) && (votesByTps.get(key)?.length || 0) > 0) {
        columns.push({
          id: key,
          name: key,
          colorMeta: getTpsColorMeta('blue'),
          isNoTps: false,
        });
      }
    });

    const hiddenByTps = new Map<string, boolean>();
    const countsByTpsAndCand = new Map<string, Record<string, number>>();

    columns.forEach((col) => {
      const list = votesByTps.get(col.id) || [];
      const isHidden = isElectionOpen && minVotesDisplay > 0 && list.length < minVotesDisplay;
      hiddenByTps.set(col.id, isHidden);

      const candCounts: Record<string, number> = {};
      list.forEach((v) => {
        if (v.osisCandidateId) {
          candCounts[v.osisCandidateId] = (candCounts[v.osisCandidateId] || 0) + 1;
        }
        if (v.pramukaCandidateId) {
          candCounts[v.pramukaCandidateId] = (candCounts[v.pramukaCandidateId] || 0) + 1;
        }
        if (v.pmrCandidateId) {
          candCounts[v.pmrCandidateId] = (candCounts[v.pmrCandidateId] || 0) + 1;
        }
      });
      countsByTpsAndCand.set(col.id, candCounts);
    });

    return { columns, votesByTps, hiddenByTps, countsByTpsAndCand };
  }, [tpsList, votes, isElectionOpen, minVotesDisplay]);

  // Tabel Partisipasi per TPS
  const tpsParticipationRows = useMemo(() => {
    return tpsList.map((tps) => {
      const assignedVoters = voters.filter((v) => v.assignedTpsId === tps.id);
      const assignedCount = assignedVoters.length;
      const checkedInAtDesk = attendance.filter((a) => a.tpsId === tps.id).length;
      const votedFromAssigned = assignedVoters.filter((v) => v.hasVoted).length;
      const notVotedFromAssigned = Math.max(0, assignedCount - votedFromAssigned);
      const pct = assignedCount > 0 ? (votedFromAssigned / assignedCount) * 100 : 0;

      return {
        tps,
        colorMeta: getTpsColorMeta(tps.color),
        assignedCount,
        checkedInAtDesk,
        votedCount: votedFromAssigned,
        notVotedCount: notVotedFromAssigned,
        pct,
      };
    });
  }, [tpsList, voters, attendance]);

  const activeOrgMeta = ORGS.find((o) => o.key === selectedOrg)!;

  const activeOrgCandidates = useMemo(() => {
    return candidates
      .filter((c) => c.org === selectedOrg)
      .sort((a, b) => a.number - b.number);
  }, [candidates, selectedOrg]);

  // Hitung pemenang / unggul per TPS untuk organisasi yang dipilih
  const activeOrgLeadersByTps = useMemo(() => {
    const map = new Map<
      string,
      {
        maxVotes: number;
        leaderIds: Set<string>;
        label: string;
        hidden: boolean;
        totalVotes: number;
      }
    >();

    tpsVoteData.columns.forEach((col) => {
      const totalVotes = (tpsVoteData.votesByTps.get(col.id) || []).length;
      const hidden = Boolean(tpsVoteData.hiddenByTps.get(col.id));
      const candCounts = tpsVoteData.countsByTpsAndCand.get(col.id) || {};

      if (hidden) {
        map.set(col.id, {
          maxVotes: 0,
          leaderIds: new Set(),
          label: `Tersembunyi (< ${minVotesDisplay} suara)`,
          hidden: true,
          totalVotes,
        });
        return;
      }

      if (totalVotes === 0 || activeOrgCandidates.length === 0) {
        map.set(col.id, {
          maxVotes: 0,
          leaderIds: new Set(),
          label: 'Belum ada suara',
          hidden: false,
          totalVotes,
        });
        return;
      }

      let maxVotes = 0;
      activeOrgCandidates.forEach((c) => {
        const cnt = candCounts[c.id] || 0;
        if (cnt > maxVotes) maxVotes = cnt;
      });

      const leaders =
        maxVotes > 0
          ? activeOrgCandidates.filter((c) => (candCounts[c.id] || 0) === maxVotes)
          : [];
      const leaderIds = new Set(leaders.map((l) => l.id));

      const label =
        leaders.length === 0
          ? 'Belum ada suara'
          : leaders.length === 1
          ? `Paslon #${String(leaders[0].number).padStart(2, '0')} (${leaders[0].ketuaName})`
          : `Seri: ${leaders.map((l) => `#${String(l.number).padStart(2, '0')}`).join(' & ')}`;

      map.set(col.id, {
        maxVotes,
        leaderIds,
        label,
        hidden: false,
        totalVotes,
      });
    });

    return map;
  }, [tpsVoteData, activeOrgCandidates, minVotesDisplay]);

  // Statistik partisipasi keseluruhan, per kategori, dan per kelas
  const participation = useMemo(() => {
    const total = voters.length;
    const voted = voters.filter((v) => v.hasVoted).length;
    const pct = total > 0 ? (voted / total) * 100 : 0;

    const byCategory: Array<{ key: VoterCategory; label: string; voted: number; total: number }> = [
      { key: 'siswa', label: 'Siswa', voted: 0, total: 0 },
      { key: 'guru', label: 'Guru', voted: 0, total: 0 },
      { key: 'karyawan', label: 'Tenaga Kependidikan', voted: 0, total: 0 },
    ];

    const classMap = new Map<string, { voted: number; total: number }>();

    voters.forEach((v) => {
      const catEntry = byCategory.find((c) => c.key === v.category);
      if (catEntry) {
        catEntry.total += 1;
        if (v.hasVoted) catEntry.voted += 1;
      }

      if (v.category === 'siswa') {
        const cls = v.classOrRole || 'Tanpa Kelas';
        const cur = classMap.get(cls) || { voted: 0, total: 0 };
        cur.total += 1;
        if (v.hasVoted) cur.voted += 1;
        classMap.set(cls, cur);
      }
    });

    const byClass = Array.from(classMap.entries())
      .map(([className, data]) => ({ className, ...data }))
      .sort((a, b) => a.className.localeCompare(b.className));

    return { total, voted, pct, byCategory, byClass };
  }, [voters]);

  const notVotedList = useMemo(() => {
    const matching = voters
      .filter((v) => !v.hasVoted)
      .filter((v) => (catFilter === 'all' ? true : v.category === catFilter))
      .filter((v) => matchesVoterSearch(v, searchTerm));
    return sortVotersList(matching);
  }, [voters, catFilter, searchTerm]);

  const handleExportQuickCountCsv = () => {
    const header = ['Organisasi', 'Nomor Urut', 'Ketua', 'Wakil', 'Jumlah Suara', 'Persentase'];
    const total = votes.length;
    const rows = candidates
      .slice()
      .sort((a, b) => a.org.localeCompare(b.org) || a.number - b.number)
      .map((c) => {
        const count = voteCountMap[c.id] || 0;
        const pct = total > 0 ? ((count / total) * 100).toFixed(2) : '0.00';
        return [
          c.org,
          String(c.number),
          `"${c.ketuaName.replace(/"/g, '""')}"`,
          `"${c.wakilName.replace(/"/g, '""')}"`,
          String(count),
          `${pct}%`,
        ].join(',');
      });

    const csv = '\uFEFF' + [header.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `quick-count-smpn1-tambak-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleExportTpsRecap = () => {
    exportTpsRecapCsv({
      candidates,
      votes,
      tpsList,
      isElectionOpen,
      minVotesDisplay,
      filename: `rekap-per-tps-smpn1-tambak-${new Date().toISOString().slice(0, 10)}.csv`,
    });
  };

  const todayStr = new Date().toLocaleDateString('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  // Hitung nilai maksimum batang untuk skala grafik SVG
  const chartMaxVote = useMemo(() => {
    let maxVal = 1;
    activeOrgCandidates.forEach((cand) => {
      tpsVoteData.columns.forEach((col) => {
        if (tpsVoteData.hiddenByTps.get(col.id)) return;
        const cnt = tpsVoteData.countsByTpsAndCand.get(col.id)?.[cand.id] || 0;
        if (cnt > maxVal) maxVal = cnt;
      });
    });
    return maxVal;
  }, [activeOrgCandidates, tpsVoteData]);

  return (
    <>
      {/* Tampilan Layar */}
      <div className="space-y-6 print:hidden">
        {/* Kartu Sorotan Partisipasi */}
        {showFullBreakdown && (
          <section className="rounded-2xl bg-[#271c12] border border-amber-500/45 shadow-[0_0_28px_rgba(245,158,11,0.12)] p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-amber-400">
                  Sorotan Partisipasi Pemilih
                </div>
                <h2 className="text-lg font-bold text-white mt-0.5">
                  Progres Kehadiran Warga Sekolah
                </h2>
              </div>
              <div className="text-left sm:text-right">
                <div className="font-mono-num text-2xl font-extrabold text-amber-300">
                  <AnimatedNumber value={participation.pct} decimals={1} suffix="%" />
                </div>
                <div className="text-xs text-amber-200/80 font-mono-num">
                  {participation.voted} dari {participation.total} pemilih sudah memilih
                </div>
              </div>
            </div>

            <div className="h-3.5 rounded-full bg-[#160f09] border border-amber-500/25 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-amber-400 to-orange-500 transition-all duration-500"
                style={{ width: `${Math.min(100, participation.pct)}%` }}
              />
            </div>

            {/* Rincian per kategori dan per kelas */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-2">
              <div>
                <div className="text-xs font-semibold text-amber-200/80 mb-3">
                  Partisipasi per Kategori
                </div>
                <div className="grid grid-cols-3 gap-3">
                  {participation.byCategory.map((cat) => {
                    const p = cat.total > 0 ? Math.round((cat.voted / cat.total) * 100) : 0;
                    return (
                      <div
                        key={cat.key}
                        className="rounded-xl bg-[#1a120b] border border-amber-500/20 p-3"
                      >
                        <div className="text-xs text-amber-200/70 truncate">{cat.label}</div>
                        <div className="font-mono-num text-base font-bold text-white mt-0.5">
                          {cat.voted}/{cat.total}
                        </div>
                        <div className="font-mono-num text-xs text-amber-400">{p}%</div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold text-amber-200/80 mb-3">
                  Partisipasi per Kelas (Siswa)
                </div>
                {participation.byClass.length === 0 ? (
                  <div className="text-xs text-amber-200/60">Belum ada data pemilih siswa.</div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {participation.byClass.map((cls) => {
                      const p = cls.total > 0 ? Math.round((cls.voted / cls.total) * 100) : 0;
                      return (
                        <div
                          key={cls.className}
                          className="px-3 py-2 rounded-xl bg-[#1a120b] border border-amber-500/20 text-xs"
                        >
                          <span className="font-bold text-white mr-2">{cls.className}</span>
                          <span className="font-mono-num text-amber-300">
                            {cls.voted}/{cls.total} ({p}%)
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </section>
        )}

        {/* Tab Pill Besar Organisasi + Sub-Tab */}
        <div className="bg-[#1e293b] border border-slate-700/80 rounded-2xl p-6 space-y-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-2 flex-wrap">
              {ORGS.map((org) => {
                const isActive = selectedOrg === org.key;
                return (
                  <button
                    key={org.key}
                    type="button"
                    onClick={() => setSelectedOrg(org.key)}
                    className={`px-5 py-2.5 rounded-full text-sm font-bold transition-all flex items-center gap-2 cursor-pointer whitespace-nowrap ${
                      isActive
                        ? 'bg-blue-600 text-white shadow-lg shadow-blue-900/40'
                        : 'bg-[#0f172a] border border-slate-700 text-slate-300 hover:border-slate-500 hover:text-white'
                    }`}
                  >
                    <span>{org.emoji}</span>
                    <span>{org.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#0f172a] border border-slate-700 self-start">
              <button
                type="button"
                onClick={() => setSubTab('quick-count')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  subTab === 'quick-count'
                    ? 'bg-slate-700 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Quick Count
              </button>
              <button
                type="button"
                onClick={() => setSubTab('belum-memilih')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  subTab === 'belum-memilih'
                    ? 'bg-slate-700 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Belum Memilih
              </button>
              <button
                type="button"
                onClick={() => setSubTab('ekspor')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  subTab === 'ekspor'
                    ? 'bg-slate-700 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Ekspor
              </button>
            </div>
          </div>

          {/* Sub-tab 1: Quick Count Realtime (Total vs Per TPS) */}
          {subTab === 'quick-count' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 flex-wrap">
                  <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#0f172a] border border-slate-700">
                    <button
                      type="button"
                      onClick={() => setQuickCountView('total')}
                      className={`px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                        quickCountView === 'total'
                          ? 'bg-blue-600 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Total
                    </button>
                    <button
                      type="button"
                      onClick={() => setQuickCountView('per-tps')}
                      className={`px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                        quickCountView === 'per-tps'
                          ? 'bg-blue-600 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Per TPS
                    </button>
                  </div>

                  <span className="text-xs text-slate-400">
                    Perolehan Suara Realtime ·{' '}
                    <strong className="text-white">{activeOrgMeta.label}</strong>
                  </span>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  {quickCountView === 'per-tps' && (
                    <>
                      <button
                        type="button"
                        onClick={handleExportTpsRecap}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Ekspor CSV Rekap per TPS</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => window.print()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span>Cetak Rekap per TPS</span>
                      </button>
                    </>
                  )}
                  <span className="font-mono-num text-xs text-slate-300 ml-1">
                    Total Surat Suara Masuk:{' '}
                    <strong className="text-white">{votes.length}</strong>
                  </span>
                </div>
              </div>

              {quickCountView === 'total' ? (
                activeOrgCandidates.length === 0 ? (
                  <div className="rounded-xl bg-[#0f172a] border border-slate-800 p-8 text-center text-sm text-slate-400">
                    Belum ada pasangan calon terdaftar untuk {activeOrgMeta.label}.
                  </div>
                ) : (
                  <div className="space-y-4">
                    {activeOrgCandidates.map((cand) => {
                      const count = voteCountMap[cand.id] || 0;
                      const pct = votes.length > 0 ? (count / votes.length) * 100 : 0;

                      return (
                        <div
                          key={cand.id}
                          className="rounded-xl bg-[#0f172a] border border-slate-700/70 p-4 flex flex-col sm:flex-row sm:items-center gap-4"
                        >
                          <div className="w-14 shrink-0">
                            <DriveImage
                              url={cand.photoUrl}
                              alt={cand.ketuaName}
                              fallbackText={`${cand.ketuaName} ${cand.wakilName}`}
                            />
                          </div>

                          <div className="flex-1 min-w-0 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="min-w-0">
                                <span className="font-mono-num text-xs font-bold text-blue-400 mr-2">
                                  Paslon #{String(cand.number).padStart(2, '0')}
                                </span>
                                <span className="font-bold text-white text-base">
                                  {cand.ketuaName} &amp; {cand.wakilName}
                                </span>
                              </div>
                              <div className="flex items-baseline gap-2 shrink-0">
                                <span className="font-mono-num text-xl font-extrabold text-white">
                                  <AnimatedNumber value={count} />
                                </span>
                                <span className="text-xs text-slate-400">suara</span>
                                <span className="font-mono-num text-sm font-bold text-emerald-400 ml-1">
                                  (<AnimatedNumber value={pct} decimals={1} suffix="%" />)
                                </span>
                              </div>
                            </div>

                            <div className="h-3.5 rounded-full bg-slate-800 overflow-hidden">
                              <div
                                className={`h-full rounded-full bg-gradient-to-r ${activeOrgMeta.barGrad} transition-all duration-500`}
                                style={{ width: `${Math.min(100, pct)}%` }}
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )
              ) : (
                /* === TAMPILAN PER TPS === */
                <div className="space-y-6">
                  {/* Info privasi bila ada TPS di bawah batas minimum saat pemilihan dibuka */}
                  {isElectionOpen &&
                    minVotesDisplay > 0 &&
                    tpsVoteData.columns.some((c) => tpsVoteData.hiddenByTps.get(c.id)) && (
                      <div className="rounded-xl bg-amber-500/10 border border-amber-500/40 p-3.5 text-xs text-amber-200 flex items-start gap-2.5">
                        <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                        <span>
                          Demi menjaga kerahasiaan pilihan, rincian perolehan suara paslon untuk TPS dengan jumlah suara di bawah{' '}
                          <strong className="font-mono-num">{minVotesDisplay}</strong> disembunyikan selama pemilihan masih berlangsung.
                        </span>
                      </div>
                    )}

                  {/* Ringkasan "Unggul di TPS X: Paslon Y" */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {tpsVoteData.columns.map((col) => {
                      const info = activeOrgLeadersByTps.get(col.id);
                      return (
                        <div
                          key={col.id}
                          className={`rounded-xl bg-[#0f172a] border border-slate-700/80 border-l-4 ${col.colorMeta.borderLeftClass} p-4 space-y-1.5`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-xs font-extrabold ${col.colorMeta.badgeClass}`}
                            >
                              {col.name}
                            </span>
                            <span className="font-mono-num text-xs text-slate-300 font-bold">
                              {info?.totalVotes || 0} suara
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 text-xs pt-1">
                            {info?.hidden ? (
                              <>
                                <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                                <span className="text-amber-300 font-semibold">
                                  {info.label}
                                </span>
                              </>
                            ) : (
                              <>
                                <Trophy className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                                <span className="text-slate-200 truncate">
                                  Unggul di {col.name}:{' '}
                                  <strong className="text-white">{info?.label}</strong>
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Tabel Kandidat x TPS + Total */}
                  {activeOrgCandidates.length === 0 ? (
                    <div className="rounded-xl bg-[#0f172a] border border-slate-800 p-8 text-center text-sm text-slate-400">
                      Belum ada pasangan calon terdaftar untuk {activeOrgMeta.label}.
                    </div>
                  ) : (
                    <div className="overflow-x-auto rounded-xl border border-slate-800">
                      <table className="w-full text-left text-xs sm:text-sm">
                        <thead className="bg-[#0f172a] text-xs uppercase text-slate-400 border-b border-slate-800">
                          <tr>
                            <th className="px-4 py-3">Pasangan Calon ({activeOrgMeta.label})</th>
                            {tpsVoteData.columns.map((col) => (
                              <th key={col.id} className="px-4 py-3 text-center whitespace-nowrap">
                                <span
                                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md border text-[11px] font-bold ${col.colorMeta.badgeClass}`}
                                >
                                  {col.name}
                                </span>
                              </th>
                            ))}
                            <th className="px-4 py-3 text-right">Total</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800 bg-[#0f172a]/40">
                          {activeOrgCandidates.map((cand) => {
                            const totalCand = voteCountMap[cand.id] || 0;
                            const totalPct =
                              votes.length > 0 ? ((totalCand / votes.length) * 100).toFixed(1) : '0.0';
                            return (
                              <tr key={cand.id} className="hover:bg-slate-800/30">
                                <td className="px-4 py-3">
                                  <div className="font-bold text-white">
                                    <span className="font-mono-num text-blue-400 mr-2">
                                      #{String(cand.number).padStart(2, '0')}
                                    </span>
                                    {cand.ketuaName} &amp; {cand.wakilName}
                                  </div>
                                </td>
                                {tpsVoteData.columns.map((col) => {
                                  const isHidden = Boolean(tpsVoteData.hiddenByTps.get(col.id));
                                  if (isHidden) {
                                    return (
                                      <td
                                        key={col.id}
                                        className="px-4 py-3 text-center text-xs text-amber-300/80 font-mono-num"
                                      >
                                        <span className="inline-flex items-center gap-1">
                                          <Lock className="w-3 h-3" />
                                          &lt;{minVotesDisplay}
                                        </span>
                                      </td>
                                    );
                                  }

                                  const tpsTotal = (tpsVoteData.votesByTps.get(col.id) || []).length;
                                  const cnt =
                                    tpsVoteData.countsByTpsAndCand.get(col.id)?.[cand.id] || 0;
                                  const pct =
                                    tpsTotal > 0 ? ((cnt / tpsTotal) * 100).toFixed(1) : '0.0';
                                  const isLeader = activeOrgLeadersByTps
                                    .get(col.id)
                                    ?.leaderIds.has(cand.id);

                                  return (
                                    <td
                                      key={col.id}
                                      className={`px-4 py-3 text-center font-mono-num ${
                                        isLeader
                                          ? 'bg-emerald-500/10 text-emerald-300 font-extrabold'
                                          : 'text-slate-200'
                                      }`}
                                    >
                                      <div>
                                        {cnt}{' '}
                                        <span className="text-[11px] opacity-75">({pct}%)</span>
                                      </div>
                                    </td>
                                  );
                                })}
                                <td className="px-4 py-3 text-right font-mono-num font-extrabold text-white">
                                  {totalCand}{' '}
                                  <span className="text-xs text-emerald-400">({totalPct}%)</span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                        <tfoot className="bg-[#0f172a] border-t border-slate-700 font-mono-num text-xs font-bold text-slate-300">
                          <tr>
                            <td className="px-4 py-3">Total Suara Masuk</td>
                            {tpsVoteData.columns.map((col) => (
                              <td key={col.id} className="px-4 py-3 text-center text-white">
                                {(tpsVoteData.votesByTps.get(col.id) || []).length}
                              </td>
                            ))}
                            <td className="px-4 py-3 text-right text-white">{votes.length}</td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  )}

                  {/* Grafik Batang Dikelompokkan per Kandidat (SVG / Tailwind) */}
                  {activeOrgCandidates.length > 0 && (
                    <div className="rounded-xl bg-[#0f172a] border border-slate-800 p-5 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300">
                          <BarChart3 className="w-4 h-4 text-blue-400" />
                          <span>Perbandingan Suara per TPS ({activeOrgMeta.label})</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-3 text-xs">
                          {tpsVoteData.columns.map((col) => (
                            <span key={col.id} className="inline-flex items-center gap-1.5 text-slate-300">
                              <span
                                className="w-3 h-3 rounded-sm inline-block"
                                style={{ backgroundColor: col.colorMeta.hex }}
                              />
                              <span>{col.name}</span>
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="space-y-4">
                        {activeOrgCandidates.map((cand) => (
                          <div key={cand.id} className="space-y-1.5">
                            <div className="text-xs font-bold text-white">
                              Paslon #{String(cand.number).padStart(2, '0')} · {cand.ketuaName} &amp;{' '}
                              {cand.wakilName}
                            </div>
                            <div className="space-y-1.5 pl-2 border-l-2 border-slate-700">
                              {tpsVoteData.columns.map((col) => {
                                const isHidden = Boolean(tpsVoteData.hiddenByTps.get(col.id));
                                const cnt =
                                  tpsVoteData.countsByTpsAndCand.get(col.id)?.[cand.id] || 0;
                                const widthPct = isHidden
                                  ? 0
                                  : Math.round((cnt / Math.max(1, chartMaxVote)) * 100);
                                return (
                                  <div key={col.id} className="flex items-center gap-2 text-[11px]">
                                    <span className="w-20 truncate text-slate-400 shrink-0">
                                      {col.name}
                                    </span>
                                    <div className="flex-1 h-4 rounded bg-slate-800/80 overflow-hidden">
                                      {isHidden ? (
                                        <div className="h-full px-2 flex items-center text-[10px] text-amber-300/80 italic">
                                          Disembunyikan (&lt;{minVotesDisplay})
                                        </div>
                                      ) : (
                                        <svg className="w-full h-full" preserveAspectRatio="none">
                                          <rect
                                            x={0}
                                            y={0}
                                            width={`${widthPct}%`}
                                            height="100%"
                                            rx={3}
                                            fill={col.colorMeta.hex}
                                          />
                                        </svg>
                                      )}
                                    </div>
                                    <span className="w-10 text-right font-mono-num font-bold text-slate-200 shrink-0">
                                      {isHidden ? '—' : cnt}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Tabel Partisipasi per TPS */}
                  <div className="rounded-xl bg-[#0f172a] border border-slate-800 overflow-hidden">
                    <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
                      <h3 className="text-sm font-bold text-white">Partisipasi per TPS</h3>
                      <span className="text-[11px] text-slate-400">
                        Berdasarkan TPS arahan pemilih &amp; meja registrasi
                      </span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs sm:text-sm">
                        <thead className="bg-[#1e293b]/70 text-xs uppercase text-slate-400 border-b border-slate-800">
                          <tr>
                            <th className="px-4 py-3">TPS</th>
                            <th className="px-4 py-3 text-right">Pemilih Arahan</th>
                            <th className="px-4 py-3 text-right">Hadir di Meja Ini</th>
                            <th className="px-4 py-3 text-right">Sudah Memilih</th>
                            <th className="px-4 py-3 text-right">Belum Memilih</th>
                            <th className="px-4 py-3 text-right">Persentase</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800">
                          {tpsParticipationRows.map((row) => (
                            <tr key={row.tps.id} className="hover:bg-slate-800/30">
                              <td className="px-4 py-3">
                                <span
                                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md border text-xs font-bold ${row.colorMeta.badgeClass}`}
                                >
                                  <span className={`w-2 h-2 rounded-full ${row.colorMeta.dotClass}`} />
                                  {row.tps.name}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-right font-mono-num text-slate-200">
                                {row.assignedCount}
                              </td>
                              <td className="px-4 py-3 text-right font-mono-num text-teal-300 font-bold">
                                {row.checkedInAtDesk}
                              </td>
                              <td className="px-4 py-3 text-right font-mono-num text-emerald-400 font-bold">
                                {row.votedCount}
                              </td>
                              <td className="px-4 py-3 text-right font-mono-num text-amber-300">
                                {row.notVotedCount}
                              </td>
                              <td className="px-4 py-3 text-right font-mono-num font-extrabold text-white">
                                {row.pct.toFixed(1)}%
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Sub-tab 2: Ringkasan Belum Memilih */}
          {subTab === 'belum-memilih' && (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row gap-3 justify-between">
                <div className="relative flex-1 max-w-sm">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="Cari Nomor Pemilih, nama, NISN/NIP, atau kelas..."
                    className="w-full pl-9 pr-3 py-2 rounded-xl bg-[#0f172a] border border-slate-700 text-sm text-white outline-none focus:border-blue-500"
                  />
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  {(['all', 'siswa', 'guru', 'karyawan'] as const).map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setCatFilter(cat)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                        catFilter === cat
                          ? 'bg-blue-600 text-white'
                          : 'bg-[#0f172a] border border-slate-700 text-slate-300'
                      }`}
                    >
                      {cat === 'all' ? 'Semua' : getCategoryLabel(cat)}
                    </button>
                  ))}
                </div>
              </div>

              {notVotedList.length === 0 ? (
                <div className="rounded-xl bg-[#0f172a] border border-slate-800 p-6 text-center text-sm text-slate-400">
                  Tidak ada pemilih yang belum memilih pada filter ini.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-800">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-[#0f172a] text-xs text-slate-400 uppercase">
                      <tr>
                        <th className="px-4 py-3">Nomor Pemilih</th>
                        <th className="px-4 py-3">NISN / NIP / NIK</th>
                        <th className="px-4 py-3">Nama</th>
                        <th className="px-4 py-3">Jabatan / Kelas</th>
                        <th className="px-4 py-3">Kategori</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800">
                      {notVotedList.slice(0, 12).map((v) => (
                        <tr key={v.id} className="hover:bg-slate-800/40">
                          <td className="px-4 py-2.5 font-mono-num">
                            {v.category === 'siswa' ? (
                              <span className="text-slate-600">—</span>
                            ) : v.nomorPemilih ? (
                              <span className="font-bold text-emerald-400">{v.nomorPemilih}</span>
                            ) : (
                              <span className="text-slate-500">—</span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 font-mono-num text-slate-300">
                            {getDisplayNipNik(v) || '—'}
                          </td>
                          <td className="px-4 py-2.5 font-semibold text-white">{v.name}</td>
                          <td className="px-4 py-2.5 text-slate-300">{v.classOrRole}</td>
                          <td className="px-4 py-2.5 text-amber-400 font-medium">
                            {getCategoryLabel(v.category)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Sub-tab 3: Ekspor Data */}
          {subTab === 'ekspor' && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="rounded-xl bg-[#0f172a] border border-slate-700/80 p-5 flex flex-col justify-between gap-4">
                <div>
                  <h3 className="font-bold text-white text-base">Ekspor Rekap Quick Count</h3>
                  <p className="text-xs text-slate-400 mt-1">
                    Unduh hasil perolehan suara total paslon OSIS, Pramuka, dan PMR dalam format CSV.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleExportQuickCountCsv}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>Unduh Quick Count (.csv)</span>
                </button>
              </div>

              <div className="rounded-xl bg-[#0f172a] border border-slate-700/80 p-5 flex flex-col justify-between gap-4">
                <div>
                  <h3 className="font-bold text-white text-base">Ekspor Rekap per TPS</h3>
                  <p className="text-xs text-slate-400 mt-1">
                    Unduh rekap rincian suara setiap TPS dan total keseluruhan dalam format CSV.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleExportTpsRecap}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>Unduh Rekap TPS (.csv)</span>
                </button>
              </div>

              <div className="rounded-xl bg-[#0f172a] border border-slate-700/80 p-5 flex flex-col justify-between gap-4">
                <div>
                  <h3 className="font-bold text-white text-base">Ekspor Daftar Belum Memilih</h3>
                  <p className="text-xs text-slate-400 mt-1">
                    Unduh daftar warga sekolah yang belum menggunakan hak suara ({voters.filter((v) => !v.hasVoted).length} orang).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    exportVotersToCsv(
                      voters.filter((v) => !v.hasVoted),
                      `belum-memilih-smpn1-tambak-${new Date().toISOString().slice(0, 10)}.csv`,
                      tpsList
                    )
                  }
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-sm font-semibold cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>Unduh Belum Memilih (.csv)</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Tata Letak Cetak A4 Rekap Per TPS (1 Halaman per TPS dengan Tanda Tangan Ketua TPS & Saksi) */}
      <div className="hidden print:block bg-white text-slate-900 p-2 space-y-8">
        {tpsVoteData.columns.map((col, colIdx) => {
          const tpsVotes = tpsVoteData.votesByTps.get(col.id) || [];
          const isHidden = Boolean(tpsVoteData.hiddenByTps.get(col.id));
          const candCounts = tpsVoteData.countsByTpsAndCand.get(col.id) || {};

          return (
            <div
              key={col.id}
              className={colIdx < tpsVoteData.columns.length - 1 ? 'print-page-break' : ''}
            >
              <div className="border-b-2 border-slate-900 pb-3 mb-4 flex items-end justify-between">
                <div>
                  <h1 className="text-lg font-extrabold uppercase tracking-tight">
                    BERITA ACARA &amp; REKAP SUARA — {col.name}
                  </h1>
                  <p className="text-xs text-slate-700 mt-0.5">
                    Pemilihan Ketua &amp; Wakil OSIS, Pramuka, dan PMR · {settings.schoolName} ·{' '}
                    {todayStr}
                  </p>
                </div>
                <div className="text-right">
                  <div className="text-xs text-slate-600">Total Suara Tercatat</div>
                  <div className="text-lg font-extrabold font-mono">{tpsVotes.length} suara</div>
                </div>
              </div>

              {isHidden ? (
                <div className="border border-slate-400 rounded-lg p-6 text-center text-sm text-slate-700 my-6">
                  Rincian perolehan suara paslon untuk {col.name} disembunyikan selama pemilihan
                  masih berlangsung karena jumlah suara masuk ({tpsVotes.length}) masih di bawah
                  batas minimum privasi ({minVotesDisplay} suara).
                </div>
              ) : (
                <div className="space-y-4">
                  {ORGS.map((org) => {
                    const orgCands = candidates
                      .filter((c) => c.org === org.key)
                      .sort((a, b) => a.number - b.number);
                    return (
                      <div key={org.key} className="print-avoid-break">
                        <h2 className="text-xs font-extrabold uppercase tracking-wider bg-slate-100 border border-slate-400 border-b-0 px-3 py-1.5">
                          Organisasi: {org.label}
                        </h2>
                        <table className="w-full border-collapse text-xs">
                          <thead>
                            <tr className="bg-slate-50">
                              <th className="border border-slate-400 px-2.5 py-1.5 text-center w-16">
                                No. Urut
                              </th>
                              <th className="border border-slate-400 px-2.5 py-1.5 text-left">
                                Nama Pasangan Calon
                              </th>
                              <th className="border border-slate-400 px-2.5 py-1.5 text-right w-24">
                                Suara
                              </th>
                              <th className="border border-slate-400 px-2.5 py-1.5 text-right w-24">
                                Persentase
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {orgCands.map((cand) => {
                              const cnt = candCounts[cand.id] || 0;
                              const pct =
                                tpsVotes.length > 0
                                  ? ((cnt / tpsVotes.length) * 100).toFixed(1)
                                  : '0.0';
                              return (
                                <tr key={cand.id}>
                                  <td className="border border-slate-400 px-2.5 py-1.5 text-center font-mono font-bold">
                                    {String(cand.number).padStart(2, '0')}
                                  </td>
                                  <td className="border border-slate-400 px-2.5 py-1.5 font-semibold">
                                    {cand.ketuaName} &amp; {cand.wakilName}
                                  </td>
                                  <td className="border border-slate-400 px-2.5 py-1.5 text-right font-mono font-bold">
                                    {cnt}
                                  </td>
                                  <td className="border border-slate-400 px-2.5 py-1.5 text-right font-mono">
                                    {pct}%
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Blok Tanda Tangan Ketua TPS & Saksi */}
              <div className="mt-8 grid grid-cols-3 gap-6 text-xs text-center print-avoid-break">
                <div>
                  <div className="font-semibold">Ketua {col.name}</div>
                  <div className="h-16" />
                  <div className="border-t border-slate-800 pt-1">
                    ( ________________________ )
                  </div>
                </div>
                <div>
                  <div className="font-semibold">Saksi I</div>
                  <div className="h-16" />
                  <div className="border-t border-slate-800 pt-1">
                    ( ________________________ )
                  </div>
                </div>
                <div>
                  <div className="font-semibold">Saksi II</div>
                  <div className="h-16" />
                  <div className="border-t border-slate-800 pt-1">
                    ( ________________________ )
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
};
