import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  Layers,
  Printer,
  Search,
  X,
} from 'lucide-react';
import {
  ElectionSettings,
  NonStudentGroup,
  Organization,
  Voter,
  VoterCategory,
} from '../../types';
import { exportNotVotedCsv } from '../../utils/qrUtils';
import {
  getEffectiveTpsList,
  getTpsById,
  getTpsColorMeta,
  getTpsLabel,
} from '../../utils/tpsUtils';
import {
  getCategoryLabel,
  getDisplayNipNik,
  getNonStudentGroupPriority,
  inferJabatanKelompok,
  matchesVoterSearch,
  parseNomorPemilihNumeric,
} from '../../utils/voterLookup';

interface AdminNotVotedSectionProps {
  voters: Voter[];
  settings: ElectionSettings;
}

type ScopeTab = 'ALL' | Organization;
type GradeFilter = 'all' | '7' | '8' | '9';
type SortField = 'default' | 'nomor' | 'nip' | 'name' | 'classOrRole' | 'category';
type SortDir = 'asc' | 'desc';
type PageSizeOption = 50 | 100 | 'all';

const NON_STUDENT_ROLES: NonStudentGroup[] = [
  'Kepala Sekolah',
  'Wakil Kepala Sekolah',
  'Guru',
  'Tenaga Kependidikan',
];

const SCOPE_TABS: Array<{ key: ScopeTab; label: string; emoji: string }> = [
  { key: 'ALL', label: 'Keseluruhan', emoji: '📋' },
  { key: 'OSIS', label: 'OSIS', emoji: '🎓' },
  { key: 'PRAMUKA', label: 'Pramuka', emoji: '⚜️' },
  { key: 'PMR', label: 'PMR', emoji: '🩺' },
];

function extractGradeLevel(classOrRole: string): '7' | '8' | '9' | null {
  const s = classOrRole.trim().toUpperCase();
  if (/^(KELAS\s*)?(7|VII)([^I0-9]|$)/.test(s)) return '7';
  if (/^(KELAS\s*)?(8|VIII)([^I0-9]|$)/.test(s)) return '8';
  if (/^(KELAS\s*)?(9|IX)([^0-9]|$)/.test(s)) return '9';
  return null;
}

function getVoterOrgStatuses(v: Voter): {
  osis: boolean;
  pramuka: boolean;
  pmr: boolean;
  votedAny: boolean;
  votedAll: boolean;
  isPartial: boolean;
} {
  const osis = Boolean(v.hasVoted || v.hasVotedOsis);
  const pramuka = Boolean(v.hasVoted || v.hasVotedPramuka);
  const pmr = Boolean(v.hasVoted || v.hasVotedPmr);
  const votedAny = osis || pramuka || pmr;
  const votedAll = osis && pramuka && pmr;
  const isPartial = votedAny && !votedAll;
  return { osis, pramuka, pmr, votedAny, votedAll, isPartial };
}

function matchesScopeTab(
  v: Voter,
  tab: ScopeTab,
  onlyIncomplete: boolean
): boolean {
  const st = getVoterOrgStatuses(v);
  if (tab === 'ALL') {
    return onlyIncomplete ? st.isPartial : !st.votedAny;
  }
  if (tab === 'OSIS') return !st.osis;
  if (tab === 'PRAMUKA') return !st.pramuka;
  return !st.pmr;
}

function sortDefaultNotVoted(list: Voter[]): Voter[] {
  return [...list].sort((a, b) => {
    const aStudent = a.category === 'siswa';
    const bStudent = b.category === 'siswa';

    // Siswa dulu menurut Kelas lalu Nama, lalu Non-siswa menurut Nomor Pemilih
    if (aStudent && !bStudent) return -1;
    if (!aStudent && bStudent) return 1;

    if (aStudent && bStudent) {
      return (
        a.classOrRole.localeCompare(b.classOrRole, 'id', { numeric: true }) ||
        a.name.localeCompare(b.name, 'id')
      );
    }

    const numA = parseNomorPemilihNumeric(a.nomorPemilih);
    const numB = parseNomorPemilihNumeric(b.nomorPemilih);
    if (numA !== null && numB !== null && numA !== numB) {
      return numA - numB;
    }
    if (numA !== null && numB === null) return -1;
    if (numA === null && numB !== null) return 1;

    const prioDiff = getNonStudentGroupPriority(a) - getNonStudentGroupPriority(b);
    if (prioDiff !== 0) return prioDiff;
    return a.name.localeCompare(b.name, 'id');
  });
}

/**
 * Halaman "Belum Memilih" di Dashboard Admin:
 * - Tab Keseluruhan (default, belum memilih sama sekali + toggle Belum lengkap dengan status ✔/✖) serta tab OSIS, Pramuka, PMR
 * - Filter kategori, angkatan (Kelas 7/8/9), multi-pilih kelas dengan jumlah, jabatan (non-siswa), dan pencarian
 * - Pagination 50/100/Semua untuk performa ±900 data, header kolom dapat diurutkan, dan toggle "Kelompokkan per kelas"
 * - Ekspor CSV sesuai filter aktif & Cetak per Kelas (satu kelas per halaman A4 untuk wali kelas)
 */
