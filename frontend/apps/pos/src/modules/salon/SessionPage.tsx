import { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { formatARS, type FloorTable, type RoundItem } from '@pizzalog/shared';
import { useAuth } from '@/lib/auth';
import { useBusiness } from '@/lib/business';
import { canCancelSession, canCheckout, canSplitOff } from '@/lib/permissions';
import { usePosConfig } from '@/lib/posConfig';
import { useCurrentCashSession } from '@/modules/cash/hooks';
import { PaymentSheet, type PaymentConfirmPayload } from '@/modules/sale/PaymentSheet';
import { useCatalog } from '@/modules/sale/hooks';
import { dispatchComandas, getPrinterSettings, isNative, openCashDrawer, tryPrint } from '@/print/printer';
import { rasterizeLogoForEscPos } from '@/print/rasterLogo';
import { accountTicket, saleTicket, type ReceiptConfigInput, type TicketLine } from '@/print/tickets';
import { InvoiceModal } from '@/modules/fiscal/InvoiceModal';
import { ConfirmModal, useToast } from '@/ui/Feedback';
import { AddRoundSheet } from './AddRoundSheet';
import { SplitOffSheet } from './SplitOffSheet';
import {
  useCancelItem,
  useCancelSession,
  useCloseSession,
  useDiscountSessionItem,
  useFloor,
  useMergeSessions,
  useOpenSessions,
  useRequestBill,
  useSession,
  useSetTables,
  useUpdateSession,
} from './hooks';

function detectSessionChannel(label?: string | null): 'dine_in' | 'takeaway' | 'delivery' {
  const lower = (label ?? '').toLowerCase();
  if (lower.includes('delivery') || lower.includes('🛵')) return 'delivery';
  if (lower.includes('llevar') || lower.includes('🛍')) return 'takeaway';
  return 'dine_in';
}

export function SessionPage() {
  const { id } = useParams();
  const sessionId = id ? Number(id) : null;
  const session = useSession(sessionId);
  const { user } = useAuth();
  const { business, businessName } = useBusiness();
  const { config: posConfig } = usePosConfig();
  const { notify } = useToast();

  const allowSplitOff = canSplitOff(user?.role);
  const allowCancel = canCancelSession(user?.role);
  const allowCheckout = canCheckout(user?.role, posConfig.waiter_can_checkout);

  const requestBill = useRequestBill();
  const closeSession = useCloseSession();
  const cancelSession = useCancelSession();
  const cancelItemMut = useCancelItem();
  const discountItemMut = useDiscountSessionItem();
  const setTablesMut = useSetTables();
  const mergeMut = useMergeSessions();
  const updateSessionMut = useUpdateSession();

  const floorQuery = useFloor();
  const openSessionsQuery = useOpenSessions();
  const cashQuery = useCurrentCashSession();
  const isCashOpen = cashQuery.isLoading ? true : cashQuery.data !== null && cashQuery.data !== undefined;

  const navigate = useNavigate();
  const catalog = useCatalog();
  const categories = catalog.data?.categories ?? [];

  // Modales principales
  const [addOpen, setAddOpen] = useState(false);
  const [splitOpen, setSplitOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [itemToCancel, setItemToCancel] = useState<RoundItem | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);

  // Estado de edición de cuenta
  const [editLabel, setEditLabel] = useState('');
  const [editPax, setEditPax] = useState('');
  const [editNote, setEditNote] = useState('');

  // Descuentos
  const [showGlobalDiscount, setShowGlobalDiscount] = useState(false);
  const [discountPct, setDiscountPct] = useState<number>(0);
  const [customDiscount, setCustomDiscount] = useState<string>('');
  const [itemForDiscount, setItemForDiscount] = useState<RoundItem | null>(null);
  const [customItemDiscount, setCustomItemDiscount] = useState<string>('');

  // Post-cobro (ticket + ARCA)
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [paidResult, setPaidResult] = useState<{
    saleId?: number;
    ticketPayload: string;
    ticketLines: TicketLine[];
    total: number;
    discount: number;
    paymentMethod: string;
    channel: string;
    changeAmount?: number;
    printMsg: string | null;
  } | null>(null);

  const [error, setError] = useState<string | null>(null);

  const otherOpenSessions = useMemo(
    () => (openSessionsQuery.data ?? []).filter((o) => o.id !== sessionId),
    [openSessionsQuery.data, sessionId],
  );

  if (sessionId === null) return <div className="boot">Mesa inválida.</div>;
  if (session.isLoading && !paidResult) return <div className="boot">Cargando cuenta…</div>;

  // Si ya se cobró la cuenta, mostrar confirmación y botón de reimprimir ticket / emitir ARCA antes de volver al salón
  if (paidResult) {
    return (
      <>
        <div className="overlay">
          <div className="sheet sheet--center">
            <div className="ok-mark">✓</div>
            <h2 className="sheet__title">Cuenta cobrada</h2>
            <p className="sheet__sub">
              Total registrado: <strong style={{ color: 'var(--ocre)' }}>{formatARS(paidResult.total)}</strong>
            </p>
            {paidResult.changeAmount !== undefined && paidResult.changeAmount > 0 && (
              <p style={{ fontSize: 18, fontWeight: 800, color: 'var(--success, #68d391)', margin: '4px 0 8px' }}>
                Vuelto a entregar: {formatARS(paidResult.changeAmount)}
              </p>
            )}
            {paidResult.printMsg && <p className="sheet__sub">{paidResult.printMsg}</p>}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%', marginTop: 8 }}>
              <button
                type="button"
                className="t-btn method-btn t-btn--block"
                onClick={async () => {
                  const err = await tryPrint(paidResult.ticketPayload);
                  setPaidResult((prev) =>
                    prev ? { ...prev, printMsg: err ?? 'Ticket impreso.' } : null,
                  );
                }}
              >
                🖨 Imprimir ticket
              </button>
              {paidResult.saleId && (
                <button
                  type="button"
                  className="t-btn method-btn t-btn--block"
                  onClick={() => setInvoiceOpen(true)}
                >
                  🧾 Emitir Factura ARCA
                </button>
              )}
              <button
                type="button"
                className="t-btn t-btn--primary t-btn--block"
                onClick={() => navigate('/salon')}
              >
                Volver al Salón
              </button>
            </div>
          </div>
        </div>
        {invoiceOpen && paidResult.saleId && (
          <InvoiceModal
            saleId={paidResult.saleId}
            total={paidResult.total}
            discount={paidResult.discount}
            paymentMethod={paidResult.paymentMethod}
            channel={paidResult.channel}
            lines={paidResult.ticketLines}
            onClose={() => setInvoiceOpen(false)}
          />
        )}
      </>
    );
  }

  if (session.isError || !session.data) return <div className="boot">No se pudo cargar la cuenta.</div>;

  const s = session.data;
  const tablesLabel = s.tables?.map((t) => t.label).join(' + ') ?? '';
  const accountTitle = tablesLabel
    ? s.label
      ? `${tablesLabel} · ${s.label}`
      : `Mesa ${tablesLabel}`
    : s.label || `Cuenta #${s.id}`;
  const total = s.totals?.subtotal ?? 0;
  const rounds = s.rounds ?? [];
  const sid = sessionId;

  const allActiveItems = rounds.flatMap((r) =>
    r.items.filter((it) => it.status === 'ordered'),
  );

  const discountAmount =
    customDiscount.trim() !== ''
      ? Math.min(total, parseFloat(customDiscount) || 0)
      : discountPct > 0
        ? Math.round((total * discountPct) / 100)
        : 0;

  const finalTotal = Math.max(0, total - discountAmount);

  async function handleReprintRound(round: any) {
    try {
      const activeItems = (round.items ?? []).filter((it: any) => it.status === 'ordered');
      if (activeItems.length === 0) {
        notify('Esta comanda no contiene productos activos.', 'warning');
        return;
      }
      const res = await dispatchComandas({
        place: tablesLabel || 'Salón',
        account: s.label || undefined,
        roundNumber: round.number,
        isReprint: true,
        lines: activeItems.map((it: any) => {
          const p = catalog.data?.products?.find((prod) => prod.id === it.product_id);
          return {
            qty: it.qty,
            label: it.name,
            note: it.note ?? undefined,
            categoryId: p ? p.category_id : null,
            categoryName: p?.category_id ? categories.find((c) => c.id === p.category_id)?.name : undefined,
          };
        }),
      });
      if (res.error) {
        notify('Aviso de comanda: ' + res.error, 'warning');
      } else {
        notify('Comanda reimpresa.', 'success');
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Error al reimprimir', 'error');
    }
  }

  async function handlePrintAccount() {
    try {
      const settings = await getPrinterSettings();
      const effectiveReceiptConfig: ReceiptConfigInput | undefined =
        settings.receiptConfig ?? business?.receipt_config ?? undefined;

      const ticket = accountTicket({
        businessName,
        place: tablesLabel || 'Mesa / Salón',
        account: s.label || undefined,
        lines: allActiveItems.map((it) => ({
          qty: it.qty,
          label: it.name,
          unitPrice: it.unit_price,
          originalPrice: it.original_unit_price ?? undefined,
          discountPct: it.discount_pct ?? undefined,
          note: it.note ?? undefined,
        })),
        subtotal: total,
        discount: discountAmount,
        total: finalTotal,
        width: settings.width,
        fiscalData: settings.fiscalData,
        footerNote: settings.fiscalData?.footerNote,
        receiptConfig: effectiveReceiptConfig,
        customer: (s as any).customer
          ? {
              name: (s as any).customer.name,
              phone: (s as any).customer.phone,
              address: (s as any).customer.address,
            }
          : undefined,
      });

      const err = await tryPrint(ticket);
      if (err) {
        notify('Aviso al imprimir cuenta: ' + err, 'warning');
      } else {
        notify('Pre-cuenta enviada a impresora.', 'success');
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Error al imprimir cuenta', 'error');
    }
  }

  async function applyItemDiscountPct(pct: number) {
    if (!itemForDiscount) return;
    try {
      await discountItemMut.mutateAsync({
        sessionId: sid,
        itemId: itemForDiscount.id,
        discount_pct: pct,
      });
      setItemForDiscount(null);
      setCustomItemDiscount('');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo aplicar el descuento al producto', 'error');
    }
  }

  async function applyItemDiscountCustom() {
    if (!itemForDiscount) return;
    const val = parseFloat(customItemDiscount);
    if (isNaN(val) || val < 0) return;
    try {
      await discountItemMut.mutateAsync({
        sessionId: sid,
        itemId: itemForDiscount.id,
        discount_amount: val,
      });
      setItemForDiscount(null);
      setCustomItemDiscount('');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo aplicar el descuento al producto', 'error');
    }
  }

  async function executeCancelItem() {
    if (!itemToCancel) return;
    const item = itemToCancel;
    try {
      await cancelItemMut.mutateAsync({ sessionId: sid, itemId: item.id });
      setItemToCancel(null);
      notify(`Ítem anulado: ${item.qty}× ${item.name}`, 'info');

      // Enviar ticket de anulación a cocina si está activa la impresión de comandas
      const settings = await getPrinterSettings();
      if (settings.autoComanda) {
        const p = catalog.data?.products?.find((prod) => prod.id === item.product_id);
        void dispatchComandas({
          place: tablesLabel || 'Salón',
          account: s.label || undefined,
          isCancellation: true,
          lines: [
            {
              qty: item.qty,
              label: item.name,
              note: item.note ?? undefined,
              categoryId: p ? p.category_id : null,
              categoryName: p?.category_id ? categories.find((c) => c.id === p.category_id)?.name : undefined,
            },
          ],
        });
      }
    } catch (err) {
      setItemToCancel(null);
      notify(err instanceof Error ? err.message : 'No se pudo anular el ítem', 'error');
    }
  }

  async function handleConfirmPayment(payloadData: PaymentConfirmPayload) {
    setError(null);
    const snapshotItems = [...allActiveItems];
    const snapshotDiscount = discountAmount;
    const surcharge = payloadData.surchargeAmount ?? 0;

    try {
      const closeRes = await closeSession.mutateAsync({
        sessionId: sid,
        payment_method: payloadData.payment_method,
        payments: payloadData.payments,
        splits: payloadData.splits,
        discount: snapshotDiscount,
        surcharge: surcharge > 0 ? surcharge : undefined,
        cash_session_id: cashQuery.data?.status === 'open' ? cashQuery.data.id : null,
      });

      const settings = await getPrinterSettings();
      const rc: ReceiptConfigInput | undefined =
        settings.receiptConfig ?? business?.receipt_config ?? undefined;
      const shouldShowLogo = rc?.showLogo ?? rc?.show_logo ?? true;
      const logoRasterBytes =
        shouldShowLogo && business?.logo_url
          ? await rasterizeLogoForEscPos(business.logo_url, settings.width === 48 ? 384 : 224)
          : null;
      const shouldKickDrawer =
        Boolean(settings.openDrawerOnCash) && payloadData.payment_method === 'cash';

      const channel = detectSessionChannel(s.label);
      const ticketLines: TicketLine[] = snapshotItems.map((it) => ({
        qty: it.qty,
        label: it.name,
        unitPrice: it.unit_price,
        note: it.note ?? undefined,
      }));
      const ticketPayload = saleTicket({
        businessName,
        lines: ticketLines,
        total: payloadData.finalTotal,
        discount: snapshotDiscount,
        surcharge: surcharge > 0 ? surcharge : undefined,
        cashReceived: payloadData.cashReceived,
        changeAmount: payloadData.changeAmount,
        openDrawer: shouldKickDrawer && settings.autoTicket,
        logoRasterBytes,
        paymentMethod: payloadData.payment_method,
        channel,
        width: settings.width,
        receiptConfig: rc,
      });

      setPayOpen(false);
      setPaidResult({
        saleId: closeRes.sale_ids?.[0],
        ticketPayload,
        ticketLines,
        total: payloadData.finalTotal,
        discount: snapshotDiscount,
        paymentMethod: payloadData.payment_method,
        channel,
        changeAmount: payloadData.changeAmount,
        printMsg: null,
      });

      if (settings.autoTicket && isNative()) {
        void tryPrint(ticketPayload).then((err) => {
          if (err) {
            setPaidResult((prev) => (prev ? { ...prev, printMsg: `Aviso impresora: ${err}` } : null));
          }
        });
      } else if (shouldKickDrawer && isNative()) {
        void openCashDrawer();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cobrar la cuenta');
    }
  }

  async function executeCancel() {
    setError(null);
    try {
      await cancelSession.mutateAsync(sid);
      setConfirmCancelOpen(false);
      notify('Cuenta cancelada.', 'info');
      navigate('/salon');
    } catch (err) {
      setConfirmCancelOpen(false);
      const msg = err instanceof Error ? err.message : 'No se pudo cancelar la cuenta';
      setError(msg);
      notify(msg, 'error');
    }
  }

  async function handleSaveEdit() {
    try {
      await updateSessionMut.mutateAsync({
        sessionId: sid,
        label: editLabel.trim() || null,
        party_size: editPax.trim() !== '' ? Math.max(1, Number(editPax)) : null,
        note: editNote.trim() || null,
      });
      setEditOpen(false);
      notify('Datos de cuenta actualizados.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo editar la cuenta', 'error');
    }
  }

  async function handleMoveToTable(table: FloorTable) {
    try {
      await setTablesMut.mutateAsync({ sessionId: sid, tableIds: [table.id] });
      setMoveOpen(false);
      notify(`Cuenta movida a ${table.kind === 'bar' ? table.label : `Mesa ${table.label}`}.`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo cambiar de mesa', 'error');
    }
  }

  async function handleMergeWith(sourceId: number) {
    try {
      await mergeMut.mutateAsync({ targetId: sid, sourceId });
      setMergeOpen(false);
      notify('Cuentas unificadas correctamente.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudieron juntar las cuentas', 'error');
    }
  }

  const discountHeaderSlot = (
    <>
      <div
        style={{
          marginBottom: '12px',
          background: 'var(--surface-2)',
          border: '1px solid var(--line)',
          padding: '12px',
          borderRadius: '10px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px', fontSize: 13 }}>
          <span>Subtotal consumos:</span>
          <span style={{ color: 'var(--ocre)', fontWeight: 600 }}>{formatARS(total)}</span>
        </div>
        {discountAmount > 0 && (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              color: 'var(--ocre)',
              marginBottom: '4px',
              fontSize: 13,
              fontWeight: 600,
            }}
          >
            <span>Descuento general cuenta:</span>
            <span>−{formatARS(discountAmount)}</span>
          </div>
        )}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: '18px',
            fontWeight: 700,
            borderTop: '1px solid var(--line)',
            paddingTop: '6px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span>Total a cobrar:</span>
            <button
              type="button"
              style={{
                background: 'transparent',
                border: '1px solid var(--line)',
                borderRadius: '4px',
                color: discountAmount > 0 ? 'var(--ocre)' : 'var(--muted)',
                fontSize: '11px',
                padding: '2px 6px',
                cursor: 'pointer',
              }}
              onClick={() => setShowGlobalDiscount((v) => !v)}
            >
              {discountAmount > 0 ? 'Editar desc.' : '+ desc.'}
            </button>
          </div>
          <strong style={{ color: 'var(--ocre)' }}>{formatARS(finalTotal)}</strong>
        </div>
      </div>

      {(showGlobalDiscount || discountAmount > 0) && (
        <div
          style={{
            marginBottom: '12px',
            padding: '10px',
            background: 'var(--bg)',
            border: '1px solid var(--line)',
            borderRadius: '8px',
          }}
        >
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(6, 1fr)',
              gap: '6px',
              marginBottom: '8px',
            }}
          >
            {[0, 10, 15, 20, 30, 50].map((pct) => {
              const active = discountPct === pct && customDiscount === '';
              return (
                <button
                  key={pct}
                  type="button"
                  className="t-btn"
                  style={{
                    minHeight: '34px',
                    padding: '4px 6px',
                    fontSize: '12px',
                    fontWeight: 600,
                    background: active ? 'rgba(253, 183, 64, 0.22)' : 'var(--surface-2)',
                    border: active ? '1px solid var(--ocre)' : '1px solid var(--line)',
                    color: 'var(--ocre)',
                  }}
                  onClick={() => {
                    setDiscountPct(pct);
                    setCustomDiscount('');
                  }}
                >
                  {pct === 0 ? '0%' : `${pct}%`}
                </button>
              );
            })}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '12px', color: 'var(--muted)', whiteSpace: 'nowrap' }}>
              Monto $:
            </span>
            <input
              type="number"
              min="0"
              max={total}
              placeholder="$ Monto a descontar"
              className="t-input"
              style={{ minHeight: '34px', fontSize: '13px' }}
              value={customDiscount}
              onChange={(e) => {
                setCustomDiscount(e.target.value);
                setDiscountPct(0);
              }}
            />
          </div>
        </div>
      )}
    </>
  );

  return (
    <div className="session">
      <div className="session__head" style={{ justifyContent: 'space-between' }}>
        <button className="back-btn" onClick={() => navigate('/salon')}>
          ‹ Cuentas
        </button>
        <div className="session__title-wrap" style={{ flex: 1 }}>
          <h1 className="session__table">{accountTitle}</h1>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span className={`session__status session__status--${s.status}`}>
              {s.status === 'bill_requested'
                ? 'Cuenta pedida'
                : s.status === 'open'
                  ? 'Abierta'
                  : s.status}
            </span>
            {s.party_size ? (
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>👥 {s.party_size} pers.</span>
            ) : null}
          </div>
          {s.note && (
            <div style={{ fontSize: 12, color: 'var(--ocre)', marginTop: 2 }}>📝 {s.note}</div>
          )}
        </div>
        <button
          type="button"
          className="t-btn"
          style={{
            minHeight: 36,
            padding: '4px 12px',
            fontSize: 14,
            fontWeight: 700,
            background: 'var(--surface-2)',
            border: '1px solid var(--line)',
            color: 'var(--text)',
          }}
          onClick={() => setMenuOpen(true)}
          title="Opciones de mesa (editar, cambiar de mesa, juntar cuentas)"
        >
          ⋮ Más
        </button>
      </div>

      <div className="session__rounds">
        {rounds.filter((r) => r.items.length > 0).length === 0 ? (
          <p className="cart__empty">Todavía no hay comandas.</p>
        ) : (
          rounds
            .filter((r) => r.items.length > 0)
            .map((r) => (
              <div key={r.id} className="round-card">
                <div
                  className="round-card__head"
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                >
                  <span>Comanda {r.number}</span>
                  <button
                    type="button"
                    className="t-btn"
                    style={{
                      fontSize: '11px',
                      minHeight: '26px',
                      padding: '2px 8px',
                      background: 'rgba(255, 255, 255, 0.08)',
                      border: '1px solid var(--line)',
                    }}
                    onClick={() => void handleReprintRound(r)}
                    title="Reimprimir esta comanda"
                  >
                    🖨️ Reimprimir
                  </button>
                </div>
                {r.items.map((it) => {
                  const hasDisc = Boolean(it.discount_pct && it.discount_pct > 0);
                  const origTotal =
                    it.original_unit_price && it.original_unit_price > it.unit_price
                      ? it.original_unit_price * it.qty
                      : null;
                  return (
                    <div
                      key={it.id}
                      className={`round-item${it.status === 'cancelled' ? ' is-cancelled' : ''}`}
                      style={{ alignItems: 'center', gap: '8px' }}
                    >
                      <div style={{ flex: 1 }}>
                        <span>
                          {it.qty}× {it.name}
                        </span>
                        {it.note && (
                          <div style={{ fontSize: 11, color: 'var(--ocre)', marginTop: 1 }}>
                            📝 {it.note}
                          </div>
                        )}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        {it.status === 'ordered' && (
                          <>
                            <button
                              type="button"
                              style={{
                                background: hasDisc ? 'rgba(253, 183, 64, 0.14)' : 'transparent',
                                border: hasDisc
                                  ? '1px solid rgba(253, 183, 64, 0.45)'
                                  : '1px solid transparent',
                                borderRadius: '4px',
                                color: hasDisc ? 'var(--ocre)' : 'var(--muted)',
                                fontSize: '11px',
                                fontWeight: hasDisc ? 700 : 500,
                                padding: '2px 6px',
                                cursor: 'pointer',
                                opacity: hasDisc ? 1 : 0.75,
                              }}
                              onClick={() => {
                                setCustomItemDiscount('');
                                setItemForDiscount(it);
                              }}
                              title="Descuento en este producto"
                            >
                              {hasDisc ? `-${it.discount_pct}%` : '%'}
                            </button>
                            <button
                              type="button"
                              style={{
                                background: 'transparent',
                                border: '1px solid rgba(229, 62, 62, 0.35)',
                                borderRadius: '4px',
                                color: 'var(--danger, #e53e3e)',
                                fontSize: '11px',
                                fontWeight: 700,
                                padding: '2px 6px',
                                cursor: 'pointer',
                              }}
                              onClick={() => setItemToCancel(it)}
                              title="Anular este producto de la cuenta"
                            >
                              ✕
                            </button>
                          </>
                        )}
                        <span style={{ whiteSpace: 'nowrap' }}>
                          {origTotal ? (
                            <>
                              <s style={{ opacity: 0.55, marginRight: '5px', fontSize: '13px' }}>
                                {formatARS(origTotal)}
                              </s>
                              <b style={{ color: 'var(--ocre)' }}>
                                {formatARS(it.line_total ?? it.unit_price * it.qty)}
                              </b>
                            </>
                          ) : (
                            <b style={{ color: 'var(--ocre)' }}>
                              {formatARS(it.line_total ?? it.unit_price * it.qty)}
                            </b>
                          )}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ))
        )}
      </div>

      <div className="session__foot">
        <div className="cart__total">
          <span>Total</span>
          <strong style={{ color: 'var(--ocre)' }}>{formatARS(total)}</strong>
        </div>
        {error && <p className="t-error">{error}</p>}
        <div className="session__actions">
          <button className="t-btn method-btn" onClick={() => setAddOpen(true)}>
            + Comanda
          </button>
          <button
            className="t-btn method-btn"
            disabled={total <= 0}
            onClick={() => {
              if (s.status === 'open') requestBill.mutate(sid);
              void handlePrintAccount();
            }}
            title="Imprimir pre-cuenta en comanderas"
          >
            🖨️ Cuenta
          </button>
          {allowSplitOff && (
            <button
              className="t-btn method-btn"
              disabled={allActiveItems.length === 0}
              onClick={() => setSplitOpen(true)}
              title="Mover productos a una cuenta bis para cobrarlos por separado"
            >
              ↗ Separar
            </button>
          )}
          {allowCancel && (
            <button
              className="t-btn method-btn method-btn--danger"
              onClick={() => setConfirmCancelOpen(true)}
            >
              Cancelar cuenta
            </button>
          )}
          {allowCheckout && (
            <button
              className="t-btn t-btn--primary"
              disabled={total <= 0}
              onClick={() => {
                setError(null);
                setPayOpen(true);
              }}
            >
              Cobrar
            </button>
          )}
        </div>
      </div>

      {/* Menú de opciones de cuenta (Editar / Cambiar mesa / Juntar cuentas) */}
      {menuOpen && (
        <div className="overlay" style={{ zIndex: 70 }} onClick={() => setMenuOpen(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <h2 className="sheet__title">Opciones de {accountTitle}</h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
              <button
                type="button"
                className="t-btn method-btn t-btn--block"
                onClick={() => {
                  setMenuOpen(false);
                  setEditLabel(s.label ?? '');
                  setEditPax(s.party_size ? String(s.party_size) : '');
                  setEditNote(s.note ?? '');
                  setEditOpen(true);
                }}
              >
                ✏️ Editar nombre, comensales o nota
              </button>
              <button
                type="button"
                className="t-btn method-btn t-btn--block"
                onClick={() => {
                  setMenuOpen(false);
                  setMoveOpen(true);
                }}
              >
                🔄 Cambiar de mesa / barra
              </button>
              <button
                type="button"
                className="t-btn method-btn t-btn--block"
                disabled={otherOpenSessions.length === 0}
                onClick={() => {
                  setMenuOpen(false);
                  setMergeOpen(true);
                }}
              >
                🔗 Juntar con otra cuenta abierta ({otherOpenSessions.length})
              </button>
            </div>
            <button type="button" className="sheet__cancel" onClick={() => setMenuOpen(false)}>
              Cerrar
            </button>
          </div>
        </div>
      )}

      {/* Modal Editar cuenta */}
      {editOpen && (
        <div className="overlay" style={{ zIndex: 75 }} onClick={() => setEditOpen(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <h2 className="sheet__title">✏️ Editar cuenta</h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 14 }}>
              <div>
                <label className="muted-text" style={{ display: 'block', marginBottom: 4 }}>
                  Nombre / referencia de la cuenta
                </label>
                <input
                  type="text"
                  className="t-input"
                  placeholder="Ej: Cumple Sofía, Juan, Ventana…"
                  value={editLabel}
                  onChange={(e) => setEditLabel(e.target.value)}
                />
              </div>
              <div>
                <label className="muted-text" style={{ display: 'block', marginBottom: 4 }}>
                  Cantidad de personas (comensales)
                </label>
                <input
                  type="number"
                  min="1"
                  className="t-input"
                  placeholder="Ej: 4"
                  value={editPax}
                  onChange={(e) => setEditPax(e.target.value)}
                />
              </div>
              <div>
                <label className="muted-text" style={{ display: 'block', marginBottom: 4 }}>
                  Nota de la mesa
                </label>
                <input
                  type="text"
                  className="t-input"
                  placeholder="Ej: Sin TACC, pedir factura A…"
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                />
              </div>
            </div>
            <button
              type="button"
              className="t-btn t-btn--primary t-btn--block"
              disabled={updateSessionMut.isPending}
              onClick={() => void handleSaveEdit()}
              style={{ marginBottom: 8 }}
            >
              {updateSessionMut.isPending ? 'Guardando…' : 'Guardar cambios'}
            </button>
            <button type="button" className="sheet__cancel" onClick={() => setEditOpen(false)}>
              Cancelar
            </button>
          </div>
        </div>
      )}

      {/* Modal Cambiar de mesa */}
      {moveOpen && (
        <div className="overlay" style={{ zIndex: 75 }} onClick={() => setMoveOpen(false)}>
          <div className="sheet sheet--tall" onClick={(e) => e.stopPropagation()}>
            <h2 className="sheet__title">🔄 Cambiar de mesa</h2>
            <p className="muted-text" style={{ marginTop: 0 }}>
              Elegí una mesa libre o una barra para mover esta cuenta:
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 12 }}>
              {(floorQuery.data ?? []).map((area) => {
                const candidates = area.tables.filter(
                  (t) => t.kind === 'bar' || t.status === 'free',
                );
                if (candidates.length === 0) return null;
                return (
                  <div key={area.id}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>
                      {area.name}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: 8 }}>
                      {candidates.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          className="t-btn method-btn"
                          disabled={setTablesMut.isPending}
                          onClick={() => void handleMoveToTable(t)}
                        >
                          {t.kind === 'bar' ? t.label : `Mesa ${t.label}`}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
            <button type="button" className="sheet__cancel" onClick={() => setMoveOpen(false)}>
              Cancelar
            </button>
          </div>
        </div>
      )}

      {/* Modal Juntar cuentas */}
      {mergeOpen && (
        <div className="overlay" style={{ zIndex: 75 }} onClick={() => setMergeOpen(false)}>
          <div className="sheet sheet--tall" onClick={(e) => e.stopPropagation()}>
            <h2 className="sheet__title">🔗 Juntar con otra cuenta</h2>
            <p className="muted-text" style={{ marginTop: 0 }}>
              Los consumos de la cuenta que elijas se absorberán dentro de <strong>{accountTitle}</strong>:
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
              {otherOpenSessions.map((other) => (
                <button
                  key={other.id}
                  type="button"
                  className="bar-account"
                  disabled={mergeMut.isPending}
                  onClick={() => void handleMergeWith(other.id)}
                >
                  <span className="bar-account__name">
                    {other.tables_label ? `Mesa ${other.tables_label}` : ''}{' '}
                    {other.label ? `· ${other.label}` : !other.tables_label ? `Cuenta #${other.id}` : ''}
                  </span>
                  <span className="bar-account__total">{formatARS(other.subtotal ?? 0)}</span>
                </button>
              ))}
            </div>
            <button type="button" className="sheet__cancel" onClick={() => setMergeOpen(false)}>
              Cancelar
            </button>
          </div>
        </div>
      )}

      {itemToCancel && (
        <ConfirmModal
          title="Anular producto"
          message={`¿Confirmás anular ${itemToCancel.qty}× ${itemToCancel.name} de la cuenta? Se descontará del total${' '}(y se imprimirá aviso de anulación si tenés comandas automáticas).`}
          confirmLabel="Sí, anular ítem"
          danger
          busy={cancelItemMut.isPending}
          onConfirm={() => void executeCancelItem()}
          onCancel={() => setItemToCancel(null)}
        />
      )}

      {confirmCancelOpen && (
        <ConfirmModal
          title="Cancelar cuenta"
          message="¿Confirmás que querés cancelar esta cuenta? Se descartará sin cobrar."
          confirmLabel="Sí, cancelar cuenta"
          danger
          busy={cancelSession.isPending}
          onConfirm={() => void executeCancel()}
          onCancel={() => setConfirmCancelOpen(false)}
        />
      )}

      {splitOpen && allowSplitOff && (
        <SplitOffSheet
          session={s}
          onClose={() => setSplitOpen(false)}
          onDone={(newId) => {
            setSplitOpen(false);
            navigate(`/salon/${newId}`);
          }}
        />
      )}

      {addOpen && (
        <AddRoundSheet
          sessionId={sid}
          placeLabel={tablesLabel || undefined}
          accountLabel={s.label ?? undefined}
          onClose={() => setAddOpen(false)}
        />
      )}

      {/* Modal Descuento en producto específico de la cuenta */}
      {itemForDiscount && (
        <div
          className="overlay"
          style={{ zIndex: 80 }}
          onClick={() => !discountItemMut.isPending && setItemForDiscount(null)}
        >
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <h3 className="sheet__title">Descuento en producto</h3>
            <p style={{ margin: '0 0 12px', fontSize: '15px', color: 'var(--cream)' }}>
              {itemForDiscount.qty}× {itemForDiscount.name} (
              <b style={{ color: 'var(--ocre)' }}>
                {formatARS(itemForDiscount.original_unit_price ?? itemForDiscount.unit_price)} c/u
              </b>
              )
            </p>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 1fr)',
                gap: '8px',
                marginBottom: '14px',
              }}
            >
              {[0, 10, 15, 20, 30, 50].map((pct) => {
                const active = Math.round(itemForDiscount.discount_pct ?? 0) === pct;
                return (
                  <button
                    key={pct}
                    type="button"
                    className="t-btn"
                    disabled={discountItemMut.isPending}
                    style={{
                      background: active ? 'rgba(253, 183, 64, 0.22)' : 'var(--surface-2)',
                      border: active ? '2px solid var(--ocre)' : '1px solid var(--line)',
                      color: 'var(--ocre)',
                      fontSize: '15px',
                      fontWeight: 700,
                    }}
                    onClick={() => void applyItemDiscountPct(pct)}
                  >
                    {pct === 0 ? 'Sin desc.' : `${pct}%`}
                  </button>
                );
              })}
            </div>
            <div style={{ display: 'flex', gap: '8px', marginBottom: '16px' }}>
              <input
                type="number"
                min="0"
                max={itemForDiscount.original_unit_price ?? itemForDiscount.unit_price}
                placeholder="Descontar monto $ por unidad"
                className="t-input"
                value={customItemDiscount}
                onChange={(e) => setCustomItemDiscount(e.target.value)}
              />
              <button
                type="button"
                className="t-btn"
                style={{
                  background: 'var(--surface-2)',
                  border: '1px solid var(--ocre)',
                  color: 'var(--ocre)',
                  fontWeight: 700,
                  whiteSpace: 'nowrap',
                }}
                disabled={
                  discountItemMut.isPending ||
                  !customItemDiscount ||
                  parseFloat(customItemDiscount) <= 0
                }
                onClick={() => void applyItemDiscountCustom()}
              >
                Aplicar $
              </button>
            </div>
            <button
              className="sheet__cancel"
              disabled={discountItemMut.isPending}
              onClick={() => setItemForDiscount(null)}
            >
              Cerrar
            </button>
          </div>
        </div>
      )}

      {payOpen && (
        <PaymentSheet
          title={`Cobrar ${accountTitle}`}
          baseTotal={finalTotal}
          subtotal={total}
          discount={discountAmount}
          isCashOpen={isCashOpen}
          online
          saving={closeSession.isPending}
          error={error}
          items={allActiveItems}
          headerSlot={discountHeaderSlot}
          onConfirm={handleConfirmPayment}
          onClose={() => !closeSession.isPending && setPayOpen(false)}
        />
      )}
    </div>
  );
}
