/**
 * Utilitas pembacaan dan pemformatan timestamp Firestore yang aman terhadap
 * nilai undefined, null, objek tanpa seconds, string, number, dan Date.
 */

interface TimestampLike {
  toMillis?: () => number;
  toDate?: () => Date;
  seconds?: number;
  nanoseconds?: number;
  _seconds?: number;
  _nanoseconds?: number;
}

/**
 * Mengubah nilai timestamp Firestore / Date / string / number menjadi milidetik secara aman.
 * Selalu mengembalikan 0 bila nilai kosong atau tidak valid.
 */
export function timestampToMillis(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;

  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : 0;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }

  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  if (typeof value === 'object') {
    const ts = value as TimestampLike;

    try {
      if (typeof ts?.toMillis === 'function') {
        const ms = ts.toMillis();
        if (typeof ms === 'number' && Number.isFinite(ms)) return ms;
      }
    } catch {
      // Abaikan jika pemanggilan toMillis gagal pada objek tidak lengkap
    }

    try {
      if (typeof ts?.toDate === 'function') {
        const d = ts.toDate();
        if (d instanceof Date) {
          const ms = d.getTime();
          if (Number.isFinite(ms)) return ms;
        }
      }
    } catch {
      // Abaikan jika pemanggilan toDate gagal pada objek tidak lengkap
    }

    const rawSeconds =
      typeof ts?.seconds === 'number'
        ? ts.seconds
        : typeof ts?._seconds === 'number'
        ? ts._seconds
        : null;

    if (rawSeconds !== null && Number.isFinite(rawSeconds)) {
      const rawNanos =
        typeof ts?.nanoseconds === 'number'
          ? ts.nanoseconds
          : typeof ts?._nanoseconds === 'number'
          ? ts._nanoseconds
          : 0;
      const ms = rawSeconds * 1000 + Math.floor((Number.isFinite(rawNanos) ? rawNanos : 0) / 1e6);
      return Number.isFinite(ms) ? ms : 0;
    }
  }

  return 0;
}

/**
 * Memformat timestamp menjadi string tanggal/waktu Indonesia yang rapi.
 * Mengembalikan fallback ("Baru saja") bila timestamp kosong atau belum selesai ditulis server.
 */
export function formatTimestampId(value: unknown, fallback = 'Baru saja'): string {
  const ms = timestampToMillis(value);
  if (ms <= 0) return fallback;
  try {
    return new Date(ms).toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return fallback;
  }
}

/**
 * Memeriksa apakah suatu nilai merupakan Firestore Timestamp yang valid (memiliki seconds/toMillis).
 */
export function isValidFirestoreTimestamp(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const ts = value as TimestampLike;
  if (typeof ts?.seconds === 'number' && Number.isFinite(ts.seconds)) {
    return true;
  }
  try {
    if (typeof ts?.toMillis === 'function') {
      const ms = ts.toMillis();
      return typeof ms === 'number' && Number.isFinite(ms);
    }
  } catch {
    return false;
  }
  return false;
}
