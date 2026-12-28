import { useEffect, useState } from 'react';
import { useApi, useAuth } from '@/lib/auth';
import { useToast } from '@/ui/Feedback';

interface Operator {
  id: number;
  name: string;
  username: string | null;
  role: string;
  has_pin: boolean;
}

const ROLE_LABEL: Record<string, string> = {
  admin: 'Admin',
  manager: 'Encargado',
  cashier: 'Cajero',
  waiter: 'Mozo',
  kitchen: 'Cocina',
};

function PinKeypad({
  pin,
  onChange,
  disabled,
}: {
  pin: string;
  onChange: (next: string) => void;
  disabled?: boolean;
}) {
  const digits = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '⌫'];

  return (
    <div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'center',
          gap: 12,
          marginBottom: 14,
        }}
      >
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            style={{
              width: 44,
              height: 48,
              borderRadius: 10,
              border: `2px solid ${pin.length > i ? 'var(--ocre)' : 'var(--line)'}`,
              background: 'var(--surface-2)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 24,
              fontWeight: 800,
              color: 'var(--ocre)',
            }}
          >
            {pin.length > i ? '•' : ''}
          </div>
        ))}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
        {digits.map((d) => (
          <button
            key={d}
            type="button"
            className="t-btn"
            disabled={disabled}
            style={{
              minHeight: 48,
              fontSize: 20,
              fontWeight: 700,
              background: 'var(--surface-2)',
              border: '1px solid var(--line)',
              color: 'var(--text)',
            }}
            onClick={() => {
              if (d === 'C') onChange('');
              else if (d === '⌫') onChange(pin.slice(0, -1));
              else if (pin.length < 4) onChange(pin + d);
            }}
          >
            {d}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Modal de cambio rápido de operador por PIN de 4 dígitos (y configuración del propio PIN). */
export function PinSwitcherModal({ onClose }: { onClose: () => void }) {
  const api = useApi();
  const { user, switchOperatorSession } = useAuth();
  const { notify } = useToast();

  const [mode, setMode] = useState<'switch' | 'setup'>('switch');
  const [operators, setOperators] = useState<Operator[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedOp, setSelectedOp] = useState<Operator | null>(null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void api.auth
      .operators()
      .then((res) => {
        if (!active) return;
        setOperators(res.operators ?? []);
        const firstWithPin = (res.operators ?? []).find((o) => o.has_pin && o.id !== user?.id);
        setSelectedOp(firstWithPin ?? null);
      })
      .catch(() => {
        if (active) setError('No se pudo cargar la lista de operadores.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api, user?.id]);

  async function submitSwitch(code: string) {
    if (!selectedOp || code.length !== 4) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.auth.pinLogin(selectedOp.id, code);
      await switchOperatorSession(res.token, res.user);
      notify(`Operador activo: ${res.user.name}`, 'success');
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'PIN incorrecto');
      setPin('');
    } finally {
      setBusy(false);
    }
  }

  async function submitSetupPin() {
    if (pin.length !== 4) return;
    setBusy(true);
    setError(null);
    try {
      await api.auth.setPin(pin);
      notify('✓ Tu PIN de 4 dígitos quedó configurado.', 'success');
      setPin('');
      setMode('switch');
      const res = await api.auth.operators();
      setOperators(res.operators ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar el PIN');
    } finally {
      setBusy(false);
    }
  }

  // Auto-enviar al completar los 4 dígitos en modo cambio rápido
  useEffect(() => {
    if (mode === 'switch' && selectedOp && pin.length === 4 && !busy) {
      void submitSwitch(pin);
    }
  }, [pin, mode, selectedOp]);

  return (
    <div className="overlay" style={{ zIndex: 90 }} onClick={() => !busy && onClose()}>
      <div className="sheet sheet--tall" onClick={(e) => e.stopPropagation()}>
        <h2 className="sheet__title">🔄 Cambio rápido de operador (PIN)</h2>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginBottom: 14 }}>
          <button
            type="button"
            className="t-btn"
            style={{
              minHeight: 36,
              fontSize: 12,
              fontWeight: 700,
              background: mode === 'switch' ? 'var(--ocre)' : 'var(--surface-2)',
              color: mode === 'switch' ? '#111' : 'var(--text)',
              border: '1px solid var(--line)',
            }}
            onClick={() => {
              setMode('switch');
              setPin('');
              setError(null);
            }}
          >
            👤 Cambiar operador
          </button>
          <button
            type="button"
            className="t-btn"
            style={{
              minHeight: 36,
              fontSize: 12,
              fontWeight: 700,
              background: mode === 'setup' ? 'var(--ocre)' : 'var(--surface-2)',
              color: mode === 'setup' ? '#111' : 'var(--text)',
              border: '1px solid var(--line)',
            }}
            onClick={() => {
              setMode('setup');
              setPin('');
              setError(null);
            }}
          >
            🔢 Configurar mi PIN
          </button>
        </div>

        {error && <p className="t-error">{error}</p>}

        {mode === 'switch' ? (
          loading ? (
            <p className="muted-text" style={{ textAlign: 'center', padding: 16 }}>
              Cargando operadores…
            </p>
          ) : (
            <>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
                {operators.map((op) => {
                  const active = selectedOp?.id === op.id;
                  const isCurrent = op.id === user?.id;
                  return (
                    <button
                      key={op.id}
                      type="button"
                      disabled={!op.has_pin || busy}
                      onClick={() => {
                        setSelectedOp(op);
                        setPin('');
                        setError(null);
                      }}
                      style={{
                        padding: '8px 12px',
                        borderRadius: 10,
                        border: active ? '2px solid var(--ocre)' : '1px solid var(--line)',
                        background: active ? 'rgba(253, 183, 64, 0.18)' : 'var(--surface-2)',
                        color: 'var(--text)',
                        opacity: op.has_pin ? 1 : 0.45,
                        cursor: op.has_pin ? 'pointer' : 'not-allowed',
                        fontSize: 13,
                        fontWeight: 700,
                      }}
                    >
                      {op.name}{' '}
                      <small style={{ color: 'var(--muted)', fontWeight: 500 }}>
                        ({ROLE_LABEL[op.role] ?? op.role}
                        {isCurrent ? ' · Actual' : ''}
                        {!op.has_pin ? ' · Sin PIN' : ''})
                      </small>
                    </button>
                  );
                })}
              </div>

              {selectedOp ? (
                <>
                  <p className="muted-text" style={{ textAlign: 'center', marginTop: 0 }}>
                    Ingresá el PIN de 4 dígitos de <strong>{selectedOp.name}</strong>:
                  </p>
                  <PinKeypad pin={pin} onChange={setPin} disabled={busy} />
                </>
              ) : (
                <p className="muted-text" style={{ textAlign: 'center', padding: 12 }}>
                  Ningún otro operador tiene PIN configurado todavía. Cada operador puede definir su PIN de 4 dígitos desde la pestaña «Configurar mi PIN».
                </p>
              )}
            </>
          )
        ) : (
          <>
            <p className="muted-text" style={{ textAlign: 'center', marginTop: 0 }}>
              Elegí un PIN de 4 dígitos para <strong>{user?.name}</strong>:
            </p>
            <PinKeypad pin={pin} onChange={setPin} disabled={busy} />
            <button
              type="button"
              className="t-btn t-btn--primary t-btn--block"
              style={{ marginTop: 12 }}
              disabled={busy || pin.length !== 4}
              onClick={() => void submitSetupPin()}
            >
              {busy ? 'Guardando…' : 'Guardar mi PIN'}
            </button>
          </>
        )}

        <button className="sheet__cancel" disabled={busy} onClick={onClose} style={{ marginTop: 10 }}>
          Cerrar
        </button>
      </div>
    </div>
  );
}

/** Modal de autorización puntual por PIN de supervisor (admin / manager). */
export function SupervisorPinModal({
  reason,
  onAuthorized,
  onCancel,
}: {
  reason: string;
  onAuthorized: (supervisorName: string) => void;
  onCancel: () => void;
}) {
  const api = useApi();
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (pin.length !== 4 || busy) return;
    setBusy(true);
    setError(null);
    void api.auth
      .verifySupervisorPin(pin)
      .then((res) => {
        onAuthorized(res.supervisor.name);
      })
      .catch((e) => {
        setError(e instanceof Error ? e.message : 'PIN de supervisor inválido');
        setPin('');
      })
      .finally(() => setBusy(false));
  }, [pin, busy, api, onAuthorized]);

  return (
    <div className="overlay" style={{ zIndex: 95 }} onClick={() => !busy && onCancel()}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <h2 className="sheet__title">🔐 Autorización de Encargado</h2>
        <p className="muted-text" style={{ textAlign: 'center', marginTop: 0 }}>
          {reason}
        </p>
        {error && <p className="t-error">{error}</p>}
        <PinKeypad pin={pin} onChange={setPin} disabled={busy} />
        <button className="sheet__cancel" disabled={busy} onClick={onCancel} style={{ marginTop: 10 }}>
          Cancelar
        </button>
      </div>
    </div>
  );
}
