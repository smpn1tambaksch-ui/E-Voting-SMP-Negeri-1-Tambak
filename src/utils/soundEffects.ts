/**
 * Efek suara notifikasi singkat menggunakan Web Audio API
 * untuk meja registrasi daftar hadir pemilih (tanpa dependensi file audio eksternal).
 */

export type AttendanceSoundType = 'success' | 'warning' | 'error';

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;

  if (!sharedAudioCtx) {
    sharedAudioCtx = new AudioCtx();
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume();
  }
  return sharedAudioCtx;
}

/**
 * Memainkan nada singkat sesuai status hasil registrasi kehadiran.
 */
export function playAttendanceSound(
  type: AttendanceSoundType,
  enabled: boolean
): void {
  if (!enabled) return;

  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;

    const scheduleTone = (
      freq: number,
      startOffset: number,
      duration: number,
      wave: OscillatorType,
      peakGain = 0.16
    ) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = wave;
      osc.frequency.setValueAtTime(freq, now + startOffset);

      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(peakGain, now + startOffset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    if (type === 'success') {
      // Nada ganda cerah (C5 -> E5 -> G5)
      scheduleTone(523.25, 0, 0.11, 'sine', 0.18);
      scheduleTone(659.25, 0.09, 0.14, 'sine', 0.18);
      scheduleTone(783.99, 0.19, 0.18, 'sine', 0.16);
    } else if (type === 'warning') {
      // Nada ganda datar untuk peringatan (sudah hadir / sudah memilih)
      scheduleTone(440, 0, 0.12, 'triangle', 0.16);
      scheduleTone(440, 0.16, 0.15, 'triangle', 0.16);
    } else {
      // Nada turun tegas untuk gagal / tidak ditemukan
      scheduleTone(280, 0, 0.14, 'sawtooth', 0.12);
      scheduleTone(190, 0.14, 0.22, 'sawtooth', 0.12);
    }
  } catch {
    // Abaikan jika browser memblokir AudioContext sebelum interaksi pengguna
  }
}
