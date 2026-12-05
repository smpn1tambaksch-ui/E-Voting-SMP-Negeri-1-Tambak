import React, { useEffect, useMemo, useState } from 'react';
import JSZip from 'jszip';
import {
  Download,
  FileSpreadsheet,
  FolderArchive,
  Printer,
  QrCode,
  Search,
} from 'lucide-react';
import { DEFAULT_SETTINGS, ElectionSettings, Voter, VoterCategory } from '../../types';
import {
  buildQrFileNameForVoter,
  downloadBlob,
  exportMailMergeCsv,
  generateVoterQrBlob,
  generateVoterQrDataUrl,
  getQrPayloadForVoter,
} from '../../utils/qrUtils';
import {
  getEffectiveTpsList,
  getTpsById,
  getTpsColorMeta,
} from '../../utils/tpsUtils';
import {
  getCategoryLabel,
  getDisplayNipNik,
  matchesVoterSearch,
  sortVotersList,
} from '../../utils/voterLookup';

interface AdminQrInvitationSectionProps {
  voters: Voter[];
  schoolName: string;
  settings?: ElectionSettings;
}

/**
 * Menu Admin "QR Undangan":
 * - Non-siswa: isi QR adalah Nomor Pemilih (misal "001"), tampil besar di kartu, nama file 001_Nama.png
 * - Siswa: isi QR adalah NISN, nama file NISN_Nama.png
 * - Menampilkan lencana TPS arahan pemilih di kartu pratinjau, kartu cetak A4, dan Mail Merge CSV
 */