export const AdminNotVotedSection: React.FC<AdminNotVotedSectionProps> = ({
  voters,
  settings,
}) => {
  const [scopeTab, setScopeTab] = useState<ScopeTab>('ALL');
  const [onlyIncomplete, setOnlyIncomplete] = useState(false);

  const [categoryFilter, setCategoryFilter] = useState<'all' | VoterCategory>('all');
  const [gradeFilter, setGradeFilter] = useState<GradeFilter>('all');
  const [selectedClasses, setSelectedClasses] = useState<string[]>([]);
  const [selectedRoles, setSelectedRoles] = useState<NonStudentGroup[]>([]);
  const [tpsFilter, setTpsFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const tpsList = useMemo(() => getEffectiveTpsList(settings), [settings]);

  const [sortField, setSortField] = useState<SortField>('default');
  const [sortDir, setSortDir] = useState<SortDir>('asc');

  const [groupByClass, setGroupByClass] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());

  const [pageSize, setPageSize] = useState<PageSizeOption>(50);
  const [currentPage, setCurrentPage] = useState(1);

  const isStudentMode = categoryFilter === 'all' || categoryFilter === 'siswa';

  // Hitung jumlah per tab untuk lencana tab
  const tabCounts = useMemo(() => {
    let allZero = 0;
    let partial = 0;
    let osis = 0;
    let pramuka = 0;
    let pmr = 0;

    voters.forEach((v) => {
      const st = getVoterOrgStatuses(v);
      if (!st.votedAny) allZero += 1;
      if (st.isPartial) partial += 1;
      if (!st.osis) osis += 1;
      if (!st.pramuka) pramuka += 1;
      if (!st.pmr) pmr += 1;
    });

    return { allZero, partial, osis, pramuka, pmr };
  }, [voters]);

  // Daftar pemilih yang belum memilih sesuai Tab aktif (+ toggle Belum lengkap di Keseluruhan)
  const tabFilteredVoters = useMemo(() => {
    return voters.filter((v) => matchesScopeTab(v, scopeTab, onlyIncomplete));
  }, [voters, scopeTab, onlyIncomplete]);

  // Total siswa per kelas (untuk judul "Kelas 7A: X belum memilih dari Y") & daftar chip kelas sesuai Angkatan
  const studentClassSummary = useMemo(() => {
    const totalByClass = new Map<string, number>();
    voters.forEach((v) => {
      if (v.category === 'siswa') {
        const cls = v.classOrRole.trim() || 'Tanpa Kelas';
        totalByClass.set(cls, (totalByClass.get(cls) || 0) + 1);
      }
    });

    const unvotedByClass = new Map<string, number>();
    tabFilteredVoters.forEach((v) => {
      if (v.category === 'siswa') {
        const cls = v.classOrRole.trim() || 'Tanpa Kelas';
        unvotedByClass.set(cls, (unvotedByClass.get(cls) || 0) + 1);
      }
    });

    const allClasses = Array.from(totalByClass.keys()).sort((a, b) =>
      a.localeCompare(b, 'id', { numeric: true })
    );

    const visibleClassChips = allClasses
      .filter((cls) => {
        if (gradeFilter === 'all') return true;
        return extractGradeLevel(cls) === gradeFilter;
      })
      .map((cls) => ({
        className: cls,
        unvoted: unvotedByClass.get(cls) || 0,
        total: totalByClass.get(cls) || 0,
      }));

    return { totalByClass, visibleClassChips };
  }, [voters, tabFilteredVoters, gradeFilter]);

  // Jumlah non-siswa per Jabatan untuk filter Jabatan saat Guru / Tendik dipilih
  const nonStudentRoleCounts = useMemo(() => {
    const map = new Map<NonStudentGroup, number>();
    NON_STUDENT_ROLES.forEach((r) => map.set(r, 0));

    tabFilteredVoters.forEach((v) => {
      if (v.category === 'siswa') return;
      if (categoryFilter !== 'all' && v.category !== categoryFilter) return;
      const group = inferJabatanKelompok(
        v.category,
        v.classOrRole,
        v.jabatanKelompok
      ) as NonStudentGroup;
      if (map.has(group)) {
        map.set(group, (map.get(group) || 0) + 1);
      }
    });

    return NON_STUDENT_ROLES.map((role) => ({
      role,
      count: map.get(role) || 0,
    }));
  }, [tabFilteredVoters, categoryFilter]);

  // Terapkan semua filter aktif (kategori, angkatan, kelas multi-pilih, jabatan, pencarian)
  const filteredSortedVoters = useMemo(() => {
    const classSet = new Set(selectedClasses);
    const roleSet = new Set(selectedRoles);
    const hasStudentSubFilter =
      isStudentMode && (gradeFilter !== 'all' || selectedClasses.length > 0);

    const filtered = tabFilteredVoters.filter((v) => {
      if (categoryFilter !== 'all' && v.category !== categoryFilter) {
        return false;
      }

      if (isStudentMode) {
        if (hasStudentSubFilter) {
          if (v.category !== 'siswa') return false;
          const cls = v.classOrRole.trim() || 'Tanpa Kelas';
          if (gradeFilter !== 'all' && extractGradeLevel(cls) !== gradeFilter) {
            return false;
          }
          if (classSet.size > 0 && !classSet.has(cls)) {
            return false;
          }
        }
      } else {
        // Guru atau Tenaga Kependidikan -> cek filter Jabatan bila ada yang dipilih
        if (roleSet.size > 0) {
          const group = inferJabatanKelompok(
            v.category,
            v.classOrRole,
            v.jabatanKelompok
          ) as NonStudentGroup;
          if (!roleSet.has(group)) return false;
        }
      }

      if (tpsFilter === 'unassigned') {
        if (v.assignedTpsId && getTpsById(v.assignedTpsId, tpsList)) return false;
      } else if (tpsFilter !== 'all') {
        if (v.assignedTpsId !== tpsFilter) return false;
      }

      return matchesVoterSearch(v, searchQuery);
    });

    if (sortField === 'default') {
      return sortDefaultNotVoted(filtered);
    }

    const dir = sortDir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      let cmp = 0;
      if (sortField === 'nomor') {
        const numA = parseNomorPemilihNumeric(a.nomorPemilih);
        const numB = parseNomorPemilihNumeric(b.nomorPemilih);
        if (numA !== null && numB !== null) cmp = numA - numB;
        else if (numA !== null) cmp = -1;
        else if (numB !== null) cmp = 1;
        else cmp = a.name.localeCompare(b.name, 'id');
      } else if (sortField === 'nip') {
        cmp = (getDisplayNipNik(a) || '').localeCompare(
          getDisplayNipNik(b) || '',
          'id',
          { numeric: true }
        );
      } else if (sortField === 'name') {
        cmp = a.name.localeCompare(b.name, 'id');
      } else if (sortField === 'classOrRole') {
        cmp = a.classOrRole.localeCompare(b.classOrRole, 'id', { numeric: true });
      } else if (sortField === 'category') {
        cmp = getCategoryLabel(a.category).localeCompare(
          getCategoryLabel(b.category),
          'id'
        );
      }

      if (cmp !== 0) return cmp * dir;
      return a.name.localeCompare(b.name, 'id') * dir;
    });
  }, [
    tabFilteredVoters,
    categoryFilter,
    isStudentMode,
    gradeFilter,
    selectedClasses,
    selectedRoles,
    tpsFilter,
    tpsList,
    searchQuery,
    sortField,
    sortDir,
  ]);

  // Reset ke halaman 1 saat filter/tab/pencarian/pageSize berubah
  useEffect(() => {
    setCurrentPage(1);
  }, [
    scopeTab,
    onlyIncomplete,
    categoryFilter,
    gradeFilter,
    selectedClasses,
    selectedRoles,
    tpsFilter,
    searchQuery,
    pageSize,
  ]);

  const totalPages = useMemo(() => {
    if (pageSize === 'all') return 1;
    return Math.max(1, Math.ceil(filteredSortedVoters.length / pageSize));
  }, [filteredSortedVoters.length, pageSize]);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const paginatedVoters = useMemo(() => {
    if (pageSize === 'all') return filteredSortedVoters;
    const start = (currentPage - 1) * pageSize;
    return filteredSortedVoters.slice(start, start + pageSize);
  }, [filteredSortedVoters, pageSize, currentPage]);

  // Pengelompokan untuk mode tampilan "Kelompokkan per kelas"
  const groupedSections = useMemo(() => {
    const classMap = new Map<string, Voter[]>();
    const nonStudents: Voter[] = [];

    filteredSortedVoters.forEach((v) => {
      if (v.category === 'siswa') {
        const cls = v.classOrRole.trim() || 'Tanpa Kelas';
        const list = classMap.get(cls) || [];
        list.push(v);
        classMap.set(cls, list);
      } else {
        nonStudents.push(v);
      }
    });

    const studentGroups = Array.from(classMap.entries())
      .sort(([clsA], [clsB]) => clsA.localeCompare(clsB, 'id', { numeric: true }))
      .map(([className, list]) => ({
        key: `class:${className}`,
        title: `Kelas ${className}`,
        unvotedCount: list.length,
        totalInGroup: studentClassSummary.totalByClass.get(className) || list.length,
        voters: list,
      }));

    if (nonStudents.length > 0) {
      const totalNonStudents = voters.filter((v) => v.category !== 'siswa').length;
      studentGroups.push({
        key: 'non-siswa',
        title: 'Guru & Tenaga Kependidikan',
        unvotedCount: nonStudents.length,
        totalInGroup: totalNonStudents,
        voters: nonStudents,
      });
    }

    return studentGroups;
  }, [filteredSortedVoters, studentClassSummary.totalByClass, voters]);

  // Pengelompokan khusus siswa untuk fitur "Cetak per Kelas" (1 kelas per halaman)
  const printStudentClassGroups = useMemo(() => {
    const map = new Map<string, Voter[]>();
    filteredSortedVoters.forEach((v) => {
      if (v.category !== 'siswa') return;
      const cls = v.classOrRole.trim() || 'Tanpa Kelas';
      const list = map.get(cls) || [];
      list.push(v);
      map.set(cls, list);
    });

    return Array.from(map.entries())
      .sort(([clsA], [clsB]) => clsA.localeCompare(clsB, 'id', { numeric: true }))
      .map(([className, list]) => ({
        className,
        totalClassStudents: studentClassSummary.totalByClass.get(className) || list.length,
        students: [...list].sort((a, b) => a.name.localeCompare(b.name, 'id')),
      }));
  }, [filteredSortedVoters, studentClassSummary.totalByClass]);

  const handleToggleSort = (field: Exclude<SortField, 'default'>) => {
    if (sortField !== field) {
      setSortField(field);
      setSortDir('asc');
    } else if (sortDir === 'asc') {
      setSortDir('desc');
    } else {
      setSortField('default');
      setSortDir('asc');
    }
  };

  const renderSortIcon = (field: Exclude<SortField, 'default'>) => {
    if (sortField !== field) {
      return <ArrowUpDown className="w-3.5 h-3.5 text-slate-500 inline ml-1" />;
    }
    return sortDir === 'asc' ? (
      <ArrowUp className="w-3.5 h-3.5 text-blue-400 inline ml-1" />
    ) : (
      <ArrowDown className="w-3.5 h-3.5 text-blue-400 inline ml-1" />
    );
  };

  const handleSelectGrade = (grade: GradeFilter) => {
    setGradeFilter(grade);
    // Hapus chip kelas yang tidak termasuk angkatan terpilih
    if (grade !== 'all') {
      setSelectedClasses((prev) =>
        prev.filter((cls) => extractGradeLevel(cls) === grade)
      );
    }
  };

  const toggleClassChip = (className: string) => {
    setSelectedClasses((prev) =>
      prev.includes(className)
        ? prev.filter((c) => c !== className)
        : [...prev, className]
    );
  };

  const toggleRoleChip = (role: NonStudentGroup) => {
    setSelectedRoles((prev) =>
      prev.includes(role) ? prev.filter((r) => r !== role) : [...prev, role]
    );
  };

  const toggleGroupCollapse = (key: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const visibleCountOnScreen = groupByClass
    ? filteredSortedVoters.length
    : paginatedVoters.length;

  const showOrgColumns = scopeTab === 'ALL';

  const todayStr = new Date().toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  const handleExportCsv = () => {
    const stamp = new Date().toISOString().slice(0, 10);
    const scopeSuffix =
      scopeTab === 'ALL'
        ? onlyIncomplete
          ? 'belum-lengkap'
          : 'keseluruhan'
        : scopeTab.toLowerCase();
    exportNotVotedCsv(
      filteredSortedVoters,
      `belum-memilih-${scopeSuffix}-smpn1-tambak-${stamp}.csv`,
      tpsList
    );
  };

  const handlePrintPerClass = () => {
    window.print();
  };

  const renderVoterRow = (v: Voter) => {
    const isStudent = v.category === 'siswa';
    const nipOrNisn = getDisplayNipNik(v);
    const groupLabel = isStudent
      ? ''
      : v.jabatanKelompok || inferJabatanKelompok(v.category, v.classOrRole);
    const assignedTps = getTpsById(v.assignedTpsId, tpsList);
    const st = getVoterOrgStatuses(v);

    return (
      <tr key={v.id} className="hover:bg-slate-800/40 transition-colors">
        <td className="px-4 py-3 font-mono-num">
          {isStudent ? (
            <span className="text-slate-600">—</span>
          ) : v.nomorPemilih ? (
            <span className="inline-flex px-2.5 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 font-bold text-xs">
              {v.nomorPemilih}
            </span>
          ) : (
            <span className="text-xs text-amber-400 italic">Belum ada</span>
          )}
        </td>
        <td className="px-4 py-3 font-mono-num text-slate-300">
          {nipOrNisn || '—'}
        </td>
        <td className="px-4 py-3 font-semibold text-white">{v.name}</td>
        <td className="px-4 py-3 text-slate-300">
          <div>{v.classOrRole}</div>
          {groupLabel && groupLabel.toLowerCase() !== v.classOrRole.toLowerCase() && (
            <div className="text-[11px] text-slate-400">{groupLabel}</div>
          )}
        </td>
        <td className="px-4 py-3 text-slate-300">{getCategoryLabel(v.category)}</td>
        <td className="px-4 py-3">
          {assignedTps ? (
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg border text-xs font-bold whitespace-nowrap ${
                getTpsColorMeta(assignedTps.color).badgeClass
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  getTpsColorMeta(assignedTps.color).dotClass
                }`}
              />
              {assignedTps.name}
            </span>
          ) : (
            <span className="text-xs text-slate-500">—</span>
          )}
        </td>
        {showOrgColumns && (
          <>
            <td className="px-3 py-3 text-center">
              {st.osis ? (
                <span className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-emerald-500/15 text-emerald-400 font-bold text-xs">
                  ✔
                </span>
              ) : (
                <span className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-rose-500/15 text-rose-400 font-bold text-xs">
                  ✖
                </span>
              )}
            </td>
            <td className="px-3 py-3 text-center">
              {st.pramuka ? (
                <span className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-emerald-500/15 text-emerald-400 font-bold text-xs">
                  ✔
                </span>
              ) : (
                <span className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-rose-500/15 text-rose-400 font-bold text-xs">
                  ✖
                </span>
              )}
            </td>
            <td className="px-3 py-3 text-center">
              {st.pmr ? (
                <span className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-emerald-500/15 text-emerald-400 font-bold text-xs">
                  ✔
                </span>
              ) : (
                <span className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-rose-500/15 text-rose-400 font-bold text-xs">
                  ✖
                </span>
              )}
            </td>
          </>
        )}
        <td className="px-4 py-3">
          {st.isPartial ? (
            <span className="text-xs font-bold text-amber-300">• Belum Lengkap</span>
          ) : (
            <span className="text-xs font-bold text-rose-400">• Belum Memilih</span>
          )}
        </td>
      </tr>
    );
  };

  return (
    <>
      <div className="space-y-5 print:hidden">
        {/* === 1. TAB KESELURUHAN + OSIS / PRAMUKA / PMR === */}
        <div className="bg-[#1e293b] border border-slate-700/80 rounded-2xl p-5 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-2">
              {SCOPE_TABS.map((tab) => {
                const isActive = scopeTab === tab.key;
                const count =
                  tab.key === 'ALL'
                    ? onlyIncomplete
                      ? tabCounts.partial
                      : tabCounts.allZero
                    : tab.key === 'OSIS'
                    ? tabCounts.osis
                    : tab.key === 'PRAMUKA'
                    ? tabCounts.pramuka
                    : tabCounts.pmr;

                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setScopeTab(tab.key)}
                    className={`px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all flex items-center gap-2 cursor-pointer whitespace-nowrap ${
                      isActive
                        ? 'bg-blue-600 text-white shadow-lg shadow-blue-900/35'
                        : 'bg-[#0f172a] border border-slate-700 text-slate-300 hover:border-slate-500 hover:text-white'
                    }`}
                  >
                    <span>{tab.emoji}</span>
                    <span>{tab.label}</span>
                    <span
                      className={`font-mono-num text-[11px] px-1.5 py-0.5 rounded-md ${
                        isActive
                          ? 'bg-white/20 text-white'
                          : 'bg-slate-800 text-slate-300'
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={filteredSortedVoters.length === 0}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <Download className="w-4 h-4" />
                <span>Ekspor ({filteredSortedVoters.length})</span>
              </button>

              <button
                type="button"
                onClick={handlePrintPerClass}
                disabled={printStudentClassGroups.length === 0}
                title={
                  printStudentClassGroups.length === 0
                    ? 'Tidak ada siswa belum memilih pada filter aktif'
                    : 'Cetak daftar siswa belum memilih satu kelas per halaman'
                }
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <Printer className="w-4 h-4" />
                <span>Cetak per Kelas ({printStudentClassGroups.length})</span>
              </button>
            </div>
          </div>

          {scopeTab === 'ALL' && (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-800">
              <label className="inline-flex items-center gap-2.5 text-xs sm:text-sm text-slate-200 font-semibold cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={onlyIncomplete}
                  onChange={(e) => setOnlyIncomplete(e.target.checked)}
                  className="w-4 h-4 accent-amber-500 rounded cursor-pointer"
                />
                <span>
                  Belum lengkap{' '}
                  <span className="text-slate-400 font-normal">
                    (sudah memilih sebagian organisasi, belum ketiganya · {tabCounts.partial})
                  </span>
                </span>
              </label>

              <span className="text-[11px] text-slate-400">
                {onlyIncomplete
                  ? 'Menampilkan pemilih yang baru memilih sebagian organisasi.'
                  : 'Menampilkan pemilih yang belum memilih sama sekali di seluruh organisasi.'}
              </span>
            </div>
          )}

          {/* === 2. FILTER KATEGORI, ANGKATAN & KELAS / JABATAN, PENCARIAN === */}
          <div className="pt-3 border-t border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              {(['all', 'siswa', 'guru', 'karyawan'] as const).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => {
                    setCategoryFilter(cat);
                    if (cat !== 'all' && cat !== 'siswa') {
                      setGradeFilter('all');
                      setSelectedClasses([]);
                    } else {
                      setSelectedRoles([]);
                    }
                  }}
                  className={`px-4 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                    categoryFilter === cat
                      ? 'bg-blue-600 text-white'
                      : 'bg-[#0f172a] border border-slate-700 text-slate-300 hover:text-white'
                  }`}
                >
                  {cat === 'all' ? 'Semua' : getCategoryLabel(cat)}
                </button>
              ))}

              <div className="ml-auto flex flex-wrap items-center gap-2">
                <select
                  value={tpsFilter}
                  onChange={(e) => setTpsFilter(e.target.value)}
                  aria-label="Filter TPS Arahan"
                  className="px-3 py-2 rounded-xl bg-[#0f172a] border border-slate-700 text-xs font-semibold text-slate-200 outline-none"
                >
                  <option value="all">Semua TPS</option>
                  {tpsList.map((tps) => (
                    <option key={tps.id} value={tps.id}>
                      {tps.name}
                    </option>
                  ))}
                  <option value="unassigned">Belum Diatur TPS</option>
                </select>

                <button
                  type="button"
                  onClick={() => setGroupByClass((prev) => !prev)}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                    groupByClass
                      ? 'bg-indigo-600 border-indigo-500 text-white'
                      : 'bg-[#0f172a] border-slate-700 text-slate-300 hover:text-white'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Kelompokkan per kelas</span>
                </button>
              </div>
            </div>

            {isStudentMode ? (
              <div className="rounded-xl bg-[#0f172a] border border-slate-800 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mr-1">
                    Angkatan:
                  </span>
                  {(
                    [
                      { key: 'all', label: 'Semua' },
                      { key: '7', label: 'Kelas 7' },
                      { key: '8', label: 'Kelas 8' },
                      { key: '9', label: 'Kelas 9' },
                    ] as Array<{ key: GradeFilter; label: string }>
                  ).map((g) => (
                    <button
                      key={g.key}
                      type="button"
                      onClick={() => handleSelectGrade(g.key)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                        gradeFilter === g.key
                          ? 'bg-blue-600 text-white'
                          : 'bg-[#1e293b] border border-slate-700 text-slate-300 hover:text-white'
                      }`}
                    >
                      {g.label}
                    </button>
                  ))}

                  {selectedClasses.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedClasses([])}
                      className="ml-auto inline-flex items-center gap-1 text-[11px] text-amber-300 hover:text-amber-200 underline cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                      <span>Reset pilihan kelas ({selectedClasses.length})</span>
                    </button>
                  )}
                </div>

                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                    Filter Kelas (multi-pilih):
                  </div>
                  {studentClassSummary.visibleClassChips.length === 0 ? (
                    <div className="text-xs text-slate-500 italic">
                      Tidak ada kelas siswa pada angkatan ini.
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {studentClassSummary.visibleClassChips.map((chip) => {
                        const active = selectedClasses.includes(chip.className);
                        const isDone = chip.unvoted === 0;
                        return (
                          <button
                            key={chip.className}
                            type="button"
                            onClick={() => toggleClassChip(chip.className)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                              active
                                ? 'bg-blue-600/25 border-blue-500 text-blue-200'
                                : isDone
                                ? 'bg-[#1e293b]/40 border-slate-800 text-slate-500 opacity-60 hover:opacity-90'
                                : 'bg-[#1e293b] border-slate-700 text-slate-200 hover:border-slate-500'
                            }`}
                          >
                            {active && <Check className="w-3 h-3 text-blue-300" />}
                            <span>
                              {chip.className}{' '}
                              <span className="font-mono-num">({chip.unvoted})</span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="rounded-xl bg-[#0f172a] border border-slate-800 p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    Filter Jabatan (multi-pilih):
                  </span>
                  {selectedRoles.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedRoles([])}
                      className="inline-flex items-center gap-1 text-[11px] text-amber-300 hover:text-amber-200 underline cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                      <span>Semua Jabatan</span>
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {nonStudentRoleCounts.map(({ role, count }) => {
                    const active = selectedRoles.includes(role);
                    const isDone = count === 0;
                    return (
                      <button
                        key={role}
                        type="button"
                        onClick={() => toggleRoleChip(role)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                          active
                            ? 'bg-blue-600/25 border-blue-500 text-blue-200'
                            : isDone
                            ? 'bg-[#1e293b]/40 border-slate-800 text-slate-500 opacity-60 hover:opacity-90'
                            : 'bg-[#1e293b] border-slate-700 text-slate-200 hover:border-slate-500'
                        }`}
                      >
                        {active && <Check className="w-3 h-3 text-blue-300" />}
                        <span>
                          {role} <span className="font-mono-num">({count})</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari nomor pemilih, nama, NISN/NIP/NIK, atau kelas..."
                className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
              />
            </div>
          </div>
        </div>

        {/* === 3. PENGHITUNG & KONTROL PAGINATION / KELOMPOK === */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-1">
          <div className="text-xs sm:text-sm text-slate-300 font-medium">
            Menampilkan{' '}
            <strong className="font-mono-num text-white">{visibleCountOnScreen}</strong> dari{' '}
            <strong className="font-mono-num text-amber-300">
              {filteredSortedVoters.length}
            </strong>{' '}
            yang belum memilih (dari total{' '}
            <strong className="font-mono-num text-white">{voters.length}</strong> pemilih)
          </div>

          {!groupByClass ? (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-400">Baris per halaman:</span>
              {([50, 100, 'all'] as PageSizeOption[]).map((opt) => (
                <button
                  key={String(opt)}
                  type="button"
                  onClick={() => setPageSize(opt)}
                  className={`px-2.5 py-1 rounded-lg border font-mono-num font-bold cursor-pointer ${
                    pageSize === opt
                      ? 'bg-blue-600 border-blue-500 text-white'
                      : 'bg-[#1e293b] border-slate-700 text-slate-300 hover:text-white'
                  }`}
                >
                  {opt === 'all' ? 'Semua' : opt}
                </button>
              ))}
            </div>
          ) : (
            groupedSections.length > 0 && (
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setCollapsedGroups(new Set())}
                  className="px-3 py-1.5 rounded-lg bg-[#1e293b] border border-slate-700 text-slate-300 hover:text-white font-semibold cursor-pointer"
                >
                  Buka Semua
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setCollapsedGroups(new Set(groupedSections.map((g) => g.key)))
                  }
                  className="px-3 py-1.5 rounded-lg bg-[#1e293b] border border-slate-700 text-slate-300 hover:text-white font-semibold cursor-pointer"
                >
                  Lipat Semua
                </button>
              </div>
            )
          )}
        </div>

        {/* === TABEL / KELOMPOK PER KELAS === */}
        {filteredSortedVoters.length === 0 ? (
          <div className="bg-[#1e293b] border border-slate-700/80 rounded-2xl p-10 text-center text-sm text-slate-400">
            {scopeTab === 'ALL' && onlyIncomplete
              ? 'Tidak ada pemilih yang memilih sebagian pada filter ini.'
              : 'Semua pemilih pada filter ini sudah menggunakan hak suaranya.'}
          </div>
        ) : groupByClass ? (
          <div className="space-y-3">
            {groupedSections.map((group) => {
              const isCollapsed = collapsedGroups.has(group.key);
              return (
                <section
                  key={group.key}
                  className="bg-[#1e293b] border border-slate-700/80 rounded-2xl overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => toggleGroupCollapse(group.key)}
                    className="w-full px-5 py-3.5 bg-[#0f172a]/70 hover:bg-[#0f172a] flex items-center justify-between gap-3 text-left cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="text-sm font-bold text-white">
                        {group.title}:{' '}
                        <span className="font-mono-num text-amber-300">
                          {group.unvotedCount}
                        </span>{' '}
                        belum memilih dari{' '}
                        <span className="font-mono-num text-slate-200">
                          {group.totalInGroup}
                        </span>
                      </span>
                    </div>
                    {isCollapsed ? (
                      <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                    ) : (
                      <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
                    )}
                  </button>

                  {!isCollapsed && (
                    <div className="overflow-x-auto border-t border-slate-800">
                      <table className="w-full text-left text-sm">
                        <thead className="bg-[#0f172a]/50 text-xs uppercase text-slate-400 border-b border-slate-800">
                          <tr>
                            <th className="px-4 py-3">Nomor Pemilih</th>
                            <th className="px-4 py-3">NISN / NIP / NIK</th>
                            <th className="px-4 py-3">Nama Lengkap</th>
                            <th className="px-4 py-3">Kelas / Jabatan</th>
                            <th className="px-4 py-3">Kategori</th>
                            <th className="px-4 py-3">TPS Arahan</th>
                            {showOrgColumns && (
                              <>
                                <th className="px-3 py-3 text-center">OSIS</th>
                                <th className="px-3 py-3 text-center">Pramuka</th>
                                <th className="px-3 py-3 text-center">PMR</th>
                              </>
                            )}
                            <th className="px-4 py-3">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800">
                          {group.voters.map(renderVoterRow)}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        ) : (
          <div className="bg-[#1e293b] border border-slate-700/80 rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#0f172a] text-xs uppercase text-slate-400 border-b border-slate-700/80">
                  <tr>
                    <th className="px-4 py-3.5">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('nomor')}
                        className="inline-flex items-center hover:text-white cursor-pointer uppercase"
                      >
                        <span>Nomor Pemilih</span>
                        {renderSortIcon('nomor')}
                      </button>
                    </th>
                    <th className="px-4 py-3.5">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('nip')}
                        className="inline-flex items-center hover:text-white cursor-pointer uppercase"
                      >
                        <span>NISN / NIP / NIK</span>
                        {renderSortIcon('nip')}
                      </button>
                    </th>
                    <th className="px-4 py-3.5">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('name')}
                        className="inline-flex items-center hover:text-white cursor-pointer uppercase"
                      >
                        <span>Nama Lengkap</span>
                        {renderSortIcon('name')}
                      </button>
                    </th>
                    <th className="px-4 py-3.5">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('classOrRole')}
                        className="inline-flex items-center hover:text-white cursor-pointer uppercase"
                      >
                        <span>Kelas / Jabatan</span>
                        {renderSortIcon('classOrRole')}
                      </button>
                    </th>
                    <th className="px-4 py-3.5">
                      <button
                        type="button"
                        onClick={() => handleToggleSort('category')}
                        className="inline-flex items-center hover:text-white cursor-pointer uppercase"
                      >
                        <span>Kategori</span>
                        {renderSortIcon('category')}
                      </button>
                    </th>
                    <th className="px-4 py-3.5">TPS Arahan</th>
                    {showOrgColumns && (
                      <>
                        <th className="px-3 py-3.5 text-center">OSIS</th>
                        <th className="px-3 py-3.5 text-center">Pramuka</th>
                        <th className="px-3 py-3.5 text-center">PMR</th>
                      </>
                    )}
                    <th className="px-4 py-3.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {paginatedVoters.map(renderVoterRow)}
                </tbody>
              </table>
            </div>

            {pageSize !== 'all' && totalPages > 1 && (
              <div className="px-4 py-3 bg-[#0f172a]/60 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
                <span className="text-slate-400 font-mono-num">
                  Halaman {currentPage} dari {totalPages}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={currentPage <= 1}
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#1e293b] border border-slate-700 disabled:opacity-40 text-slate-200 font-semibold cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Sebelumnya</span>
                  </button>
                  <button
                    type="button"
                    disabled={currentPage >= totalPages}
                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#1e293b] border border-slate-700 disabled:opacity-40 text-slate-200 font-semibold cursor-pointer disabled:cursor-not-allowed"
                  >
                    <span>Berikutnya</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* === 4. TATA LETAK CETAK PER KELAS (SATU KELAS PER HALAMAN A4, BERSIH) === */}
      <div className="hidden print:block bg-white text-slate-900 p-2 space-y-6">
        {printStudentClassGroups.map((clsGroup, groupIdx) => (
          <div
            key={clsGroup.className}
            className={
              groupIdx < printStudentClassGroups.length - 1 ? 'print-page-break' : ''
            }
          >
            <div className="border-b-2 border-slate-900 pb-3 mb-4 flex items-end justify-between">
              <div>
                <h1 className="text-lg font-extrabold uppercase tracking-tight">
                  DAFTAR SISWA BELUM MEMILIH — {settings.schoolName}
                </h1>
                <p className="text-xs text-slate-700 mt-0.5">
                  Pemilihan Ketua &amp; Wakil OSIS, Pramuka, dan PMR (
                  {scopeTab === 'ALL'
                    ? onlyIncomplete
                      ? 'Belum Lengkap'
                      : 'Keseluruhan'
                    : scopeTab}
                  ) · {todayStr}
                </p>
              </div>
              <div className="text-right">
                <div className="text-base font-extrabold">
                  Kelas {clsGroup.className}
                </div>
                <div className="text-xs text-slate-700 font-semibold">
                  {clsGroup.students.length} belum memilih dari{' '}
                  {clsGroup.totalClassStudents} siswa
                </div>
              </div>
            </div>

            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="bg-slate-100">
                  <th className="border border-slate-400 px-2.5 py-2 text-center w-10">
                    No
                  </th>
                  <th className="border border-slate-400 px-2.5 py-2 text-left w-36">
                    NISN
                  </th>
                  <th className="border border-slate-400 px-2.5 py-2 text-left">
                    Nama Siswa
                  </th>
                  <th className="border border-slate-400 px-2.5 py-2 text-left w-24">
                    TPS Arahan
                  </th>
                  <th className="border border-slate-400 px-2.5 py-2 text-left w-40">
                    Keterangan
                  </th>
                </tr>
              </thead>
              <tbody>
                {clsGroup.students.map((student, idx) => (
                  <tr key={student.id} className="print-avoid-break">
                    <td className="border border-slate-400 px-2.5 py-2 text-center font-mono">
                      {idx + 1}
                    </td>
                    <td className="border border-slate-400 px-2.5 py-2 font-mono">
                      {student.voterNumber}
                    </td>
                    <td className="border border-slate-400 px-2.5 py-2 font-semibold">
                      {student.name}
                    </td>
                    <td className="border border-slate-400 px-2.5 py-2 font-semibold">
                      {student.assignedTpsId ? getTpsLabel(student.assignedTpsId, tpsList) : '—'}
                    </td>
                    <td className="border border-slate-400 px-2.5 py-2" />
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="mt-6 flex justify-between items-end text-xs">
              <div className="text-slate-600">
                Mohon bantuan Wali Kelas untuk mengarahkan siswa di atas ke bilik suara.
              </div>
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
