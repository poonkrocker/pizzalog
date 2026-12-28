import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatARS } from '@pizzalog/shared';
import { useCashMovement, useCloseCashSession, useCurrentCashSession, useOpenCashSession } from './hooks';
import { useAuth } from '@/lib/auth';
import { useBusiness } from '@/lib/business';
import { formatTimeAR } from '@/lib/datetime';
import { canAccessCash } from '@/lib/permissions';
import { ConfirmModal, useToast } from '@/ui/Feedback';
import { cashCloseTicket } from '@/print/tickets';
import { getPrinterSettings, isNative, openCashDrawer, tryPrint } from '@/print/printer';
import { useOpenSessions } from '@/modules/salon/hooks';
import { useSync } from '@/offline/sync';
import { ShiftSalesModal } from './ShiftSalesModal';

const ARS_DENOMS = [20000, 10000, 2000, 1000, 500, 200, 100] as const;

export function CashPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { businessName } = useBusiness();
  const { notify } = useToast();
  const { data: session, isLoading, error: queryError } = useCurrentCashSession();
  const openSessionsQuery = useOpenSessions();
  const { pendingCount, failedCount } = useSync();
  const openCash = useOpenCashSession();
  const addMovement = useCashMovement();
  const closeCash = useCloseCashSession();

  const openTablesCount = (openSessionsQuery.data ?? []).length;
  const unsyncedCount = pendingCount + failedCount;

  // Estados de apertura
  const [openingAmount, setOpeningAmount] = useState<number>(0);
  const [openNote, setOpenNote] = useState<string>('');
  const [openError, setOpenError] = useState<string | null>(null);

  // Estados de modales
  const [movementOpen, setMovementOpen] = useState(false);
  const [movType, setMovType] = useState<'in' | 'out'>('out');
  const [movAmount, setMovAmount] = useState<string>('');
  const [movReason, setMovReason] = useState<string>('');
  const [movError, setMovError] = useState<string | null>(null);

  const [closeOpen, setCloseOpen] = useState(false);
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);
  const [closingAmount, setClosingAmount] = useState<string>('');
  const [closeNote, setCloseNote] = useState<string>('');
  const [closeError, setCloseError] = useState<string | null>(null);
  const [blindClose, setBlindClose] = useState<boolean>(user?.role === 'cashier');
  const [showBillCounter, setShowBillCounter] = useState<boolean>(false);
  const [billCounts, setBillCounts] = useState<Record<number, number>>({});
  const [lastClosePrint, setLastClosePrint] = useState<string | null>(null);
  const [printMsg, setPrintMsg] = useState<string | null>(null);
  const [shiftSalesOpen, setShiftSalesOpen] = useState(false);

  const isOpen = Boolean(session && session.status === 'open');

  const expectedAmount = useMemo(() => {
    if (!session) return 0;
    return session.expected_amount ?? session.opening_amount ?? 0;
  }, [session]);

  const methodTotals = useMemo(() => {
    const map: Record<string, number> = {};
    if (!session?.sales_by_method) return map;
    if (Array.isArray(session.sales_by_method)) {
      for (const m of session.sales_by_method) {
        map[m.payment_method] = (map[m.payment_method] ?? 0) + Number(m.total);
      }
    } else {
      Object.assign(map, session.sales_by_method);
    }
    return map;
  }, [session?.sales_by_method]);

  const countedAmount = parseFloat(closingAmount) || 0;
  const difference = closingAmount.trim() === '' ? 0 : countedAmount - expectedAmount;

  if (!canAccessCash(user?.role)) {
    return (
      <div className="boot">
        <p>Tu rol no tiene acceso al control de caja.</p>
        <button className="t-btn t-btn--primary" onClick={() => navigate('/')}>
          Volver al inicio
        </button>
      </div>
    );
  }

  async function handleOpen() {
    setOpenError(null);
    try {
      await openCash.mutateAsync({ openingAmount: Math.max(0, openingAmount), note: openNote.trim() || undefined });
      setOpenNote('');
      notify('Turno de caja abierto.', 'success');
    } catch (err) {
      setOpenError(err instanceof Error ? err.message : 'No se pudo abrir la caja');
    }
  }

  async function handleMovement() {
    setMovError(null);
    const amt = parseFloat(movAmount);
    if (!amt || amt <= 0) {
      setMovError('Ingresá un monto válido mayor a 0');
      return;
    }
    try {
      await addMovement.mutateAsync({ type: movType, amount: amt, reason: movReason.trim() || undefined });
      setMovementOpen(false);
      setMovAmount('');
      setMovReason('');
      notify('Movimiento registrado.', 'success');
    } catch (err) {
      setMovError(err instanceof Error ? err.message : 'No se pudo registrar el movimiento');
    }
  }

  function requestCloseConfirm() {
    setCloseError(null);
    const amt = parseFloat(closingAmount);
    if (isNaN(amt) || amt < 0) {
      setCloseError('Ingresá el monto contado en el cajón');
      return;
    }
    setConfirmCloseOpen(true);
  }

  async function executeClose() {
    setCloseError(null);
    const amt = parseFloat(closingAmount);
    if (isNaN(amt) || amt < 0) {
      setCloseError('Ingresá el monto contado en el cajón');
      setConfirmCloseOpen(false);
      return;
    }
    try {
      const res = await closeCash.mutateAsync({ closingAmount: amt, note: closeNote.trim() || undefined });
      const closedSession = res?.session ?? {
        ...session,
        closing_amount: amt,
        expected_amount: expectedAmount,
        difference: difference,
        status: 'closed',
        closed_at: new Date().toISOString(),
      };

      try {
        const settings = await getPrinterSettings();
        const payload = cashCloseTicket({
          businessName,
          session: closedSession,
          width: settings.width,
        });
        setLastClosePrint(payload);
        setPrintMsg(null);
        if (isNative()) {
          void tryPrint(payload).then((err) => {
            if (err) setPrintMsg(err);
          });
        }
      } catch (printErr) {
        console.error('Error al generar ticket de cierre:', printErr);
      }

      setConfirmCloseOpen(false);
      setCloseOpen(false);
      setClosingAmount('');
      setCloseNote('');
      notify('Turno cerrado correctamente.', 'success');
    } catch (err) {
      setConfirmCloseOpen(false);
      setCloseError(err instanceof Error ? err.message : 'No se pudo cerrar la caja');
    }
  }

  if (isLoading) return <div className="boot">Cargando estado de caja…</div>;

  return (
    <div className="cash-module" style={{ padding: '16px', maxWidth: '640px', margin: '0 auto' }}>
      {/* Encabezado */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' }}>
        <button
          className="back-btn"
          onClick={() => navigate('/')}
          style={{ background: 'none', border: 'none', color: 'var(--ocre)', fontSize: '18px', cursor: 'pointer', padding: 0 }}
        >
          ‹ Inicio
        </button>
        <span
          style={{
            padding: '4px 10px',
            borderRadius: '12px',
            fontSize: '13px',
            fontWeight: 700,
            background: isOpen ? 'rgba(108, 192, 112, 0.2)' : 'rgba(168, 159, 149, 0.2)',
            color: isOpen ? 'var(--success)' : 'var(--muted)',
          }}
        >
          {isOpen ? `🟢 Turno Abierto #${session?.id}` : '⚪ Caja Cerrada'}
        </span>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', marginBottom: '16px', flexWrap: 'wrap' }}>
        <h1 className="page-title" style={{ fontSize: '24px', margin: 0, color: 'var(--text)' }}>
          Control de Turno & Caja
        </h1>
        <button
          type="button"
          className="t-btn"
          style={{
            minHeight: '36px',
            padding: '6px 12px',
            fontSize: '13px',
            fontWeight: 700,
            background: 'var(--surface-2)',
            border: '1px solid var(--line)',
            color: 'var(--text)',
          }}
          onClick={() => setShiftSalesOpen(true)}
        >
          🧾 Ventas del turno
        </button>
      </div>

      {lastClosePrint && (
        <div
          style={{
            margin: '0 0 16px',
            padding: '12px 16px',
            background: 'var(--surface-2)',
            border: '1px solid var(--line)',
            borderRadius: 'var(--r)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '10px',
          }}
        >
          <div>
            <strong style={{ display: 'block', fontSize: '14px', color: 'var(--cream)' }}>
              Turno cerrado correctamente
            </strong>
            <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
              Informe de caja térmico listo
            </span>
          </div>
          <button
            type="button"
            className="t-btn"
            style={{ fontSize: '13px', minHeight: '38px', padding: '0 14px', background: 'var(--ocre)', color: 'var(--charcoal)' }}
            onClick={async () => {
              const err = await tryPrint(lastClosePrint);
              if (err) setPrintMsg(err);
              else notify('Informe enviado a la impresora.', 'success');
            }}
          >
            🖨️ Re-imprimir Informe
          </button>
        </div>
      )}

      {printMsg && (
        <div style={{ background: '#3b2220', border: '1px solid #732a24', color: '#f0a59b', padding: '10px 14px', borderRadius: '10px', marginBottom: '16px', fontSize: '14px' }}>
          Impresora: {printMsg}
        </div>
      )}

      {queryError && (
        <div style={{ background: '#3b2220', border: '1px solid #732a24', color: '#f0a59b', padding: '12px', borderRadius: '10px', marginBottom: '16px' }}>
          {(queryError as Error).message}
        </div>
      )}

      {/* CASO 1: NO HAY CAJA ABIERTA -> FORMULARIO DE APERTURA */}
      {!isOpen && (
        <div
          style={{
            background: 'var(--surface)',
            border: '1px solid var(--line)',
            borderRadius: '16px',
            padding: '20px',
          }}
        >
          <div style={{ textAlign: 'center', marginBottom: '20px' }}>
            <span style={{ fontSize: '42px', display: 'block', marginBottom: '8px' }}>💵</span>
            <h2 style={{ margin: 0, fontSize: '20px', color: 'var(--text)' }}>Apertura de Turno</h2>
            <p style={{ margin: '6px 0 0 0', color: 'var(--muted)', fontSize: '14px' }}>
              Ingresá el efectivo inicial que hay en el cajón de cambio para comenzar a operar.
            </p>
          </div>

          <label className="t-field">
            <span>Monto Inicial en Efectivo ($):</span>
            <input
              type="number"
              min="0"
              step="100"
              value={openingAmount || ''}
              placeholder="0"
              onChange={(e) => setOpeningAmount(parseFloat(e.target.value) || 0)}
              style={{ fontSize: '22px', fontWeight: 700, textAlign: 'center' }}
            />
          </label>

          <div style={{ display: 'flex', gap: '8px', marginBottom: '16px', flexWrap: 'wrap' }}>
            {[5000, 10000, 20000, 50000].map((val) => (
              <button
                key={val}
                type="button"
                onClick={() => setOpeningAmount((prev) => prev + val)}
                className="t-btn"
                style={{ flex: 1, minHeight: '38px', padding: '0 10px', fontSize: '13px', background: 'var(--surface-2)', color: 'var(--text)' }}
              >
                +{formatARS(val)}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setOpeningAmount(0)}
              className="t-btn"
              style={{ minHeight: '38px', padding: '0 12px', fontSize: '13px', background: 'var(--line)', color: 'var(--muted)' }}
            >
              $0
            </button>
          </div>

          <label className="t-field">
            <span>Observaciones / Turno (opcional):</span>
            <input
              type="text"
              placeholder="Ej: Turno Tarde / Juan"
              value={openNote}
              onChange={(e) => setOpenNote(e.target.value)}
            />
          </label>

          {openError && <p className="t-error">{openError}</p>}

          <button
            type="button"
            className="t-btn t-btn--primary t-btn--block"
            disabled={openCash.isPending}
            onClick={() => void handleOpen()}
            style={{ minHeight: '52px', fontSize: '18px', marginTop: '10px' }}
          >
            {openCash.isPending ? 'Abriendo turno…' : 'Abrir Turno de Caja'}
          </button>
        </div>
      )}

      {/* CASO 2: CAJA ABIERTA -> ESTADÍSTICAS Y ACCIONES */}
      {isOpen && session && (
        <div>
          {/* Card principal de Efectivo Esperado */}
          <div
            style={{
              background: 'linear-gradient(135deg, #2b221f 0%, #1c1918 100%)',
              border: '1px solid var(--ocre)',
              borderRadius: '16px',
              padding: '20px',
              marginBottom: '16px',
              textAlign: 'center',
            }}
          >
            <span style={{ fontSize: '13px', color: 'var(--ocre)', textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: 700 }}>
              Efectivo Esperado en Cajón
            </span>
            <div style={{ fontSize: '36px', fontWeight: 800, color: '#fff', margin: '6px 0' }}>
              {formatARS(expectedAmount)}
            </div>
            <div style={{ fontSize: '12px', color: 'var(--muted)' }}>
              Abierto por {session.opened_by_name ?? 'Cajero'} a las {formatTimeAR(session.opened_at)}
            </div>
          </div>

          {/* Grilla de totales en efectivo */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '16px' }}>
            <div style={{ background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: '12px', padding: '12px' }}>
              <div style={{ fontSize: '12px', color: 'var(--muted)' }}>Monto Inicial</div>
              <div style={{ fontSize: '18px', fontWeight: 700, color: 'var(--text)' }}>
                {formatARS(session.opening_amount)}
              </div>
            </div>

            <div style={{ background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: '12px', padding: '12px' }}>
              <div style={{ fontSize: '12px', color: 'var(--muted)' }}>Ventas Efectivo</div>
              <div style={{ fontSize: '18px', fontWeight: 700, color: 'var(--success)' }}>
                +{formatARS(session.cash_sales ?? 0)}
              </div>
            </div>

            <div style={{ background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: '12px', padding: '12px' }}>
              <div style={{ fontSize: '12px', color: 'var(--muted)' }}>Ingresos de Caja</div>
              <div style={{ fontSize: '18px', fontWeight: 700, color: 'var(--sky)' }}>
                +{formatARS(session.movements_in ?? 0)}
              </div>
            </div>

            <div style={{ background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: '12px', padding: '12px' }}>
              <div style={{ fontSize: '12px', color: 'var(--muted)' }}>Egresos / Retiros</div>
              <div style={{ fontSize: '18px', fontWeight: 700, color: '#f0a59b' }}>
                -{formatARS(session.movements_out ?? 0)}
              </div>
            </div>
          </div>

          {/* Ventas por otros medios de pago (no van al cajón físico) */}
          {session.sales_by_method && (
            <div style={{ background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: '12px', padding: '14px', marginBottom: '16px' }}>
              <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--muted)', marginBottom: '8px', textTransform: 'uppercase' }}>
                Ventas por Medios Digitales
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '8px' }}>
                <div style={{ fontSize: '13px' }}>
                  <span style={{ color: 'var(--muted)' }}>💳 Tarjeta: </span>
                  <strong>{formatARS(methodTotals['card'] ?? 0)}</strong>
                </div>
                <div style={{ fontSize: '13px' }}>
                  <span style={{ color: 'var(--muted)' }}>🏦 Transfer.: </span>
                  <strong>{formatARS(methodTotals['transfer'] ?? 0)}</strong>
                </div>
                <div style={{ fontSize: '13px' }}>
                  <span style={{ color: 'var(--muted)' }}>📱 MP / Otros: </span>
                  <strong>{formatARS((methodTotals['mp'] ?? 0) + (methodTotals['other'] ?? 0))}</strong>
                </div>
              </div>
            </div>
          )}

          {/* Botones de acción del turno */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '10px' }}>
            <button
              type="button"
              className="t-btn"
              onClick={() => {
                setMovError(null);
                setMovementOpen(true);
              }}
              style={{ background: 'var(--surface-2)', color: 'var(--text)', border: '1px solid var(--line)' }}
            >
              💸 Retiro / Ingreso
            </button>

            <button
              type="button"
              className="t-btn t-btn--primary"
              onClick={() => {
                setCloseError(null);
                setClosingAmount('');
                setBillCounts({});
                setBlindClose(user?.role === 'cashier');
                setCloseOpen(true);
              }}
            >
              🔒 Cerrar Turno
            </button>
          </div>

          <button
            type="button"
            className="t-btn t-btn--block"
            style={{
              marginBottom: '20px',
              minHeight: '38px',
              fontSize: '13px',
              background: 'var(--surface-2)',
              border: '1px solid var(--line)',
              color: 'var(--text)',
            }}
            onClick={async () => {
              const err = await openCashDrawer();
              if (err) notify(`Cajón: ${err}`, 'warning');
              else notify('🔓 Pulso de apertura enviado al cajón.', 'success');
            }}
          >
            🔓 Abrir cajón de dinero
          </button>

          {/* Movimientos de caja recientes */}
          <div style={{ background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: '14px', padding: '16px' }}>
            <h3 style={{ margin: '0 0 12px 0', fontSize: '15px', color: 'var(--text)' }}>
              Movimientos del Turno ({session.movements?.length ?? 0})
            </h3>
            {(!session.movements || session.movements.length === 0) ? (
              <p style={{ margin: 0, color: 'var(--muted)', fontSize: '13px', fontStyle: 'italic' }}>
                Sin retiros ni ingresos manuales en este turno.
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {session.movements.map((m) => (
                  <div
                    key={m.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '8px 12px',
                      background: 'var(--surface-2)',
                      borderRadius: '8px',
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 600, fontSize: '14px', color: m.type === 'in' ? 'var(--sky)' : '#f0a59b' }}>
                        {m.type === 'in' ? '▲ Ingreso' : '▼ Retiro'}: {formatARS(m.amount)}
                      </div>
                      <div style={{ fontSize: '12px', color: 'var(--muted)' }}>
                        {m.reason || 'Sin motivo'} · {formatTimeAR(m.created_at)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODAL REGISTRAR MOVIMIENTO (INGRESO / RETIRO) */}
      {movementOpen && (
        <div className="overlay" onClick={() => !addMovement.isPending && setMovementOpen(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <h2 className="sheet__title">Registrar Movimiento de Caja</h2>

            <div style={{ display: 'flex', gap: '8px', marginBottom: '16px' }}>
              <button
                type="button"
                className={`t-btn ${movType === 'out' ? 't-btn--primary' : ''}`}
                style={{ flex: 1, minHeight: '44px' }}
                onClick={() => setMovType('out')}
              >
                ▼ Egreso / Retiro
              </button>
              <button
                type="button"
                className={`t-btn ${movType === 'in' ? 't-btn--primary' : ''}`}
                style={{ flex: 1, minHeight: '44px' }}
                onClick={() => setMovType('in')}
              >
                ▲ Ingreso de Cambio
              </button>
            </div>

            <label className="t-field">
              <span>Monto ($):</span>
              <input
                type="number"
                min="1"
                step="50"
                placeholder="0"
                value={movAmount}
                onChange={(e) => setMovAmount(e.target.value)}
                style={{ fontSize: '20px', fontWeight: 700 }}
              />
            </label>

            <label className="t-field">
              <span>Motivo:</span>
              <input
                type="text"
                placeholder={movType === 'out' ? 'Ej: Pago a verdulería / Retiro caja chica' : 'Ej: Ingreso de cambio / Billetes chicos'}
                value={movReason}
                onChange={(e) => setMovReason(e.target.value)}
              />
            </label>

            {movError && <p className="t-error">{movError}</p>}

            <div style={{ display: 'flex', gap: '10px', marginTop: '16px' }}>
              <button
                type="button"
                className="t-btn"
                style={{ flex: 1 }}
                disabled={addMovement.isPending}
                onClick={() => setMovementOpen(false)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="t-btn t-btn--primary"
                style={{ flex: 1 }}
                disabled={addMovement.isPending}
                onClick={() => void handleMovement()}
              >
                {addMovement.isPending ? 'Guardando…' : 'Guardar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL CIERRE DE TURNO / ARQUEO */}
      {closeOpen && (
        <div className="overlay" onClick={() => !closeCash.isPending && setCloseOpen(false)}>
          <div className="sheet sheet--tall" onClick={(e) => e.stopPropagation()}>
            <h2 className="sheet__title">Cierre de Turno & Arqueo</h2>

            {/* Validaciones pre-cierre */}
            {openTablesCount > 0 && (
              <div
                style={{
                  background: 'rgba(253, 183, 64, 0.14)',
                  border: '1px solid var(--ocre)',
                  color: 'var(--ocre)',
                  padding: '8px 10px',
                  borderRadius: '8px',
                  fontSize: '12px',
                  fontWeight: 600,
                  marginBottom: '10px',
                }}
              >
                ⚠️ Hay <strong>{openTablesCount}</strong> {openTablesCount === 1 ? 'cuenta abierta' : 'cuentas abiertas'} en Salón sin cobrar.
              </div>
            )}
            {unsyncedCount > 0 && (
              <div
                style={{
                  background: 'rgba(215, 56, 40, 0.16)',
                  border: '1px solid var(--red)',
                  color: '#f0a59b',
                  padding: '8px 10px',
                  borderRadius: '8px',
                  fontSize: '12px',
                  fontWeight: 600,
                  marginBottom: '10px',
                }}
              >
                ⚠️ Hay <strong>{unsyncedCount}</strong> ventas offline pendientes/con error de sincronización. Sincronizalas antes de cerrar para que entren en este arqueo.
              </div>
            )}

            {/* Toggle Arqueo Ciego (admin/manager puede alternar; cajero arranca en ciego) */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', gap: '8px' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: 'var(--muted)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={blindClose}
                  onChange={(e) => setBlindClose(e.target.checked)}
                />
                <span>🙈 Arqueo ciego (ocultar esperado al contar)</span>
              </label>
              <button
                type="button"
                className="t-btn"
                style={{ minHeight: '30px', padding: '3px 8px', fontSize: '12px' }}
                onClick={() => setShowBillCounter((v) => !v)}
              >
                {showBillCounter ? 'Ocultar billetes' : '🧮 Contar billetes'}
              </button>
            </div>

            {!blindClose && (
              <div style={{ background: 'var(--surface-2)', padding: '10px', borderRadius: '10px', marginBottom: '12px', textAlign: 'center' }}>
                <div style={{ fontSize: '12px', color: 'var(--muted)' }}>Efectivo calculado por sistema:</div>
                <div style={{ fontSize: '20px', fontWeight: 800, color: 'var(--text)' }}>
                  {formatARS(expectedAmount)}
                </div>
              </div>
            )}

            {/* Contador de billetes ARS */}
            {showBillCounter && (
              <div
                style={{
                  background: 'var(--surface-2)',
                  border: '1px solid var(--line)',
                  borderRadius: '10px',
                  padding: '10px',
                  marginBottom: '12px',
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))',
                  gap: '6px',
                }}
              >
                {ARS_DENOMS.map((denom) => {
                  const qty = billCounts[denom] ?? 0;
                  const updateQty = (nextQty: number) => {
                    const safe = Math.max(0, nextQty);
                    const nextMap = { ...billCounts, [denom]: safe };
                    setBillCounts(nextMap);
                    const totalBills = ARS_DENOMS.reduce(
                      (acc, d) => acc + d * (nextMap[d] ?? 0),
                      0,
                    );
                    setClosingAmount(String(totalBills));
                  };
                  return (
                    <div
                      key={denom}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '4px',
                        padding: '6px',
                        borderRadius: '8px',
                        background: 'var(--surface)',
                        border: '1px solid var(--line)',
                      }}
                    >
                      <span style={{ fontSize: '12px', fontWeight: 700, color: 'var(--ocre)' }}>
                        {formatARS(denom)}
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                        <button
                          type="button"
                          className="qty__btn"
                          style={{ width: 26, height: 26, fontSize: 14 }}
                          onClick={() => updateQty(qty - 1)}
                        >
                          −
                        </button>
                        <input
                          type="number"
                          min="0"
                          value={qty || ''}
                          placeholder="0"
                          onChange={(e) => updateQty(parseInt(e.target.value, 10) || 0)}
                          style={{
                            width: '100%',
                            textAlign: 'center',
                            background: 'var(--surface-2)',
                            border: '1px solid var(--line)',
                            borderRadius: '6px',
                            color: 'var(--text)',
                            fontSize: '13px',
                            fontWeight: 700,
                            padding: '2px',
                          }}
                        />
                        <button
                          type="button"
                          className="qty__btn"
                          style={{ width: 26, height: 26, fontSize: 14 }}
                          onClick={() => updateQty(qty + 1)}
                        >
                          +
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <label className="t-field">
              <span>Efectivo Contado en el Cajón ($):</span>
              <input
                type="number"
                min="0"
                step="100"
                placeholder="Ingresá el efectivo contado"
                value={closingAmount}
                onChange={(e) => setClosingAmount(e.target.value)}
                style={{ fontSize: '24px', fontWeight: 800, textAlign: 'center' }}
              />
            </label>

            {/* Indicador de Diferencia en tiempo real (oculto en modo arqueo ciego) */}
            {!blindClose && closingAmount.trim() !== '' && (
              <div
                style={{
                  padding: '10px',
                  borderRadius: '10px',
                  marginBottom: '12px',
                  textAlign: 'center',
                  background: difference === 0 ? 'rgba(108, 192, 112, 0.15)' : difference < 0 ? 'rgba(215, 56, 40, 0.15)' : 'rgba(88, 166, 207, 0.15)',
                  border: `1px solid ${difference === 0 ? 'var(--success)' : difference < 0 ? 'var(--red)' : 'var(--sky)'}`,
                }}
              >
                <div style={{ fontSize: '12px', textTransform: 'uppercase', fontWeight: 700 }}>
                  {difference === 0 ? '✅ Caja Exacta' : difference < 0 ? '⚠️ Faltante de Caja' : 'ℹ️ Sobrante de Caja'}
                </div>
                <div style={{ fontSize: '18px', fontWeight: 800, color: difference === 0 ? 'var(--success)' : difference < 0 ? 'var(--red)' : 'var(--sky)' }}>
                  {difference === 0 ? 'Sin diferencias ($0)' : formatARS(difference)}
                </div>
              </div>
            )}

            <label className="t-field">
              <span>Observaciones de Cierre (opcional):</span>
              <input
                type="text"
                placeholder="Ej: Dejo $10.000 de cambio para el turno mañana"
                value={closeNote}
                onChange={(e) => setCloseNote(e.target.value)}
              />
            </label>

            {closeError && <p className="t-error">{closeError}</p>}

            <div style={{ display: 'flex', gap: '10px', marginTop: '16px' }}>
              <button
                type="button"
                className="t-btn"
                style={{ flex: 1 }}
                disabled={closeCash.isPending}
                onClick={() => setCloseOpen(false)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="t-btn t-btn--primary"
                style={{ flex: 1 }}
                disabled={closeCash.isPending}
                onClick={requestCloseConfirm}
              >
                {closeCash.isPending ? 'Cerrando…' : 'Cerrar Turno'}
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmCloseOpen && (
        <ConfirmModal
          title="Confirmar cierre de turno"
          message={
            blindClose
              ? `Efectivo declarado: ${formatARS(countedAmount)}\nEl sistema calculará la diferencia automáticamente al cerrar.${openTablesCount > 0 ? `\n⚠️ Mesas abiertas: ${openTablesCount}` : ''}`
              : `Efectivo contado: ${formatARS(countedAmount)}\nEsperado en sistema: ${formatARS(expectedAmount)}\nDiferencia: ${formatARS(difference)}`
          }
          confirmLabel="Sí, cerrar turno"
          busy={closeCash.isPending}
          onConfirm={() => void executeClose()}
          onCancel={() => setConfirmCloseOpen(false)}
        />
      )}

      {shiftSalesOpen && (
        <ShiftSalesModal
          cashSessionId={isOpen ? session?.id ?? null : null}
          onClose={() => setShiftSalesOpen(false)}
        />
      )}
    </div>
  );
}