export const AdminQrInvitationSection: React.FC<AdminQrInvitationSectionProps> = ({
  voters,
  schoolName,
  settings = DEFAULT_SETTINGS,
}) => {
  const [categoryFilter, setCategoryFilter] = useState<'all' | VoterCategory>('all');
  const [classFilter, setClassFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const tpsList = useMemo(() => getEffectiveTpsList(settings), [settings]);

  const [selectedVoterId, setSelectedVoterId] = useState<string | null>(null);
  const [previewQrUrl, setPreviewQrUrl] = useState<string>('');

  const [zipProgress, setZipProgress] = useState<{ current: number; total: number } | null>(
    null
  );
  const [printLoading, setPrintLoading] = useState(false);
  const [printQrMap, setPrintQrMap] = useState<Record<string, string>>({});

  const classOptions = useMemo(() => {
    const set = new Set<string>();
    voters.forEach((v) => {
      if (categoryFilter === 'all' || v.category === categoryFilter) {
        if (v.classOrRole) set.add(v.classOrRole);
      }
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'id'));
  }, [voters, categoryFilter]);

  const filteredVoters = useMemo(() => {
    const matching = voters
      .filter((v) => (categoryFilter === 'all' ? true : v.category === categoryFilter))
      .filter((v) => (classFilter === 'all' ? true : v.classOrRole === classFilter))
      .filter((v) => matchesVoterSearch(v, searchQuery));
    return sortVotersList(matching);
  }, [voters, categoryFilter, classFilter, searchQuery]);

  const selectedVoter = useMemo(() => {
    if (filteredVoters.length === 0) return null;
    return filteredVoters.find((v) => v.id === selectedVoterId) ?? filteredVoters[0];
  }, [filteredVoters, selectedVoterId]);

  // Hasilkan gambar QR pratinjau untuk pemilih yang sedang dipilih
  useEffect(() => {
    let cancelled = false;
    if (!selectedVoter) {
      setPreviewQrUrl('');
      return;
    }

    const payload = getQrPayloadForVoter(selectedVoter);
    void generateVoterQrDataUrl(payload, 420).then((url) => {
      if (!cancelled) setPreviewQrUrl(url);
    });

    return () => {
      cancelled = true;
    };
  }, [selectedVoter]);

  // Pengelompokan kartu QR per kelas/kelompok untuk cetak lembar A4
  const groupedForPrint = useMemo(() => {
    const groups = new Map<string, Voter[]>();
    filteredVoters.forEach((v) => {
      const key =
        v.category === 'siswa'
          ? v.classOrRole || 'Siswa'
          : v.jabatanKelompok || getCategoryLabel(v.category);
      const arr = groups.get(key) ?? [];
      arr.push(v);
      groups.set(key, arr);
    });
    return Array.from(groups.entries());
  }, [filteredVoters]);

  const handleDownloadSinglePng = async (voter: Voter) => {
    const payload = getQrPayloadForVoter(voter);
    const blob = await generateVoterQrBlob(payload, 500);
    downloadBlob(blob, buildQrFileNameForVoter(voter));
  };

  const handleDownloadZip = async () => {
    if (filteredVoters.length === 0 || zipProgress) return;
    setZipProgress({ current: 0, total: filteredVoters.length });

    try {
      const zip = new JSZip();
      for (let i = 0; i < filteredVoters.length; i++) {
        const voter = filteredVoters[i];
        const payload = getQrPayloadForVoter(voter);
        const blob = await generateVoterQrBlob(payload, 500);
        zip.file(buildQrFileNameForVoter(voter), blob);
        setZipProgress({ current: i + 1, total: filteredVoters.length });
      }
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      const suffix =
        classFilter !== 'all'
          ? classFilter.replace(/\s+/g, '-')
          : categoryFilter !== 'all'
          ? getCategoryLabel(categoryFilter).replace(/\s+/g, '-')
          : 'semua';
      downloadBlob(zipBlob, `qr-undangan-${suffix.toLowerCase()}.zip`);
    } finally {
      setZipProgress(null);
    }
  };

  const handlePrintQrCards = async () => {
    if (filteredVoters.length === 0 || printLoading) return;
    setPrintLoading(true);

    try {
      const nextMap: Record<string, string> = {};
      for (const voter of filteredVoters) {
        nextMap[voter.id] = await generateVoterQrDataUrl(getQrPayloadForVoter(voter), 360);
      }
      setPrintQrMap(nextMap);
      window.setTimeout(() => {
        setPrintLoading(false);
        window.print();
      }, 250);
    } catch {
      setPrintLoading(false);
    }
  };

  return (
    <>
      {/* Tampilan Dashboard */}
      <div className="space-y-6 print:hidden">
        {/* Toolbar Filter & Aksi Unduh / Cetak */}
        <section className="bg-[#1e293b] border border-slate-700/80 rounded-2xl p-5 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-bold text-white flex items-center gap-2">
                <QrCode className="w-5 h-5 text-blue-400" />
                <span>QR Code Undangan Pemilih</span>
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                Siswa memakai NISN; guru &amp; tenaga kependidikan memakai Nomor Pemilih (misal 001). Error correction level M.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={filteredVoters.length === 0 || Boolean(zipProgress)}
                onClick={handleDownloadZip}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <FolderArchive className="w-4 h-4" />
                <span>
                  {zipProgress
                    ? `Mengemas ZIP (${zipProgress.current}/${zipProgress.total})...`
                    : `Unduh Semua QR (ZIP · ${filteredVoters.length})`}
                </span>
              </button>

              <button
                type="button"
                disabled={filteredVoters.length === 0 || printLoading}
                onClick={handlePrintQrCards}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <Printer className="w-4 h-4" />
                <span>{printLoading ? 'Menyiapkan A4...' : 'Cetak Kartu QR'}</span>
              </button>

              <button
                type="button"
                disabled={filteredVoters.length === 0}
                onClick={() =>
                  exportMailMergeCsv(filteredVoters, 'mail-merge-qr-undangan.csv', tpsList)
                }
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <FileSpreadsheet className="w-4 h-4" />
                <span>Ekspor Data Mail Merge</span>
              </button>
            </div>
          </div>

          <div className="flex flex-col md:flex-row gap-3 pt-2 border-t border-slate-700/70">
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
            </div>

            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari Nomor Pemilih (001), NISN, NIP/NIK, atau nama..."
                className="w-full pl-10 pr-4 py-2 rounded-xl bg-[#0f172a] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
              />
            </div>
          </div>
        </section>

        {/* Grid Daftar Pemilih & Pratinjau QR */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Daftar Pemilih */}
          <section className="lg:col-span-7 bg-[#1e293b] border border-slate-700/80 rounded-2xl overflow-hidden">
            {filteredVoters.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-400">
                Tidak ada data pemilih yang cocok untuk dibuatkan QR Code.
              </div>
            ) : (
              <div className="max-h-[540px] overflow-y-auto divide-y divide-slate-800">
                {filteredVoters.map((voter) => {
                  const isActive = selectedVoter?.id === voter.id;
                  const nipOrNisn = getDisplayNipNik(voter);
                  return (
                    <button
                      key={voter.id}
                      type="button"
                      onClick={() => setSelectedVoterId(voter.id)}
                      className={`w-full px-5 py-3.5 text-left flex items-center justify-between gap-4 transition-colors cursor-pointer ${
                        isActive ? 'bg-blue-600/15' : 'hover:bg-slate-800/40'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-white truncate">
                          {voter.category !== 'siswa' && voter.nomorPemilih && (
                            <span className="font-mono-num text-emerald-400 mr-2">
                              [{voter.nomorPemilih}]
                            </span>
                          )}
                          {voter.name}
                        </div>
                        <div className="text-xs text-slate-400 mt-0.5">
                          <span className="font-mono-num text-slate-300">
                            {nipOrNisn || '—'}
                          </span>{' '}
                          · {voter.classOrRole} · {getCategoryLabel(voter.category)}
                        </div>
                      </div>
                      <span
                        className={`text-xs font-bold shrink-0 ${
                          isActive ? 'text-blue-300' : 'text-slate-400'
                        }`}
                      >
                        {isActive ? 'Ditampilkan' : 'Lihat QR'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Pratinjau QR Per Pemilih */}
          <section className="lg:col-span-5 bg-[#1e293b] border border-slate-700/80 rounded-2xl p-6">
            {selectedVoter ? (
              <div className="space-y-5 text-center">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  Pratinjau Kartu QR Undangan
                </div>

                <div className="bg-white text-slate-900 rounded-2xl p-6 max-w-xs mx-auto shadow-lg space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      {schoolName}
                    </div>
                    {(() => {
                      const assignedTps = getTpsById(selectedVoter.assignedTpsId, tpsList);
                      if (!assignedTps) return null;
                      const style = getTpsColorMeta(assignedTps.color).printBadgeStyle;
                      return (
                        <span
                          className="px-2 py-0.5 rounded-md border text-[10px] font-extrabold uppercase tracking-wide"
                          style={style}
                        >
                          {assignedTps.name}
                        </span>
                      );
                    })()}
                  </div>
                  {selectedVoter.category !== 'siswa' && selectedVoter.nomorPemilih && (
                    <div className="inline-block px-4 py-1 rounded-xl bg-slate-900 text-white">
                      <div className="text-[10px] uppercase tracking-wider text-slate-300 font-semibold">
                        Nomor Pemilih
                      </div>
                      <div className="font-mono-num text-3xl font-extrabold leading-tight">
                        {selectedVoter.nomorPemilih}
                      </div>
                    </div>
                  )}
                  {previewQrUrl ? (
                    <img
                      src={previewQrUrl}
                      alt={`QR ${getQrPayloadForVoter(selectedVoter)}`}
                      className="w-44 h-44 mx-auto block"
                    />
                  ) : (
                    <div className="w-44 h-44 mx-auto bg-slate-100 rounded-lg animate-pulse" />
                  )}
                  <div className="pt-2 border-t border-slate-200">
                    <div className="text-base font-extrabold text-slate-900 leading-snug">
                      {selectedVoter.name}
                    </div>
                    <div className="text-xs font-semibold text-slate-600 mt-0.5">
                      {selectedVoter.classOrRole} · {getCategoryLabel(selectedVoter.category)}
                    </div>
                    <div className="font-mono-num text-xs font-bold text-slate-700 mt-1">
                      {selectedVoter.category === 'siswa'
                        ? `NISN: ${selectedVoter.voterNumber}`
                        : getDisplayNipNik(selectedVoter)
                        ? `NIP/NIK: ${getDisplayNipNik(selectedVoter)}`
                        : `Kode QR: ${getQrPayloadForVoter(selectedVoter)}`}
                    </div>
                  </div>
                </div>

                <div className="text-xs text-slate-400">
                  Nama file unduhan:{' '}
                  <code className="text-slate-200">
                    {buildQrFileNameForVoter(selectedVoter)}
                  </code>
                </div>

                <button
                  type="button"
                  onClick={() => void handleDownloadSinglePng(selectedVoter)}
                  className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-bold transition-colors cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>Unduh PNG</span>
                </button>
              </div>
            ) : (
              <div className="py-12 text-center text-sm text-slate-400">
                Pilih pemilih di daftar sebelah kiri untuk melihat pratinjau QR Code.
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Lembar Cetak Kartu QR A4 */}
      <div className="hidden print:block bg-white text-slate-900">
        {groupedForPrint.map(([groupName, groupVoters], groupIdx) => (
          <div
            key={groupName}
            className={groupIdx < groupedForPrint.length - 1 ? 'print-page-break' : ''}
          >
            <div className="border-b-2 border-slate-900 pb-2 mb-4 flex items-end justify-between">
              <div>
                <h1 className="text-base font-extrabold uppercase">
                  KARTU QR UNDANGAN E-VOTING — {schoolName}
                </h1>
                <p className="text-[11px] text-slate-600">
                  Bawa kartu ini ke meja registrasi sebelum memasuki bilik suara.
                </p>
              </div>
              <div className="text-right">
                <span className="text-xs text-slate-600">Kelompok: </span>
                <span className="text-sm font-extrabold">{groupName}</span>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              {groupVoters.map((voter) => {
                const payload = getQrPayloadForVoter(voter);
                const nipOrNisn = getDisplayNipNik(voter);
                const assignedTps = getTpsById(voter.assignedTpsId, tpsList);
                const tpsBadgeStyle = assignedTps
                  ? getTpsColorMeta(assignedTps.color).printBadgeStyle
                  : null;
                return (
                  <div
                    key={voter.id}
                    className="print-avoid-break border border-dashed border-slate-500 rounded-lg p-3 text-center bg-white flex flex-col items-center justify-between"
                  >
                    <div className="w-full flex items-center justify-between gap-1">
                      <div className="text-[9px] font-bold uppercase tracking-wider text-slate-600 truncate">
                        {schoolName}
                      </div>
                      {assignedTps && tpsBadgeStyle && (
                        <span
                          className="px-1.5 py-0.5 rounded border text-[8px] font-extrabold uppercase shrink-0"
                          style={tpsBadgeStyle}
                        >
                          {assignedTps.name}
                        </span>
                      )}
                    </div>

                    {voter.category !== 'siswa' && voter.nomorPemilih && (
                      <div className="mt-1 px-2.5 py-0.5 rounded bg-slate-900 text-white font-mono text-lg font-extrabold tracking-wide">
                        NO. {voter.nomorPemilih}
                      </div>
                    )}

                    {/* Ukuran fisik minimum >= 3cm (34mm x 34mm) dengan area kosong */}
                    <div className="my-1.5 p-1.5 bg-white">
                      {printQrMap[voter.id] && (
                        <img
                          src={printQrMap[voter.id]}
                          alt={`QR ${payload}`}
                          className="w-[34mm] h-[34mm] block mx-auto"
                        />
                      )}
                    </div>

                    <div className="w-full border-t border-slate-200 pt-1.5 space-y-0.5">
                      <div className="text-xs font-extrabold text-slate-900 leading-tight">
                        {voter.name}
                      </div>
                      <div className="text-[10px] font-semibold text-slate-700">
                        {voter.classOrRole} · {getCategoryLabel(voter.category)}
                      </div>
                      <div className="font-mono text-[10px] font-bold text-slate-700">
                        {voter.category === 'siswa'
                          ? voter.voterNumber
                          : nipOrNisn || `Kode: ${payload}`}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </>
  );
};
