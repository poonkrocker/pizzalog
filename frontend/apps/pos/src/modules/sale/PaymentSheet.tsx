import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { formatARS, type CloseSplit, type PaymentSlice, type RoundItem } from '@pizzalog/shared';
import { useBusiness } from '@/lib/business';
import { usePosConfig } from '@/lib/posConfig';
import {
  QUICK_ARS_BILLS,
  buildEqualSplitRows,
  calculateCardSurcharge,
  calculateCashChange,
  type SplitPaymentRow,
} from './paymentMath';

export interface PaymentConfirmPayload {
  payment_method: string;
  payments?: PaymentSlice[];
  splits?: CloseSplit[];
  cashReceived?: number;
  changeAmount?: number;
  surchargeAmount?: number;
  finalTotal: number;
}

const METHODS: Array<{ value: string; label: string; icon: string }> = [
  { value: 'cash', label: 'Efectivo', icon: '💵' },
  { value: 'transfer', label: 'Transferencia', icon: '🏦' },
  { value: 'mp', label: 'Mercado Pago', icon: '📱' },
  { value: 'card', label: 'Tarjeta', icon: '💳' },
  { value: 'other', label: 'Otro', icon: '🧾' },
];

function normalizeInitialMethod(raw?: string | null): string {
  if (!raw) return 'cash';
  const k = raw
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (k === 'cash' || k.includes('efectivo')) return 'cash';
  if (k === 'transfer' || k.includes('transfer') || k.includes('cbu') || k.includes('alias')) return 'transfer';
  if (k === 'mp' || k.includes('mercado') || k.includes('qr')) return 'mp';
  if (k === 'card' || k.includes('tarjeta') || k.includes('debito') || k.includes('credito')) return 'card';
  if (k === 'other' || k === 'otro') return 'other';
  return 'cash';
}

interface Props {
  title?: string;
  baseTotal: number;
  subtotal?: number;
  discount?: number;
  defaultPaymentMethod?: string | null;
  isCashOpen?: boolean;
  online?: boolean;
  saving?: boolean;
  error?: string | null;
  /** Si se pasa, habilita la pestaña "Por productos" (Salón). */
  items?: RoundItem[];
  /** Bloque opcional arriba de las pestañas de pago (ej. descuentos de SessionPage). */
  headerSlot?: ReactNode;
  onConfirm: (payload: PaymentConfirmPayload) => Promise<void> | void;
  onClose: () => void;
}

