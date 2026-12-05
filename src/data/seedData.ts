/**
 * Data uji coba (dummy) untuk E-Voting SMP Negeri 1 Tambak:
 * - 5 Siswa (hanya NISN, tanpa Nomor Pemilih)
 * - 1 Kepala Sekolah (Nomor Pemilih 001)
 * - 2 Guru (Nomor Pemilih 002, 003)
 * - 1 Tenaga Kependidikan (Nomor Pemilih 004)
 * - 2 Paslon per organisasi (OSIS, Pramuka, PMR)
 */

import {
  collection,
  doc,
  getDocs,
  query,
  serverTimestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { DEFAULT_SETTINGS, Organization, Voter, VoterCategory } from '../types';
import { buildSettingsWritePayload } from '../utils/tpsUtils';
import { getKeysForVoter, writeVoterLookupsToBatch } from '../utils/voterLookup';

interface DummyVoter {
  voterNumber: string;
  name: string;
  classOrRole: string;
  category: VoterCategory;
  nomorPemilih?: string;
  nipNik?: string;
  jabatanKelompok?: string;
  assignedTpsId?: string;
}

interface DummyCandidate {
  id: string;
  org: Organization;
  number: number;
  ketuaName: string;
  wakilName: string;
  photoUrl: string;
  vision: string;
  mission: string;
}

export const DUMMY_VOTERS: DummyVoter[] = [
  { voterNumber: '0091234501', name: 'Ahmad Fauzi Pratama', classOrRole: '9A', category: 'siswa', assignedTpsId: 'tps_3' },
  { voterNumber: '0091234502', name: 'Siti Nur Aisyah', classOrRole: '9B', category: 'siswa', assignedTpsId: 'tps_3' },
  { voterNumber: '0091234503', name: 'Dimas Aditya Saputra', classOrRole: '8A', category: 'siswa', assignedTpsId: 'tps_2' },
  { voterNumber: '0091234504', name: 'Nabila Putri Rahmawati', classOrRole: '8B', category: 'siswa', assignedTpsId: 'tps_2' },
  { voterNumber: '0091234505', name: 'Rizky Maulana Hakim', classOrRole: '7A', category: 'siswa', assignedTpsId: 'tps_1' },
  {
    voterNumber: '197004101995121001',
    nipNik: '197004101995121001',
    nomorPemilih: '001',
    name: 'Drs. H. Ahmad Subekti, M.Pd.',
    classOrRole: 'Kepala Sekolah',
    jabatanKelompok: 'Kepala Sekolah',
    category: 'guru',
    assignedTpsId: 'tps_1',
  },
  {
    voterNumber: '198405122010011001',
    nipNik: '198405122010011001',
    nomorPemilih: '002',
    name: 'Budi Santoso, S.Pd.',
    classOrRole: 'Guru IPA',
    jabatanKelompok: 'Guru',
    category: 'guru',
    assignedTpsId: 'tps_1',
  },
  {
    voterNumber: '198811232015022002',
    nipNik: '198811232015022002',
    nomorPemilih: '003',
    name: 'Ratna Dewi Lestari, M.Pd.',
    classOrRole: 'Guru Bahasa Indonesia',
    jabatanKelompok: 'Guru',
    category: 'guru',
    assignedTpsId: 'tps_1',
  },
  {
    voterNumber: '199203152019031003',
    nipNik: '199203152019031003',
    nomorPemilih: '004',
    name: 'Hendro Wijaya',
    classOrRole: 'Staf Tata Usaha',
    jabatanKelompok: 'Tenaga Kependidikan',
    category: 'karyawan',
    assignedTpsId: 'tps_2',
  },
];

export const DUMMY_CANDIDATES: DummyCandidate[] = [
  {
    id: 'osis_1',
    org: 'OSIS',
    number: 1,
    ketuaName: 'Bagas Prasetyo',
    wakilName: 'Zahra Amelia',
    photoUrl: '',
    vision: 'Mewujudkan OSIS SMPN 1 Tambak yang aktif, kreatif, berakhlak mulia, dan berprestasi di era digital.',
    mission:
      '1. Menghidupkan kembali ekstrakurikuler minat dan bakat siswa.\n2. Mengadakan program Jumat Bersih dan Peduli Lingkungan.\n3. Membuka kotak aspirasi siswa secara berkala dan transparan.',
  },
  {
    id: 'osis_2',
    org: 'OSIS',
    number: 2,
    ketuaName: 'Farhan Ramadhan',
    wakilName: 'Keisha Maharani',
    photoUrl: '',
    vision: 'Menjadikan OSIS sebagai wadah kolaborasi siswa yang disiplin, inklusif, dan berdaya saing.',
    mission:
      '1. Menyelenggarakan pekan olahraga dan seni antar kelas.\n2. Meningkatkan literasi sekolah lewat pojok baca digital.\n3. Menggalakkan budaya 5S (Senyum, Sapa, Salam, Sopan, Santun).',
  },
  {
    id: 'pramuka_1',
    org: 'PRAMUKA',
    number: 1,
    ketuaName: 'Teguh Wibowo',
    wakilName: 'Intan Permatasari',
    photoUrl: '',
    vision: 'Membentuk Pramuka Penggalang SMPN 1 Tambak yang tangguh, mandiri, dan cinta alam.',
    mission:
      '1. Latihan rutin keterampilan kepramukaan yang menyenangkan.\n2. Mengadakan perkemahan bakti dan penanaman pohon.\n3. Membina regu inti untuk lomba tingkat kwartir ranting.',
  },
  {
    id: 'pramuka_2',
    org: 'PRAMUKA',
    number: 2,
    ketuaName: 'Arif Hidayatullah',
    wakilName: 'Melati Kusuma',
    photoUrl: '',
    vision: 'Pramuka berkarakter Dasa Darma, siap menolong sesama, dan unggul dalam prestasi.',
    mission:
      '1. Menguatkan kedisiplinan upacara dan baris-berbaris.\n2. Mengembangkan pioneering dan tali-temali kreatif.\n3. Menjalin kerja sama kegiatan sosial bersama masyarakat Tambak.',
  },
  {
    id: 'pmr_1',
    org: 'PMR',
    number: 1,
    ketuaName: 'Nadia Syifa Azzahra',
    wakilName: 'Fajar Nugroho',
    photoUrl: '',
    vision: 'Mewujudkan PMR Madya yang sigap, terampil dalam pertolongan pertama, dan berjiwa kemanusiaan.',
    mission:
      '1. Pelatihan P3K dan tandu darurat rutin setiap minggu.\n2. Menjaga kesiapsiagaan pos UKS saat upacara dan acara sekolah.\n3. Kampanye pola hidup bersih dan sehat untuk seluruh warga sekolah.',
  },
  {
    id: 'pmr_2',
    org: 'PMR',
    number: 2,
    ketuaName: 'Aulia Rahma Putri',
    wakilName: 'Ilham Saputra',
    photoUrl: '',
    vision: 'PMR SMPN 1 Tambak sebagai garda terdepan kepedulian kesehatan dan solidaritas siswa.',
    mission:
      '1. Mengadakan penyuluhan gizi seimbang dan kesehatan remaja.\n2. Menggalang aksi sosial tanggap bencana bersama PMI.\n3. Melengkapi dan merawat kotak P3K di setiap ruang kelas.',
  },
];

async function queryDocsWithContext(
  q: ReturnType<typeof query>,
  collectionPath: string
) {
  try {
    return await getDocs(q);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, collectionPath);
  }
}

