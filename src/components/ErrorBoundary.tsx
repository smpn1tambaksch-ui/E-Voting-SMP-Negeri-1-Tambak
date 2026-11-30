import React from 'react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  inline?: boolean;
  sectionName?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/**
 * ErrorBoundary untuk menangkap error runtime maupun error izin Firestore
 * agar aplikasi menampilkan pesan yang informatif dan dapat dipulihkan.
 * Mendukung mode penuh (halaman) maupun mode inline (per menu admin).
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, errorMessage: error.message || 'Terjadi kesalahan sistem.' };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('ErrorBoundary menangkap error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      let friendlyMsg = this.state.errorMessage;
      try {
        const parsed = JSON.parse(this.state.errorMessage);
        if (parsed && parsed.error) {
          friendlyMsg = `Operasi database (${parsed.operationType} pada ${parsed.path}) ditolak: ${parsed.error}`;
        }
      } catch {
        // Bukan JSON error Firestore, tampilkan pesan asli
      }

      if (this.props.inline) {
        return (
          <div className="bg-[#1e293b] border border-rose-500/40 rounded-2xl p-6 sm:p-8 shadow-xl">
            <div className="text-2xl mb-2">⚠️</div>
            <h2 className="text-lg font-bold text-white mb-1.5">
              Terjadi Gangguan Sistem
              {this.props.sectionName ? ` (${this.props.sectionName})` : ''}
            </h2>
            <p className="text-sm text-slate-300 leading-relaxed mb-5 break-words">
              {friendlyMsg}
            </p>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, errorMessage: '' })}
                className="px-4 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                Coba Lagi
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                Muat Ulang Halaman
              </button>
            </div>
          </div>
        );
      }

      return (
        <div className="min-h-screen bg-[#0f172a] text-slate-100 flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-[#1e293b] border border-slate-700 rounded-2xl p-8 shadow-2xl">
            <div className="text-3xl mb-3">⚠️</div>
            <h1 className="text-xl font-bold text-white mb-2">
              Terjadi Gangguan Sistem
            </h1>
            <p className="text-sm text-slate-300 leading-relaxed mb-6 break-words">
              {friendlyMsg}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold transition-colors cursor-pointer"
            >
              Muat Ulang Halaman
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