export function PaymentSheet({
  title = '¿Cómo paga?',
  baseTotal,
  subtotal,
  discount = 0,
  defaultPaymentMethod,
  isCashOpen = true,
  online = true,
  saving = false,
  error: externalError = null,
  items,
  headerSlot,
  onConfirm,
  onClose,
}: Props) {
  const { business } = useBusiness();
  const { config: posConfig } = usePosConfig();

  const canSplitByItems = Boolean(items && items.length > 0);
  const [payMode, setPayMode] = useState<'single' | 'split_amount' | 'split_items'>('single');
  const [selectedMethod, setSelectedMethod] = useState<string>(() =>
    normalizeInitialMethod(defaultPaymentMethod),
  );
  const [cashInput, setCashInput] = useState<string>('');
  const [applySurcharge, setApplySurcharge] = useState<boolean>(posConfig.apply_card_surcharge);
  const [paymentRows, setPaymentRows] = useState<SplitPaymentRow[]>([]);
  const [itemPeopleCount, setItemPeopleCount] = useState<number>(2);
  const [itemAssignments, setItemAssignments] = useState<Record<number, number>>({});
  const [personMethods, setPersonMethods] = useState<Record<number, string>>({
    0: 'cash',
    1: 'transfer',
  });
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setApplySurcharge(posConfig.apply_card_surcharge);
  }, [posConfig.apply_card_surcharge]);

  useEffect(() => {
    if (defaultPaymentMethod) {
      setSelectedMethod(normalizeInitialMethod(defaultPaymentMethod));
    }
  }, [defaultPaymentMethod]);

  const cardSurchargePct = Number(business?.card_surcharge_pct ?? 0);
  const surchargeInfo = useMemo(() => {
    if (payMode === 'single' && selectedMethod === 'card' && applySurcharge && cardSurchargePct > 0) {
      return calculateCardSurcharge(baseTotal, cardSurchargePct);
    }
    return { surchargeAmount: 0, finalTotal: Math.max(0, Math.round(baseTotal)) };
  }, [payMode, selectedMethod, applySurcharge, cardSurchargePct, baseTotal]);

  const effectiveTotal = surchargeInfo.finalTotal;

  const parsedCash = cashInput.trim() === '' ? null : parseFloat(cashInput);
  const cashCalc = useMemo(() => {
    if (parsedCash === null || isNaN(parsedCash)) return null;
    return calculateCashChange(effectiveTotal, parsedCash);
  }, [parsedCash, effectiveTotal]);

  const displayError = localError || externalError;

  function handleSelectMethod(method: string) {
    setLocalError(null);
    setSelectedMethod(method);
    if (method !== 'cash') {
      setCashInput('');
    }
  }

  async function submitSingle() {
    setLocalError(null);
    if (selectedMethod === 'cash' && cashCalc && !cashCalc.isEnough) {
      setLocalError(`El monto recibido es menor al total (faltan ${formatARS(cashCalc.missing)}).`);
      return;
    }

    await onConfirm({
      payment_method: selectedMethod,
      cashReceived: selectedMethod === 'cash' && cashCalc ? cashCalc.received : undefined,
      changeAmount: selectedMethod === 'cash' && cashCalc ? cashCalc.change : undefined,
      surchargeAmount: surchargeInfo.surchargeAmount > 0 ? surchargeInfo.surchargeAmount : undefined,
      finalTotal: effectiveTotal,
    });
  }

  async function submitSplitAmount() {
    setLocalError(null);
    const slices: PaymentSlice[] = paymentRows
      .map((r) => ({
        amount: parseFloat(r.amount) || 0,
        payment_method: r.payment_method,
        label: r.label,
      }))
      .filter((r) => r.amount > 0);

    if (slices.length === 0) {
      setLocalError('Ingresá al menos un monto mayor a 0.');
      return;
    }
    const sumSlices = Math.round(slices.reduce((acc, s) => acc + s.amount, 0));
    const target = Math.round(baseTotal);
    if (Math.abs(sumSlices - target) > 5) {
      setLocalError(
        `La suma de los pagos (${formatARS(sumSlices)}) debe coincidir con el total (${formatARS(target)}).`,
      );
      return;
    }

    await onConfirm({
      payment_method: slices[0]!.payment_method,
      payments: slices,
      finalTotal: target,
    });
  }

  async function submitSplitItems() {
    if (!items || items.length === 0) return;
    setLocalError(null);
    const groups: Record<number, number[]> = {};
    for (const it of items) {
      const pIdx = itemAssignments[it.id] ?? 0;
      if (!groups[pIdx]) groups[pIdx] = [];
      groups[pIdx]!.push(it.id);
    }
    const splits: CloseSplit[] = Object.entries(groups)
      .filter(([, ids]) => ids.length > 0)
      .map(([pIdxStr, item_ids]) => ({
        item_ids,
        payment_method: personMethods[Number(pIdxStr)] ?? 'cash',
      }));

    if (splits.length === 0) {
      setLocalError('Asigná los productos a cobrar.');
      return;
    }

    await onConfirm({
      payment_method: splits[0]!.payment_method,
      splits,
      finalTotal: Math.round(baseTotal),
    });
  }

  const splitSum = useMemo(
    () => Math.round(paymentRows.reduce((acc, r) => acc + (parseFloat(r.amount) || 0), 0)),
    [paymentRows],
  );
  const splitDiff = Math.round(baseTotal) - splitSum;

  const transferAlias = business?.transfer_alias?.trim() || null;

  return (
    <div className="overlay" style={{ zIndex: 75 }} onClick={() => !saving && onClose()}>
      <div className="sheet sheet--tall" onClick={(e) => e.stopPropagation()}>
        <h2 className="sheet__title">{title}</h2>

        {!isCashOpen && (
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
            ⚠️ Atención: La caja está cerrada. Este cobro se registrará bajo «Ventas sin caja abierta».
          </div>
        )}

        {!online && (
          <p className="sheet__offline" style={{ marginBottom: 10 }}>
            Sin conexión: la venta se guardará en cola y se enviará al volver.
          </p>
        )}

        {headerSlot ? (
          headerSlot
        ) : (
          <div
            style={{
              marginBottom: '12px',
              background: 'var(--surface-2)',
              border: '1px solid var(--line)',
              padding: '12px',
              borderRadius: '10px',
            }}
          >
            {subtotal !== undefined && (discount > 0 || surchargeInfo.surchargeAmount > 0) && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--muted)', marginBottom: 4 }}>
                <span>Subtotal:</span>
                <span>{formatARS(subtotal)}</span>
              </div>
            )}
            {discount > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--ocre)', marginBottom: 4 }}>
                <span>Descuento:</span>
                <span>−{formatARS(discount)}</span>
              </div>
            )}
            {surchargeInfo.surchargeAmount > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--ocre)', marginBottom: 4 }}>
                <span>Recargo tarjeta (+{cardSurchargePct}%):</span>
                <span>+{formatARS(surchargeInfo.surchargeAmount)}</span>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 20, fontWeight: 800 }}>
              <span>Total a cobrar</span>
              <strong style={{ color: 'var(--ocre)' }}>{formatARS(effectiveTotal)}</strong>
            </div>
          </div>
        )}

        {displayError && <p className="t-error">{displayError}</p>}

        {/* Selector de modalidad */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: canSplitByItems ? 'repeat(3, 1fr)' : '1fr 1fr',
            gap: '6px',
            marginBottom: '12px',
          }}
        >
          <button
            type="button"
            className="t-btn"
            style={{
              minHeight: '36px',
              fontSize: '12px',
              fontWeight: 700,
              background: payMode === 'single' ? 'var(--ocre)' : 'var(--surface-2)',
              color: payMode === 'single' ? '#111' : 'var(--cream)',
              border: '1px solid var(--line)',
            }}
            onClick={() => {
              setLocalError(null);
              setPayMode('single');
            }}
          >
            💳 Pago único
          </button>
          <button
            type="button"
            className="t-btn"
            style={{
              minHeight: '36px',
              fontSize: '12px',
              fontWeight: 700,
              background: payMode === 'split_amount' ? 'var(--ocre)' : 'var(--surface-2)',
              color: payMode === 'split_amount' ? '#111' : 'var(--cream)',
              border: '1px solid var(--line)',
            }}
            onClick={() => {
              setLocalError(null);
              setPayMode('split_amount');
              if (paymentRows.length === 0) {
                setPaymentRows(buildEqualSplitRows(2, baseTotal));
              }
            }}
          >
            👥 Dividir monto
          </button>
          {canSplitByItems && (
            <button
              type="button"
              className="t-btn"
              style={{
                minHeight: '36px',
                fontSize: '12px',
                fontWeight: 700,
                background: payMode === 'split_items' ? 'var(--ocre)' : 'var(--surface-2)',
                color: payMode === 'split_items' ? '#111' : 'var(--cream)',
                border: '1px solid var(--line)',
              }}
              onClick={() => {
                setLocalError(null);
                setPayMode('split_items');
              }}
            >
              🍕 Por productos
            </button>
          )}
        </div>

        {/* MODO 1: PAGO ÚNICO */}
        {payMode === 'single' && (
          <div>
            <div className="method-grid" style={{ marginBottom: 12 }}>
              {METHODS.map((m) => {
                const active = selectedMethod === m.value;
                return (
                  <button
                    key={m.value}
                    type="button"
                    className="t-btn method-btn"
                    disabled={saving}
                    onClick={() => handleSelectMethod(m.value)}
                    style={{
                      border: active ? '2px solid var(--ocre)' : undefined,
                      background: active ? 'rgba(253, 183, 64, 0.18)' : undefined,
                      color: active ? 'var(--ocre)' : undefined,
                      fontWeight: active ? 800 : 600,
                    }}
                  >
                    {m.icon} {m.label}
                  </button>
                );
              })}
            </div>

            {/* Calculadora de vuelto para Efectivo */}
            {selectedMethod === 'cash' && (
              <div
                style={{
                  background: 'var(--surface-2)',
                  border: '1px solid var(--line)',
                  borderRadius: 10,
                  padding: 12,
                  marginBottom: 12,
                }}
              >
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>
                  💵 Calculadora de vuelto (opcional)
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                  <button
                    type="button"
                    className="t-btn"
                    style={{
                      minHeight: 34,
                      padding: '4px 10px',
                      fontSize: 12,
                      fontWeight: 700,
                      background: cashInput === '' ? 'var(--ocre)' : 'var(--surface)',
                      color: cashInput === '' ? '#111' : 'var(--text)',
                      border: '1px solid var(--line)',
                    }}
                    onClick={() => setCashInput('')}
                  >
                    Exacto ({formatARS(effectiveTotal)})
                  </button>
                  {QUICK_ARS_BILLS.map((bill) => {
                    const active = parsedCash === bill;
                    return (
                      <button
                        key={bill}
                        type="button"
                        className="t-btn"
                        style={{
                          minHeight: 34,
                          padding: '4px 10px',
                          fontSize: 12,
                          fontWeight: 700,
                          background: active ? 'var(--ocre)' : 'var(--surface)',
                          color: active ? '#111' : 'var(--text)',
                          border: '1px solid var(--line)',
                        }}
                        onClick={() => setCashInput(String(bill))}
                      >
                        {formatARS(bill)}
                      </button>
                    );
                  })}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 13, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                    Recibí $:
                  </span>
                  <input
                    type="number"
                    min="0"
                    inputMode="numeric"
                    className="t-input"
                    placeholder={String(effectiveTotal)}
                    value={cashInput}
                    onChange={(e) => {
                      setLocalError(null);
                      setCashInput(e.target.value);
                    }}
                    style={{ minHeight: 38 }}
                  />
                </div>
                {cashCalc && (
                  <div
                    style={{
                      marginTop: 10,
                      padding: '10px 12px',
                      borderRadius: 8,
                      background: cashCalc.isEnough
                        ? 'rgba(104, 211, 145, 0.14)'
                        : 'rgba(229, 62, 62, 0.16)',
                      border: `1px solid ${cashCalc.isEnough ? 'var(--success, #68d391)' : 'var(--danger, #e53e3e)'}`,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <span style={{ fontSize: 14, fontWeight: 700 }}>
                      {cashCalc.isEnough ? 'Vuelto a entregar:' : 'Falta dinero:'}
                    </span>
                    <strong
                      style={{
                        fontSize: 22,
                        color: cashCalc.isEnough ? 'var(--success, #68d391)' : 'var(--danger, #e53e3e)',
                      }}
                    >
                      {formatARS(cashCalc.isEnough ? cashCalc.change : cashCalc.missing)}
                    </strong>
                  </div>
                )}
              </div>
            )}

            {/* Alias de Transferencia */}
            {selectedMethod === 'transfer' && transferAlias && (
              <div
                style={{
                  background: 'rgba(253, 183, 64, 0.10)',
                  border: '1px solid var(--ocre)',
                  borderRadius: 10,
                  padding: '10px 12px',
                  marginBottom: 12,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <span style={{ fontSize: 12, color: 'var(--muted)' }}>Alias de transferencia:</span>
                <strong style={{ fontSize: 15, color: 'var(--ocre)', userSelect: 'all' }}>
                  {transferAlias}
                </strong>
              </div>
            )}

            {/* Recargo por Tarjeta */}
            {selectedMethod === 'card' && cardSurchargePct > 0 && (
              <div
                style={{
                  background: 'var(--surface-2)',
                  border: '1px solid var(--line)',
                  borderRadius: 10,
                  padding: '10px 12px',
                  marginBottom: 12,
                }}
              >
                <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={applySurcharge}
                    onChange={(e) => setApplySurcharge(e.target.checked)}
                    style={{ width: 18, height: 18 }}
                  />
                  <span>
                    Aplicar recargo tarjeta <strong>+{cardSurchargePct}%</strong>{' '}
                    ({formatARS(calculateCardSurcharge(baseTotal, cardSurchargePct).surchargeAmount)})
                    {applySurcharge ? ` → Total ${formatARS(effectiveTotal)}` : ' (bonificado)'}
                  </span>
                </label>
              </div>
            )}

            <button
              type="button"
              className="t-btn t-btn--primary t-btn--block"
              disabled={saving || (selectedMethod === 'cash' && Boolean(cashCalc && !cashCalc.isEnough))}
              onClick={() => void submitSingle()}
              style={{ marginBottom: 8 }}
            >
              {saving
                ? 'Registrando cobro…'
                : `Confirmar cobro · ${formatARS(effectiveTotal)}`}
            </button>
          </div>
        )}

        {/* MODO 2: DIVIDIR MONTO / VARIOS PAGOS */}
        {payMode === 'split_amount' && (
          <div style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
              {[2, 3, 4].map((n) => (
                <button
                  key={n}
                  type="button"
                  className="t-btn"
                  style={{
                    flex: 1,
                    minHeight: 34,
                    fontSize: 12,
                    background: 'var(--surface-2)',
                    border: '1px solid var(--line)',
                    color: 'var(--ocre)',
                    fontWeight: 700,
                  }}
                  onClick={() => setPaymentRows(buildEqualSplitRows(n, baseTotal))}
                >
                  ÷ {n} ({formatARS(Math.round(baseTotal / n))})
                </button>
              ))}
              <button
                type="button"
                className="t-btn"
                style={{
                  minHeight: 34,
                  fontSize: 12,
                  background: 'var(--surface-2)',
                  border: '1px solid var(--line)',
                  color: 'var(--cream)',
                }}
                onClick={() =>
                  setPaymentRows((prev) => [
                    ...prev,
                    { amount: '0', payment_method: 'cash', label: `Pago ${prev.length + 1}` },
                  ])
                }
              >
                + Fila
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: '30vh', overflowY: 'auto' }}>
              {paymentRows.map((row, idx) => (
                <div
                  key={idx}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1.1fr auto',
                    gap: 6,
                    alignItems: 'center',
                    background: 'var(--surface-2)',
                    padding: 8,
                    borderRadius: 8,
                    border: '1px solid var(--line)',
                  }}
                >
                  <input
                    type="number"
                    min="0"
                    className="t-input"
                    style={{ minHeight: 36, fontSize: 14, fontWeight: 700 }}
                    value={row.amount}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPaymentRows((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, amount: val } : r)),
                      );
                    }}
                  />
                  <select
                    className="t-input"
                    style={{ minHeight: 36, fontSize: 13 }}
                    value={row.payment_method}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPaymentRows((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, payment_method: val } : r)),
                      );
                    }}
                  >
                    {METHODS.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                  {paymentRows.length > 2 && (
                    <button
                      type="button"
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: 'var(--danger, #e53e3e)',
                        fontSize: 16,
                        cursor: 'pointer',
                        padding: '0 6px',
                      }}
                      onClick={() => setPaymentRows((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      ✕
                    </button>
                  )}
                </div>
              ))}
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontSize: 13,
                marginTop: 10,
                marginBottom: 10,
                fontWeight: 700,
                color: Math.abs(splitDiff) <= 5 ? 'var(--success, #68d391)' : 'var(--ocre)',
              }}
            >
              <span>Suma cargada: {formatARS(splitSum)}</span>
              <span>
                {Math.abs(splitDiff) <= 5
                  ? '✓ Coincide con el total'
                  : splitDiff > 0
                    ? `Faltan ${formatARS(splitDiff)}`
                    : `Sobra ${formatARS(Math.abs(splitDiff))}`}
              </span>
            </div>

            <button
              type="button"
              className="t-btn t-btn--primary t-btn--block"
              disabled={saving || Math.abs(splitDiff) > 5}
              onClick={() => void submitSplitAmount()}
            >
              {saving ? 'Registrando pagos…' : `Confirmar ${paymentRows.length} pagos`}
            </button>
          </div>
        )}

        {/* MODO 3: POR PRODUCTOS (SALÓN) */}
        {payMode === 'split_items' && items && (
          <div style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 10 }}>
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>Personas:</span>
              {[2, 3, 4].map((n) => (
                <button
                  key={n}
                  type="button"
                  className="t-btn"
                  style={{
                    minHeight: 32,
                    padding: '4px 12px',
                    fontSize: 12,
                    fontWeight: 700,
                    background: itemPeopleCount === n ? 'var(--ocre)' : 'var(--surface-2)',
                    color: itemPeopleCount === n ? '#111' : 'var(--text)',
                    border: '1px solid var(--line)',
                  }}
                  onClick={() => setItemPeopleCount(n)}
                >
                  {n}
                </button>
              ))}
            </div>

            <div style={{ maxHeight: '28vh', overflowY: 'auto', marginBottom: 10 }}>
              {items.map((it) => {
                const assigned = itemAssignments[it.id] ?? 0;
                return (
                  <div
                    key={it.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      padding: '6px 0',
                      borderBottom: '1px solid var(--line)',
                      fontSize: 13,
                    }}
                  >
                    <span style={{ flex: 1 }}>
                      {it.qty}× {it.name}{' '}
                      <b style={{ color: 'var(--ocre)' }}>
                        ({formatARS(it.line_total ?? it.unit_price * it.qty)})
                      </b>
                    </span>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {Array.from({ length: itemPeopleCount }, (_, idx) => (
                        <button
                          key={idx}
                          type="button"
                          style={{
                            width: 28,
                            height: 28,
                            borderRadius: 6,
                            border: '1px solid var(--line)',
                            background: assigned === idx ? 'var(--ocre)' : 'var(--surface-2)',
                            color: assigned === idx ? '#111' : 'var(--text)',
                            fontWeight: 700,
                            fontSize: 12,
                            cursor: 'pointer',
                          }}
                          onClick={() =>
                            setItemAssignments((prev) => ({ ...prev, [it.id]: idx }))
                          }
                        >
                          P{idx + 1}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
              {Array.from({ length: itemPeopleCount }, (_, idx) => {
                const personSubtotal = items
                  .filter((it) => (itemAssignments[it.id] ?? 0) === idx)
                  .reduce((s, it) => s + (it.line_total ?? it.unit_price * it.qty), 0);
                if (personSubtotal <= 0) return null;
                return (
                  <div
                    key={idx}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      background: 'var(--surface-2)',
                      padding: '6px 10px',
                      borderRadius: 8,
                    }}
                  >
                    <span style={{ fontSize: 13, fontWeight: 700 }}>
                      Persona {idx + 1}: <b style={{ color: 'var(--ocre)' }}>{formatARS(personSubtotal)}</b>
                    </span>
                    <select
                      className="t-input"
                      style={{ width: 'auto', minHeight: 32, fontSize: 12 }}
                      value={personMethods[idx] ?? 'cash'}
                      onChange={(e) =>
                        setPersonMethods((prev) => ({ ...prev, [idx]: e.target.value }))
                      }
                    >
                      {METHODS.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              className="t-btn t-btn--primary t-btn--block"
              disabled={saving}
              onClick={() => void submitSplitItems()}
            >
              {saving ? 'Cobrando…' : 'Confirmar cobro por productos'}
            </button>
          </div>
        )}

        <button className="sheet__cancel" disabled={saving} onClick={onClose}>
          Cancelar
        </button>
      </div>
    </div>
  );
}