/**
 * Mengisi ulang seluruh data uji coba (menghapus suara, kehadiran, indeks lookup, kandidat, dan pemilih lama,
 * lalu menuliskan pemilih, lookup index, paslon, contoh kehadiran uji coba, dan pengaturan default).
 */
export async function resetDummyData(
  preserveLogoAndOpen = false,
  currentLogo = '',
  currentOpen = false,
  includeSampleAttendance = true
): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    handleFirestoreError(
      new Error('Sesi login tidak aktif. Silakan masuk ulang sebagai Admin Utama.'),
      OperationType.WRITE,
      'resetDummyData'
    );
  }

  let currentOp: OperationType = OperationType.WRITE;
  let currentPath = 'resetDummyData';

  try {
    // 1. Ambil & hapus dokumen lama di koleksi votes, attendance, voterLookup, candidates, dan voters
    const [votesSnap, attendanceSnap, lookupSnap, candSnap, votersSnap] = await Promise.all([
      queryDocsWithContext(
        query(collection(db, 'votes'), where('electionScope', '==', 'smpn1tambak')),
        'votes'
      ),
      queryDocsWithContext(
        query(collection(db, 'attendance'), where('category', 'in', ['siswa', 'guru', 'karyawan'])),
        'attendance'
      ),
      queryDocsWithContext(
        query(collection(db, 'voterLookup'), where('voterId', '>=', '')),
        'voterLookup'
      ),
      queryDocsWithContext(
        query(collection(db, 'candidates'), where('org', 'in', ['OSIS', 'PRAMUKA', 'PMR'])),
        'candidates'
      ),
      queryDocsWithContext(
        query(collection(db, 'voters'), where('category', 'in', ['siswa', 'guru', 'karyawan'])),
        'voters'
      ),
    ]);

    const deleteTasks = [
      { path: 'votes', refs: votesSnap.docs.map((d) => d.ref) },
      { path: 'attendance', refs: attendanceSnap.docs.map((d) => d.ref) },
      { path: 'voterLookup', refs: lookupSnap.docs.map((d) => d.ref) },
      { path: 'candidates', refs: candSnap.docs.map((d) => d.ref) },
      { path: 'voters', refs: votersSnap.docs.map((d) => d.ref) },
    ];

    for (const task of deleteTasks) {
      if (task.refs.length === 0) continue;
      currentOp = OperationType.DELETE;
      currentPath = task.path;
      for (let i = 0; i < task.refs.length; i += 400) {
        const batch = writeBatch(db);
        task.refs.slice(i, i + 400).forEach((ref) => batch.delete(ref));
        await batch.commit();
      }
    }

    // 2. Tulis pengaturan, paslon uji coba, pemilih uji coba, dan indeks voterLookup (chunked <= 400 op)
    currentOp = OperationType.WRITE;
    currentPath = 'settings/election & candidates';

    let seedBatch = writeBatch(db);
    let opCount = 0;

    const flushSeedBatch = async () => {
      if (opCount > 0) {
        await seedBatch.commit();
        seedBatch = writeBatch(db);
        opCount = 0;
      }
    };

    const safeLogo = preserveLogoAndOpen
      ? String(currentLogo || '').trim().slice(0, 500)
      : '';

    seedBatch.set(
      doc(db, 'settings', 'election'),
      buildSettingsWritePayload(DEFAULT_SETTINGS, {
        schoolLogoUrl: safeLogo,
        isElectionOpen: preserveLogoAndOpen ? Boolean(currentOpen) : false,
        lastNomorPemilih: 4,
      })
    );
    opCount += 1;

    for (const c of DUMMY_CANDIDATES) {
      if (opCount >= 380) await flushSeedBatch();
      seedBatch.set(doc(db, 'candidates', c.id), {
        org: c.org,
        number: c.number,
        ketuaName: c.ketuaName,
        wakilName: c.wakilName,
        photoUrl: c.photoUrl,
        vision: c.vision,
        mission: c.mission,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      opCount += 1;
    }

    currentPath = 'voters & voterLookup';
    for (const v of DUMMY_VOTERS) {
      const voterObj: Voter = {
        id: v.voterNumber,
        voterNumber: v.voterNumber,
        name: v.name,
        classOrRole: v.classOrRole,
        category: v.category,
        nomorPemilih: v.nomorPemilih,
        nipNik: v.nipNik,
        jabatanKelompok: v.jabatanKelompok,
        hasVoted: false,
        votedAt: null,
      };
      const neededOps = 1 + getKeysForVoter(voterObj).length;
      if (opCount + neededOps > 380) {
        await flushSeedBatch();
      }

      const payload: Record<string, unknown> = {
        voterNumber: v.voterNumber,
        name: v.name,
        classOrRole: v.classOrRole,
        category: v.category,
        assignedTpsId: v.assignedTpsId || '',
        hasVoted: false,
        votedAt: null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (v.category !== 'siswa') {
        if (v.nomorPemilih) payload.nomorPemilih = v.nomorPemilih;
        if (v.nipNik) payload.nipNik = v.nipNik;
        if (v.jabatanKelompok) payload.jabatanKelompok = v.jabatanKelompok;
      }
      seedBatch.set(doc(db, 'voters', v.voterNumber), payload);
      writeVoterLookupsToBatch(seedBatch, voterObj);
      opCount += neededOps;
    }

    await flushSeedBatch();

    // 3. Isi 3 contoh data kehadiran uji coba setelah dokumen voters tersimpan
    if (includeSampleAttendance) {
      currentOp = OperationType.CREATE;
      currentPath = 'attendance';
      const sampleVoters = [DUMMY_VOTERS[0], DUMMY_VOTERS[1], DUMMY_VOTERS[5]];
      const attBatch = writeBatch(db);
      sampleVoters.forEach((sv, idx) => {
        const deskTpsId = sv.assignedTpsId || 'tps_1';
        attBatch.set(doc(db, 'attendance', sv.voterNumber), {
          voterNumber: sv.voterNumber,
          name: sv.name,
          classOrRole: sv.classOrRole,
          category: sv.category,
          tpsId: deskTpsId,
          assignedTpsId: sv.assignedTpsId || '',
          isDifferentTps: false,
          checkedInAt: serverTimestamp(),
          checkedInBy: uid,
          method: idx === 1 ? 'manual' : 'qr',
        });
      });
      await attBatch.commit();
    }
  } catch (error) {
    // Jika error sudah diformat oleh queryDocsWithContext / handleFirestoreError, lempar langsung agar konteks koleksi tetap terjaga
    if (error instanceof Error && error.message.startsWith('{"error":')) {
      throw error;
    }
    handleFirestoreError(error, currentOp, currentPath);
  }
}
