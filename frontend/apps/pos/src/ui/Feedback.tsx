import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';

export type ToastTone = 'info' | 'success' | 'warning' | 'error';

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

interface ToastContextValue {
  notify: (message: string, tone?: ToastTone) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

let nextId = 1;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const notify = useCallback((message: string, tone: ToastTone = 'info') => {
    const id = nextId++;
    setToasts((prev) => [...prev.slice(-2), { id, message, tone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3400);
  }, []);

  return (
    <ToastContext.Provider value={{ notify }}>
      {children}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          style={{
            position: 'fixed',
            top: '64px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 200,
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            width: 'min(92vw, 420px)',
            pointerEvents: 'none',
          }}
        >
          {toasts.map((t) => {
            const bg =
              t.tone === 'success'
                ? '#1f3a24'
                : t.tone === 'error'
                  ? '#451e1c'
                  : t.tone === 'warning'
                    ? '#3d3017'
                    : 'var(--surface)';
            const border =
              t.tone === 'success'
                ? 'var(--success)'
                : t.tone === 'error'
                  ? 'var(--red)'
                  : t.tone === 'warning'
                    ? 'var(--ocre)'
                    : 'var(--line)';
            const color =
              t.tone === 'error'
                ? '#f7b8b0'
                : t.tone === 'success'
                  ? '#b8efc0'
                  : t.tone === 'warning'
                    ? '#f9d98b'
                    : 'var(--text)';
            return (
              <div
                key={t.id}
                style={{
                  background: bg,
                  border: `1px solid ${border}`,
                  color,
                  borderRadius: '12px',
                  padding: '10px 14px',
                  fontSize: '14px',
                  fontWeight: 600,
                  boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
                  pointerEvents: 'auto',
                }}
                onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
              >
                {t.message}
              </div>
            );
          })}
        </div>
      )}
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast debe usarse dentro de ToastProvider');
  }
  return ctx;
}

export function ConfirmModal({
  title,
  message,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="overlay overlay--center" style={{ zIndex: 120 }} onClick={() => !busy && onCancel()}>
      <div className="sheet" style={{ maxWidth: '420px' }} onClick={(e) => e.stopPropagation()}>
        <h2 className="sheet__title" style={{ marginTop: 0 }}>
          {title}
        </h2>
        <p style={{ margin: '0 0 16px 0', fontSize: '14px', color: 'var(--text)', whiteSpace: 'pre-line' }}>
          {message}
        </p>
        <div style={{ display: 'flex', gap: '10px' }}>
          <button
            type="button"
            className="t-btn"
            style={{ flex: 1 }}
            disabled={busy}
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`t-btn ${danger ? 'method-btn--danger' : 't-btn--primary'}`}
            style={{ flex: 1 }}
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? 'Procesando…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
