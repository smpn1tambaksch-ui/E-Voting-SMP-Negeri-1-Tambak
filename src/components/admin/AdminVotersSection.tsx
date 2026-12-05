import React, { useMemo, useState } from 'react';
import { User } from 'firebase/auth';
import {
  doc,
  serverTimestamp,
  setDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Hash,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../../firebase';
import {
  AttendanceRecord,
  DEFAULT_SETTINGS,
  ElectionSettings,
  NonStudentGroup,
  PanitiaUser,
  Voter,
  VoterCategory,
} from '../../types';
import {
  exportVotersToCsv,
  parseVotersCsv,
  sanitizeVoterId,
} from '../../utils/driveImage';
import {
  computeAutoNomorAssignments,
  deleteVoterLookupsFromBatch,
  formatNomorPemilih,
  getCategoryLabel,
  getDisplayNipNik,
  getKeysForVoter,
  getMaxNomorFromVoters,
  inferJabatanKelompok,
  matchesVoterSearch,
  normalizeLookupInput,
  parseNomorPemilihNumeric,
  sortVotersList,
  updateLastNomorPemilihFloor,
  writeVoterLookupsToBatch,
} from '../../utils/voterLookup';
import {
  getEffectiveTpsList,
  getTpsById,
  getTpsColorMeta,
} from '../../utils/tpsUtils';
import { BulkDeleteVotersModal } from './BulkDeleteVotersModal';

interface AdminVotersSectionProps {
  voters: Voter[];
  onlyNotVoted?: boolean;
  attendance?: AttendanceRecord[];
  settings?: ElectionSettings;
  isSuperAdmin?: boolean;
  currentUser?: User;
  panitiaProfile?: PanitiaUser;
}

/**
 * Mengelola daftar pemilih (Siswa, Guru, Tenaga Kependidikan) serta daftar warga yang belum memilih.
 * Mendukung Nomor Pemilih (non-siswa), Jabatan/Kelompok, tombol "Buat Nomor Pemilih Otomatis"
 * dengan pratinjau, pencarian cepat, tambah/ubah manual dengan cek duplikat, dan impor CSV.
 */
export const AdminVotersSection: React.FC<AdminVotersSectionProps> = ({
  voters,
  onlyNotVoted = false,
  attendance = [],
  settings = DEFAULT_SETTINGS,
  isSuperAdmin = false,
  currentUser,
  panitiaProfile,
}) => {
  const [categoryFilter, setCategoryFilter] = useState<'all' | VoterCategory>('all');
  const [classFilter, setClassFilter] = useState<string>('all');
  const [tpsFilter, setTpsFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const tpsList = useMemo(() => getEffectiveTpsList(settings), [settings]);

  // Seleksi baris di tabel untuk hapus massal (khusus admin)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [isBulkDeleteOpen, setIsBulkDeleteOpen] = useState(false);

  // Modal Tambah/Ubah Pemilih Manual
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingVoter, setEditingVoter] = useState<Voter | null>(null);
  const [voterNumber, setVoterNumber] = useState(''); // NISN (siswa) atau NIP/NIK (non-siswa)
  const [nomorPemilih, setNomorPemilih] = useState(''); // Khusus non-siswa (misal 001)
  const [name, setName] = useState('');
  const [classOrRole, setClassOrRole] = useState('');
  const [category, setCategory] = useState<VoterCategory>('siswa');
  const [jabatanKelompok, setJabatanKelompok] = useState<NonStudentGroup>('Guru');
  const [assignedTpsId, setAssignedTpsId] = useState<string>('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Modal Impor CSV
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [csvText, setCsvText] = useState('');
  const [importing, setImporting] = useState(false);
  const [importFeedback, setImportFeedback] = useState<{
    added: number;
    errors: string[];
  } | null>(null);

  // Modal Pratinjau "Buat Nomor Pemilih Otomatis"
  const [isAutoNumberOpen, setIsAutoNumberOpen] = useState(false);
  const [autoNumberOrder, setAutoNumberOrder] = useState<'data' | 'name'>('name');
  const [autoNumberSaving, setAutoNumberSaving] = useState(false);
  const [autoNumberSuccess, setAutoNumberSuccess] = useState<string | null>(null);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const nomorFloor =
    typeof settings.lastNomorPemilih === 'number' ? settings.lastNomorPemilih : 0;

  const baseList = useMemo(() => {
    return onlyNotVoted ? voters.filter((v) => !v.hasVoted) : voters;
  }, [voters, onlyNotVoted]);

  const classOptions = useMemo(() => {
    const set = new Set<string>();
    baseList.forEach((v) => {
      if (categoryFilter === 'all' || v.category === categoryFilter) {
        if (v.classOrRole) set.add(v.classOrRole);
      }
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'id'));
  }, [baseList, categoryFilter]);

  const filteredVoters = useMemo(() => {
    const filtered = baseList
      .filter((v) => (categoryFilter === 'all' ? true : v.category === categoryFilter))
      .filter((v) => (classFilter === 'all' ? true : v.classOrRole === classFilter))
      .filter((v) => {
        if (tpsFilter === 'all') return true;
        if (tpsFilter === 'unassigned') {
          return !v.assignedTpsId || !getTpsById(v.assignedTpsId, tpsList);
        }
        return v.assignedTpsId === tpsFilter;
      })
      .filter((v) => matchesVoterSearch(v, searchQuery));
    return sortVotersList(filtered);
  }, [baseList, categoryFilter, classFilter, tpsFilter, tpsList, searchQuery]);

  const allFilteredSelected = useMemo(() => {
    if (filteredVoters.length === 0) return false;
    return filteredVoters.every((v) => selectedIds.has(v.id));
  }, [filteredVoters, selectedIds]);

  const selectedVisibleCount = useMemo(() => {
    return filteredVoters.filter((v) => selectedIds.has(v.id)).length;
  }, [filteredVoters, selectedIds]);

  const toggleSelectRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        filteredVoters.forEach((v) => next.delete(v.id));
      } else {
        filteredVoters.forEach((v) => next.add(v.id));
      }
      return next;
    });
  };

  // Hitung pratinjau penomoran otomatis non-siswa (menghormati lastNomorPemilih agar nomor terhapus tidak dipakai ulang)
  const autoAssignments = useMemo(() => {
    return computeAutoNomorAssignments(voters, autoNumberOrder, nomorFloor);
  }, [voters, autoNumberOrder, nomorFloor]);

  const highestExistingNomor = useMemo(() => {
    const maxNum = Math.max(nomorFloor, getMaxNomorFromVoters(voters));
    return maxNum > 0 ? formatNomorPemilih(maxNum) : 'Belum ada';
  }, [voters, nomorFloor]);

  const openAddModal = () => {
    setEditingVoter(null);
    setVoterNumber('');
    setNomorPemilih('');
    setName('');
    setClassOrRole('');
    setCategory('siswa');
    setJabatanKelompok('Guru');
    setAssignedTpsId('');
    setFormError(null);
    setIsFormOpen(true);
  };

  const openEditModal = (v: Voter) => {
    setEditingVoter(v);
    setVoterNumber(v.category === 'siswa' ? v.voterNumber : getDisplayNipNik(v));
    setNomorPemilih(v.category === 'siswa' ? '' : v.nomorPemilih || '');
    setName(v.name);
    setClassOrRole(v.classOrRole);
    setCategory(v.category);
    setJabatanKelompok(
      (inferJabatanKelompok(v.category, v.classOrRole, v.jabatanKelompok) as NonStudentGroup) ||
        (v.category === 'karyawan' ? 'Tenaga Kependidikan' : 'Guru')
    );
    setAssignedTpsId(v.assignedTpsId || '');
    setFormError(null);
    setIsFormOpen(true);
  };

  const handleCategoryChangeInModal = (nextCat: VoterCategory) => {
    setCategory(nextCat);
    if (nextCat === 'guru' && jabatanKelompok === 'Tenaga Kependidikan') {
      setJabatanKelompok('Guru');
    } else if (nextCat === 'karyawan') {
      setJabatanKelompok('Tenaga Kependidikan');
    }
  };

  const handleSaveVoter = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedName = name.trim();
    const trimmedRole = classOrRole.trim();
    if (!trimmedName || !trimmedRole) {
      setFormError('Nama lengkap dan kelas/jabatan wajib diisi.');
      return;
    }

    // Validasi khusus Siswa
    if (category === 'siswa') {
      const sanitizedNisn = sanitizeVoterId(voterNumber.replace(/[^a-zA-Z0-9]/g, ''));
      if (!sanitizedNisn) {
        setFormError('NISN wajib diisi dengan angka/karakter yang valid.');
        return;
      }

      if (!editingVoter) {
        const collision = voters.find(
          (v) =>
            v.id === sanitizedNisn ||
            v.voterNumber === sanitizedNisn ||
            v.nomorPemilih === sanitizedNisn
        );
        if (collision) {
          setFormError(`NISN "${sanitizedNisn}" sudah digunakan oleh ${collision.name}.`);
          return;
        }
      }

      setSaving(true);
      try {
        const batch = writeBatch(db);
        const canonicalId = editingVoter ? editingVoter.id : sanitizedNisn;
        const cleanAssignedTpsId =
          assignedTpsId && getTpsById(assignedTpsId, tpsList) ? assignedTpsId : '';
        const nextVoter: Voter = {
          id: canonicalId,
          voterNumber: canonicalId,
          name: trimmedName.slice(0, 120),
          classOrRole: trimmedRole.slice(0, 80),
          category: 'siswa',
          nomorPemilih: '',
          nipNik: '',
          jabatanKelompok: '',
          assignedTpsId: cleanAssignedTpsId,
          hasVoted: editingVoter ? editingVoter.hasVoted : false,
          votedAt: editingVoter ? editingVoter.votedAt : null,
        };

        if (editingVoter) {
          if (isSuperAdmin) {
            const oldKeys = getKeysForVoter(editingVoter);
            const newKeys = new Set(getKeysForVoter(nextVoter));
            deleteVoterLookupsFromBatch(
              batch,
              oldKeys.filter((k) => !newKeys.has(k))
            );
          }

          batch.update(doc(db, 'voters', canonicalId), {
            name: nextVoter.name,
            classOrRole: nextVoter.classOrRole,
            category: 'siswa',
            nomorPemilih: '',
            nipNik: '',
            jabatanKelompok: '',
            assignedTpsId: cleanAssignedTpsId,
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.set(doc(db, 'voters', canonicalId), {
            voterNumber: canonicalId,
            name: nextVoter.name,
            classOrRole: nextVoter.classOrRole,
            category: 'siswa',
            nomorPemilih: '',
            nipNik: '',
            jabatanKelompok: '',
            assignedTpsId: cleanAssignedTpsId,
            hasVoted: false,
            votedAt: null,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        writeVoterLookupsToBatch(batch, nextVoter);
        await batch.commit();
        setIsFormOpen(false);
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, 'voters');
      } finally {
        setSaving(false);
      }
      return;
    }

    // Validasi khusus Non-Siswa (Kepala Sekolah / Guru / Tenaga Kependidikan)
    const cleanedNipNik = sanitizeVoterId(voterNumber.replace(/[^a-zA-Z0-9]/g, ''));
    let normalizedNomor = '';
    if (nomorPemilih.trim()) {
      const parsed = parseNomorPemilihNumeric(nomorPemilih);
      if (parsed !== null) {
        normalizedNomor = formatNomorPemilih(parsed);
      } else {
        normalizedNomor = normalizeLookupInput(nomorPemilih);
      }
    }

    if (!cleanedNipNik && !normalizedNomor) {
      setFormError('Non-siswa harus memiliki minimal Nomor Pemilih atau NIP/NIK.');
      return;
    }

    // Cek duplikat Nomor Pemilih
    if (normalizedNomor) {
      const dupNomor = voters.find(
        (v) =>
          v.id !== editingVoter?.id &&
          (v.nomorPemilih === normalizedNomor ||
            v.voterNumber === normalizedNomor ||
            v.nipNik === normalizedNomor)
      );
      if (dupNomor) {
        setFormError(
          `Nomor Pemilih "${normalizedNomor}" sudah digunakan oleh ${dupNomor.name}. Duplikat ditolak.`
        );
        return;
      }
    }

    // Cek duplikat NIP/NIK
    if (cleanedNipNik) {
      const dupNip = voters.find(
        (v) =>
          v.id !== editingVoter?.id &&
          (v.id === cleanedNipNik ||
            v.voterNumber === cleanedNipNik ||
            v.nipNik === cleanedNipNik ||
            v.nomorPemilih === cleanedNipNik)
      );
      if (dupNip) {
        setFormError(
          `NIP/NIK "${cleanedNipNik}" sudah terdaftar atas nama ${dupNip.name}. Duplikat ditolak.`
        );
        return;
      }
    }

    const effectiveCategory: VoterCategory =
      jabatanKelompok === 'Tenaga Kependidikan' ? 'karyawan' : 'guru';

    setSaving(true);
    try {
      const batch = writeBatch(db);
      const canonicalId = editingVoter
        ? editingVoter.id
        : cleanedNipNik || `NS_${normalizedNomor}`;

      const cleanAssignedTpsId =
        assignedTpsId && getTpsById(assignedTpsId, tpsList) ? assignedTpsId : '';

      const nextVoter: Voter = {
        id: canonicalId,
        voterNumber: canonicalId,
        name: trimmedName.slice(0, 120),
        classOrRole: trimmedRole.slice(0, 80),
        category: effectiveCategory,
        nomorPemilih: normalizedNomor.slice(0, 20),
        nipNik: cleanedNipNik.slice(0, 40),
        jabatanKelompok,
        assignedTpsId: cleanAssignedTpsId,
        hasVoted: editingVoter ? editingVoter.hasVoted : false,
        votedAt: editingVoter ? editingVoter.votedAt : null,
      };

      if (editingVoter) {
        if (isSuperAdmin) {
          const oldKeys = getKeysForVoter(editingVoter);
          const newKeys = new Set(getKeysForVoter(nextVoter));
          deleteVoterLookupsFromBatch(
            batch,
            oldKeys.filter((k) => !newKeys.has(k))
          );
        }

        batch.update(doc(db, 'voters', canonicalId), {
          name: nextVoter.name,
          classOrRole: nextVoter.classOrRole,
          category: effectiveCategory,
          nomorPemilih: nextVoter.nomorPemilih,
          nipNik: nextVoter.nipNik,
          jabatanKelompok,
          assignedTpsId: cleanAssignedTpsId,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(doc(db, 'voters', canonicalId), {
          voterNumber: canonicalId,
          name: nextVoter.name,
          classOrRole: nextVoter.classOrRole,
          category: effectiveCategory,
          nomorPemilih: nextVoter.nomorPemilih,
          nipNik: nextVoter.nipNik,
          jabatanKelompok,
          assignedTpsId: cleanAssignedTpsId,
          hasVoted: false,
          votedAt: null,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      writeVoterLookupsToBatch(batch, nextVoter);
      await batch.commit();
      if (normalizedNomor) {
        const parsedNum = parseNomorPemilihNumeric(normalizedNomor);
        if (parsedNum !== null) {
          await updateLastNomorPemilihFloor(settings, parsedNum);
        }
      }
      setIsFormOpen(false);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'voters');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteVoter = async (voter: Voter) => {
    if (!isSuperAdmin) return;
    try {
      const floorCandidate = Math.max(
        nomorFloor,
        getMaxNomorFromVoters(voters),
        parseNomorPemilihNumeric(voter.nomorPemilih) ?? 0
      );
      await updateLastNomorPemilihFloor(settings, floorCandidate);

      const hasAttendance = attendance.some((a) => a.id === voter.id);
      const batch = writeBatch(db);
      batch.delete(doc(db, 'voters', voter.id));
      deleteVoterLookupsFromBatch(batch, getKeysForVoter(voter));
      if (hasAttendance) {
        batch.delete(doc(db, 'attendance', voter.id));
      }
      await batch.commit();

      if (currentUser) {
        try {
          const logId = `del1_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          await setDoc(doc(db, 'auditLog', logId), {
            action: 'delete_voter',
            adminUid: currentUser.uid,
            adminName: (panitiaProfile?.name || currentUser.displayName || 'Admin').slice(0, 120),
            adminEmail: (panitiaProfile?.email || currentUser.email || 'admin@spensata.sch.id').slice(0, 160),
            scopeSummary: `Hapus 1 pemilih: ${voter.name} (${voter.nomorPemilih || voter.voterNumber})`.slice(0, 300),
            deletedCount: 1,
            failedCount: 0,
            attendanceDeletedCount: hasAttendance ? 1 : 0,
            electionOpenAtDelete: Boolean(settings.isElectionOpen),
            backupDownloaded: false,
            createdAt: serverTimestamp(),
          });
        } catch (err) {
          console.warn('Gagal mencatat auditLog hapus satuan:', err);
        }
      }

      setSelectedIds((prev) => {
        if (!prev.has(voter.id)) return prev;
        const next = new Set(prev);
        next.delete(voter.id);
        return next;
      });
      setConfirmDeleteId(null);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `voters/${voter.id}`);
    }
  };

  const handleCsvFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setCsvText(String(reader.result || ''));
      setImportFeedback(null);
    };
    reader.readAsText(file);
  };

  const handleRunCsvImport = async () => {
    const { validRows, errors } = parseVotersCsv(csvText, voters, nomorFloor, tpsList);

    if (validRows.length === 0) {
      setImportFeedback({
        added: 0,
        errors: errors.length > 0 ? errors : ['Tidak ada baris CSV valid yang dapat diimpor.'],
      });
      return;
    }

    setImporting(true);
    try {
      let maxImportedNomor = nomorFloor;
      // 120 baris per batch agar total write (1 voter + maks 3 voterLookup) <= 480 < 500
      for (let i = 0; i < validRows.length; i += 120) {
        const batch = writeBatch(db);
        validRows.slice(i, i + 120).forEach((row) => {
          const payload: Record<string, unknown> = {
            voterNumber: row.voterNumber,
            name: row.name,
            classOrRole: row.classOrRole,
            category: row.category,
            assignedTpsId: row.assignedTpsId || '',
            hasVoted: false,
            votedAt: null,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          if (row.category !== 'siswa') {
            payload.nomorPemilih = row.nomorPemilih;
            payload.nipNik = row.nipNik;
            payload.jabatanKelompok = row.jabatanKelompok;
            const parsed = parseNomorPemilihNumeric(row.nomorPemilih);
            if (parsed !== null && parsed > maxImportedNomor) {
              maxImportedNomor = parsed;
            }
          }
          batch.set(doc(db, 'voters', row.voterNumber), payload);

          writeVoterLookupsToBatch(batch, {
            id: row.voterNumber,
            voterNumber: row.voterNumber,
            name: row.name,
            classOrRole: row.classOrRole,
            category: row.category,
            nomorPemilih: row.nomorPemilih,
            nipNik: row.nipNik,
            jabatanKelompok: row.jabatanKelompok,
            assignedTpsId: row.assignedTpsId || '',
            hasVoted: false,
            votedAt: null,
          });
        });
        await batch.commit();
      }

      if (maxImportedNomor > nomorFloor) {
        await updateLastNomorPemilihFloor(settings, maxImportedNomor);
      }

      setImportFeedback({ added: validRows.length, errors });
      if (errors.length === 0) {
        setCsvText('');
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'voters/importCsv');
    } finally {
      setImporting(false);
    }
  };

  const handleApplyAutoNumbers = async () => {
    if (autoAssignments.length === 0) return;
    setAutoNumberSaving(true);
    try {
      let maxAssigned = nomorFloor;
      for (let i = 0; i < autoAssignments.length; i += 150) {
        const batch = writeBatch(db);
        autoAssignments.slice(i, i + 150).forEach(({ voter, assignedNomorPemilih, group }) => {
          const parsed = parseNomorPemilihNumeric(assignedNomorPemilih);
          if (parsed !== null && parsed > maxAssigned) maxAssigned = parsed;

          batch.update(doc(db, 'voters', voter.id), {
            nomorPemilih: assignedNomorPemilih,
            jabatanKelompok: voter.jabatanKelompok || group,
            updatedAt: serverTimestamp(),
          });
          writeVoterLookupsToBatch(batch, {
            ...voter,
            nomorPemilih: assignedNomorPemilih,
            jabatanKelompok: voter.jabatanKelompok || group,
          });
        });
        await batch.commit();
      }

      if (maxAssigned > nomorFloor) {
        await updateLastNomorPemilihFloor(settings, maxAssigned);
      }

      setAutoNumberSuccess(
        `Berhasil membuat ${autoAssignments.length} Nomor Pemilih otomatis untuk non-siswa.`
      );
      setIsAutoNumberOpen(false);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'voters/autoNumber');
    } finally {
      setAutoNumberSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {autoNumberSuccess && (
        <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/40 p-3.5 text-xs text-emerald-200 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{autoNumberSuccess}</span>
          </div>
          <button
            type="button"
            onClick={() => setAutoNumberSuccess(null)}
            className="text-emerald-300 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Toolbar Filter, Pencarian, dan Aksi */}
      <div className="bg-[#1e293b] border border-slate-700/80 rounded-2xl p-5 space-y-4">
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
                className={`px-4 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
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
              value={tpsFilter}
              onChange={(e) => setTpsFilter(e.target.value)}
              aria-label="Filter TPS Arahan"
              className="px-3 py-2 rounded-xl bg-[#0f172a] border border-slate-700 text-xs font-semibold text-slate-200 outline-none"
            >
              <option value="all">Semua TPS Arahan</option>
              {tpsList.map((tps) => (
                <option key={tps.id} value={tps.id}>
                  {tps.name}
                </option>
              ))}
              <option value="unassigned">Belum Diatur TPS</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                exportVotersToCsv(
                  filteredVoters,
                  `${onlyNotVoted ? 'belum-memilih' : 'data-pemilih'}-smpn1-tambak.csv`,
                  tpsList
                )
              }
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              <span>Ekspor CSV ({filteredVoters.length})</span>
            </button>

            {!onlyNotVoted && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setAutoNumberSuccess(null);
                    setIsAutoNumberOpen(true);
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                >
                  <Hash className="w-4 h-4" />
                  <span>Buat Nomor Pemilih Otomatis</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setImportFeedback(null);
                    setIsImportOpen(true);
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                >
                  <Upload className="w-4 h-4" />
                  <span>Impor CSV</span>
                </button>
                <button
                  type="button"
                  onClick={openAddModal}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  <span>Tambah Pemilih</span>
                </button>
                {isSuperAdmin && (
                  <button
                    type="button"
                    onClick={() => setIsBulkDeleteOpen(true)}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>
                      Hapus Data Pemilih
                      {selectedIds.size > 0 ? ` (${selectedIds.size})` : ''}
                    </span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari berdasarkan Nomor Pemilih (misal 001), NISN, NIP/NIK, nama, atau kelas/jabatan..."
            className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
          />
        </div>
      </div>

      {/* Tabel Data Pemilih */}
      <div className="bg-[#1e293b] border border-slate-700/80 rounded-2xl overflow-hidden">
        {!onlyNotVoted && isSuperAdmin && filteredVoters.length > 0 && (
          <div className="px-4 py-2.5 bg-[#0f172a]/70 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
            <label className="inline-flex items-center gap-2 text-slate-300 font-semibold cursor-pointer">
              <input
                type="checkbox"
                checked={allFilteredSelected}
                onChange={toggleSelectAllFiltered}
                className="w-4 h-4 accent-rose-500 rounded cursor-pointer"
              />
              <span>Pilih semua di halaman ini ({filteredVoters.length})</span>
            </label>
            {selectedVisibleCount > 0 && (
              <div className="flex items-center gap-3">
                <span className="text-rose-300 font-bold">
                  {selectedVisibleCount} baris dipilih
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="text-slate-400 hover:text-white underline cursor-pointer"
                >
                  Bersihkan pilihan
                </button>
              </div>
            )}
          </div>
        )}
        {filteredVoters.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-400">
            {onlyNotVoted
              ? 'Semua pemilih pada filter ini sudah menggunakan hak suaranya.'
              : 'Tidak ada data pemilih yang cocok dengan pencarian.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#0f172a] text-xs uppercase text-slate-400 border-b border-slate-700/80">
                <tr>
                  {!onlyNotVoted && isSuperAdmin && (
                    <th className="pl-4 pr-2 py-3.5 w-10">
                      <input
                        type="checkbox"
                        checked={allFilteredSelected}
                        onChange={toggleSelectAllFiltered}
                        aria-label="Pilih semua di halaman ini"
                        className="w-4 h-4 accent-rose-500 rounded cursor-pointer"
                      />
                    </th>
                  )}
                  <th className="px-4 py-3.5">Nomor Pemilih</th>
                  <th className="px-4 py-3.5">NISN / NIP / NIK</th>
                  <th className="px-4 py-3.5">Nama Lengkap</th>
                  <th className="px-4 py-3.5">Jabatan / Kelompok</th>
                  <th className="px-4 py-3.5">Kategori</th>
                  <th className="px-4 py-3.5">TPS Arahan</th>
                  <th className="px-4 py-3.5">Status</th>
                  {!onlyNotVoted && <th className="px-4 py-3.5 text-right">Aksi</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {filteredVoters.map((v) => {
                  const isStudent = v.category === 'siswa';
                  const nipOrNisn = getDisplayNipNik(v);
                  const groupLabel = isStudent
                    ? ''
                    : v.jabatanKelompok || inferJabatanKelompok(v.category, v.classOrRole);
                  const assignedTps = getTpsById(v.assignedTpsId, tpsList);
                  return (
                    <tr
                      key={v.id}
                      className={`hover:bg-slate-800/40 transition-colors ${
                        isSuperAdmin && selectedIds.has(v.id) ? 'bg-rose-500/5' : ''
                      }`}
                    >
                      {!onlyNotVoted && isSuperAdmin && (
                        <td className="pl-4 pr-2 py-3">
                          <input
                            type="checkbox"
                            checked={selectedIds.has(v.id)}
                            onChange={() => toggleSelectRow(v.id)}
                            aria-label={`Pilih ${v.name}`}
                            className="w-4 h-4 accent-rose-500 rounded cursor-pointer"
                          />
                        </td>
                      )}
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
                      <td className="px-4 py-3 text-slate-300">
                        {getCategoryLabel(v.category)}
                      </td>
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
                      <td className="px-4 py-3">
                        {v.hasVoted ? (
                          <span className="text-xs font-bold text-emerald-400">
                            ✓ Sudah Memilih
                          </span>
                        ) : (
                          <span className="text-xs font-bold text-amber-400">
                            • Belum Memilih
                          </span>
                        )}
                      </td>
                      {!onlyNotVoted && (
                        <td className="px-4 py-3 text-right">
                          {confirmDeleteId === v.id ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleDeleteVoter(v)}
                                className="px-2.5 py-1 rounded-lg bg-rose-600 text-white text-xs font-bold cursor-pointer"
                              >
                                Hapus
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2.5 py-1 rounded-lg bg-slate-700 text-slate-200 text-xs cursor-pointer"
                              >
                                Batal
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openEditModal(v)}
                                className="p-2 rounded-lg bg-[#0f172a] hover:bg-slate-700 text-slate-300 cursor-pointer"
                                aria-label={`Ubah ${v.name}`}
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              {isSuperAdmin && (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(v.id)}
                                  className="p-2 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 cursor-pointer"
                                  aria-label={`Hapus ${v.name}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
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
      </div>

      {/* Modal Tambah / Ubah Pemilih Manual */}
      {isFormOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-[#1e293b] border border-slate-700 rounded-2xl max-w-md w-full p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-5">
              <h2 className="text-lg font-bold text-white">
                {editingVoter ? 'Ubah Data Pemilih' : 'Tambah Pemilih Baru'}
              </h2>
              <button
                type="button"
                onClick={() => setIsFormOpen(false)}
                className="p-2 rounded-xl bg-slate-800 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveVoter} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Kategori
                </label>
                <select
                  value={category}
                  disabled={Boolean(editingVoter && editingVoter.category === 'siswa')}
                  onChange={(e) => handleCategoryChangeInModal(e.target.value as VoterCategory)}
                  className="w-full px-3 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 disabled:opacity-60 text-white text-sm outline-none"
                >
                  <option value="siswa">Siswa</option>
                  <option value="guru">Guru</option>
                  <option value="karyawan">Tenaga Kependidikan</option>
                </select>
              </div>

              {category === 'siswa' ? (
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    NISN
                  </label>
                  <input
                    type="text"
                    disabled={Boolean(editingVoter)}
                    value={voterNumber}
                    onChange={(e) => setVoterNumber(e.target.value)}
                    placeholder="Contoh: 0091234506"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 disabled:opacity-60 text-white font-mono-num text-sm outline-none focus:border-blue-500"
                  />
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Nomor Pemilih
                    </label>
                    <input
                      type="text"
                      value={nomorPemilih}
                      onChange={(e) => setNomorPemilih(e.target.value)}
                      placeholder="Misal: 001"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 text-white font-mono-num text-sm outline-none focus:border-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      NIP / NIK (Opsional)
                    </label>
                    <input
                      type="text"
                      value={voterNumber}
                      onChange={(e) => setVoterNumber(e.target.value)}
                      placeholder="Contoh: 198405..."
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 text-white font-mono-num text-sm outline-none focus:border-blue-500"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Nama Lengkap
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Contoh: Budi Santoso, S.Pd."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 text-white text-sm outline-none focus:border-blue-500"
                />
              </div>

              {category !== 'siswa' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    Jabatan / Kelompok
                  </label>
                  <select
                    value={jabatanKelompok}
                    onChange={(e) => {
                      const val = e.target.value as NonStudentGroup;
                      setJabatanKelompok(val);
                      if (val === 'Tenaga Kependidikan') setCategory('karyawan');
                      else setCategory('guru');
                    }}
                    className="w-full px-3 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 text-white text-sm outline-none"
                  >
                    <option value="Kepala Sekolah">Kepala Sekolah</option>
                    <option value="Wakil Kepala Sekolah">Wakil Kepala Sekolah</option>
                    <option value="Guru">Guru</option>
                    <option value="Tenaga Kependidikan">Tenaga Kependidikan</option>
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  {category === 'siswa' ? 'Kelas' : 'Keterangan Jabatan'}
                </label>
                <input
                  type="text"
                  value={classOrRole}
                  onChange={(e) => setClassOrRole(e.target.value)}
                  placeholder={
                    category === 'siswa'
                      ? 'Contoh: 9A'
                      : 'Contoh: Kepala Sekolah / Guru IPA / Staf Tata Usaha'
                  }
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 text-white text-sm outline-none focus:border-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  TPS Arahan (Opsional)
                </label>
                <select
                  value={assignedTpsId}
                  onChange={(e) => setAssignedTpsId(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 text-white text-sm outline-none focus:border-blue-500"
                >
                  <option value="">Belum diatur / Fleksibel</option>
                  {tpsList.map((tps) => (
                    <option key={tps.id} value={tps.id}>
                      {tps.name}
                    </option>
                  ))}
                </select>
              </div>

              {formError && (
                <div className="rounded-xl bg-rose-500/10 border border-rose-500/40 p-3 text-xs text-rose-200">
                  {formError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsFormOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-slate-200 text-sm font-semibold cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-bold cursor-pointer"
                >
                  {saving ? 'Menyimpan...' : 'Simpan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Pratinjau Buat Nomor Pemilih Otomatis */}
      {isAutoNumberOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-[#1e293b] border border-slate-700 rounded-2xl max-w-2xl w-full max-h-[90vh] flex flex-col p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-white">
                  Buat Nomor Pemilih Otomatis (Non-Siswa)
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Urutan kelompok: Kepala Sekolah → Guru → Tenaga Kependidikan. Nomor yang sudah ada tidak berubah.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsAutoNumberOpen(false)}
                className="p-2 rounded-xl bg-slate-800 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl bg-[#0f172a] border border-slate-700/80 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-slate-300 space-y-0.5">
                <div>
                  Nomor tertinggi saat ini:{' '}
                  <strong className="font-mono-num text-emerald-400">{highestExistingNomor}</strong>
                </div>
                <div>
                  Non-siswa belum bernomor:{' '}
                  <strong className="font-mono-num text-white">{autoAssignments.length}</strong> orang
                </div>
              </div>

              <div className="flex items-center gap-2 text-xs">
                <span className="text-slate-400">Urutan dalam kelompok:</span>
                <button
                  type="button"
                  onClick={() => setAutoNumberOrder('name')}
                  className={`px-3 py-1.5 rounded-lg font-bold cursor-pointer ${
                    autoNumberOrder === 'name'
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-800 text-slate-300'
                  }`}
                >
                  Abjad Nama
                </button>
                <button
                  type="button"
                  onClick={() => setAutoNumberOrder('data')}
                  className={`px-3 py-1.5 rounded-lg font-bold cursor-pointer ${
                    autoNumberOrder === 'data'
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-800 text-slate-300'
                  }`}
                >
                  Urutan Data
                </button>
              </div>
            </div>

            {autoAssignments.length === 0 ? (
              <div className="rounded-xl bg-[#0f172a] border border-slate-800 p-8 text-center text-sm text-slate-300">
                Semua pemilih non-siswa (Kepala Sekolah, Guru, Tenaga Kependidikan) sudah memiliki Nomor Pemilih.
              </div>
            ) : (
              <div className="flex-1 overflow-y-auto rounded-xl border border-slate-700/80">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0f172a] text-slate-400 uppercase sticky top-0">
                    <tr>
                      <th className="px-4 py-2.5">Nomor Baru</th>
                      <th className="px-4 py-2.5">Nama</th>
                      <th className="px-4 py-2.5">Jabatan</th>
                      <th className="px-4 py-2.5">Kelompok</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {autoAssignments.map((item) => (
                      <tr key={item.voter.id}>
                        <td className="px-4 py-2.5 font-mono-num font-bold text-emerald-400">
                          {item.assignedNomorPemilih}
                        </td>
                        <td className="px-4 py-2.5 font-semibold text-white">
                          {item.voter.name}
                        </td>
                        <td className="px-4 py-2.5 text-slate-300">{item.voter.classOrRole}</td>
                        <td className="px-4 py-2.5 text-slate-300">{item.group}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-700">
              <button
                type="button"
                onClick={() => setIsAutoNumberOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-slate-200 text-sm font-semibold cursor-pointer"
              >
                Tutup
              </button>
              {autoAssignments.length > 0 && (
                <button
                  type="button"
                  disabled={autoNumberSaving}
                  onClick={() => void handleApplyAutoNumbers()}
                  className="px-5 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-sm font-bold cursor-pointer"
                >
                  {autoNumberSaving
                    ? 'Menyimpan...'
                    : `Simpan ${autoAssignments.length} Nomor Pemilih`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal Impor CSV Pemilih */}
      {isImportOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-[#1e293b] border border-slate-700 rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-white">Impor Data Pemilih (CSV)</h2>
              <button
                type="button"
                onClick={() => setIsImportOpen(false)}
                className="p-2 rounded-xl bg-slate-800 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl bg-[#0f172a] border border-slate-700/80 p-4 text-xs text-slate-300 space-y-2">
              <div>
                <div className="font-bold text-white">Format CSV Non-Siswa (5–6 kolom):</div>
                <code className="block text-emerald-400 mt-0.5">
                  nomor_pemilih, nip_nik, nama, jabatan, kategori, tps
                </code>
                <div className="text-slate-400 mt-0.5">
                  Kosongkan <code className="text-slate-200">nomor_pemilih</code> untuk penomoran otomatis. Kolom <code className="text-slate-200">tps</code> opsional (misal: <code className="text-slate-200">TPS 1</code> atau <code className="text-slate-200">1</code>). Kategori: <code className="text-slate-200">guru</code> atau <code className="text-slate-200">tenaga kependidikan</code>.
                </div>
              </div>
              <div className="pt-2 border-t border-slate-800">
                <div className="font-bold text-white">Format CSV Siswa (4–5 kolom):</div>
                <code className="block text-blue-400 mt-0.5">
                  NISN, Nama Lengkap, Kelas, siswa, tps
                </code>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Pilih File .CSV (Opsional)
              </label>
              <input
                type="file"
                accept=".csv,text/csv"
                onChange={handleCsvFileUpload}
                className="block w-full text-xs text-slate-300 file:mr-4 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-bold file:bg-blue-600 file:text-white hover:file:bg-blue-500 cursor-pointer"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Atau Tempel Isi CSV Langsung
              </label>
              <textarea
                rows={6}
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                placeholder={'nomor_pemilih,nip_nik,nama,jabatan,kategori,tps\n005,198201012009011005,Siti Aminah M.Pd.,Guru Matematika,guru,TPS 1\n,199003112018011004,Agus Salim,Staf Tata Usaha,tenaga kependidikan,TPS 2\n0098877661,Andi Pratama,7B,siswa,TPS 1'}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#0f172a] border border-slate-700 text-white font-mono-num text-xs outline-none focus:border-blue-500"
              />
            </div>

            {importFeedback && (
              <div className="space-y-2">
                {importFeedback.added > 0 && (
                  <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/40 p-3 text-xs text-emerald-200 flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Berhasil mengimpor {importFeedback.added} pemilih baru.</span>
                  </div>
                )}
                {importFeedback.errors.length > 0 && (
                  <div className="rounded-xl bg-amber-500/10 border border-amber-500/40 p-3 text-xs text-amber-200 space-y-1 max-h-36 overflow-y-auto">
                    <div className="font-bold flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 text-amber-400" />
                      <span>Baris yang ditolak / duplikat ({importFeedback.errors.length}):</span>
                    </div>
                    <ul className="list-disc list-inside space-y-0.5">
                      {importFeedback.errors.map((err, i) => (
                        <li key={i}>{err}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-700">
              <button
                type="button"
                onClick={() => setIsImportOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-slate-200 text-sm font-semibold cursor-pointer"
              >
                Tutup
              </button>
              <button
                type="button"
                disabled={importing || !csvText.trim()}
                onClick={handleRunCsvImport}
                className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-sm font-bold cursor-pointer"
              >
                {importing ? 'Mengimpor...' : 'Proses Impor CSV'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Hapus Data Pemilih Massal (Khusus Admin) */}
      {isBulkDeleteOpen && isSuperAdmin && currentUser && panitiaProfile && (
        <BulkDeleteVotersModal
          voters={voters}
          attendance={attendance}
          filteredVoters={filteredVoters}
          selectedTableIds={selectedIds}
          settings={settings}
          currentUser={currentUser}
          panitiaProfile={panitiaProfile}
          hasActiveTableFilter={
            categoryFilter !== 'all' ||
            classFilter !== 'all' ||
            tpsFilter !== 'all' ||
            searchQuery.trim() !== ''
          }
          onClose={() => setIsBulkDeleteOpen(false)}
          onRemoveDeletedFromSelection={(deletedIds) => {
            setSelectedIds((prev) => {
              const next = new Set(prev);
              deletedIds.forEach((id) => next.delete(id));
              return next;
            });
          }}
        />
      )}
    </div>
  );
};
