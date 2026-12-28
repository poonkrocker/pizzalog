import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { formatARS, type Sale, type SaleDetail } from '@pizzalog/shared';
import { useApi, useAuth } from '@/lib/auth';
import { useBusiness } from '@/lib/business';
import { formatTimeAR } from '@/lib/datetime';
import { canVoidSale } from '@/lib/permissions';
import { getPrinterSettings, tryPrint } from '@/print/printer';
import { saleTicket, type ReceiptConfigInput } from '@/print/tickets';
import { InvoiceModal } from '@/modules/fiscal/InvoiceModal';
import { ConfirmModal, useToast } from '@/ui/Feedback';

function todayLocalISO(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const CHANNEL_LABEL: Record<string, string> = {
  dine_in: '🍽️ Salón',
  salon: '🍽️ Salón',
  takeaway: '🛍️ Llevar',
  delivery: '🛵 Delivery',
  counter: '🏪 Mostrador',
  web: '🌐 Web',
  whatsapp: '💬 WhatsApp',
  pedidosya: 'PedidosYa',
  rappi: 'Rappi',
  phone: '📞 Teléfono',
};

const METHOD_LABEL: Record<string, string> = {
  cash: 'Efectivo',
  efectivo: 'Efectivo',
  transfer: 'Transferencia',
  transferencia: 'Transferencia',
  mp: 'Mercado Pago',
  card: 'Tarjeta',
  tarjeta: 'Tarjeta',
  other: 'Otro',
  otro: 'Otro',
};

interface Props {
  cashSessionId?: number | null;
  onClose: () => void;
}

export function ShiftSalesModal({ cashSessionId = null, onClose }: Props) {
  const api = useApi();
  const { user } = useAuth();
  const { business, businessName } = useBusiness();
  const { notify } = useToast();
  const qc = useQueryClient();

  const [sales, setSales] = useState<Sale[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [onlyCurrentShift, setOnlyCurrentShift] = useState(Boolean(cashSessionId));
  const [selected, setSelected] = useState<SaleDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [confirmVoid, setConfirmVoid] = useState<SaleDetail | null>(null);
  const [invoiceTarget, setInvoiceTarget] = useState<SaleDetail | null>(null);
  const [voiding, setVoiding] = useState(false);
  const [printing, setPrinting] = useState(false);

  const allowVoid = canVoidSale(user?.role);

  async function loadSales() {
    setLoading(true);
    setError(null);
    try {
      const res = await api.sales.list({ from: todayLocalISO(), limit: 100 });
      setSales(res.sales ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar el historial de ventas');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadSales();
  }, []);

  const visibleSales = useMemo(() => {
    if (onlyCurrentShift && cashSessionId) {
      return sales.filter((s) => s.cash_session_id === cashSessionId);
    }
    return sales;
  }, [sales, onlyCurrentShift, cashSessionId]);

  const totalActive = useMemo(
    () =>
      visibleSales
        .filter((s) => s.status !== 'cancelled')
        .reduce((acc, s) => acc + Number(s.total || 0), 0),
    [visibleSales],
  );

  async function openDetail(saleId: number) {
    setLoadingDetail(true);
    setError(null);
    try {
      const res = await api.sales.get(saleId);
      setSelected(res.sale);
    } catch (e) {
      notify(e instanceof Error ? e.message : 'No se pudo abrir el detalle de la venta', 'error');
    } finally {
      setLoadingDetail(false);
    }
  }

  async function handleReprint(sale: SaleDetail) {
    setPrinting(true);
    try {
      const settings = await getPrinterSettings();
      const rc: ReceiptConfigInput | undefined =
        settings.receiptConfig ?? business?.receipt_config ?? undefined;
      const payload = saleTicket({
        businessName,
        lines: (sale.items ?? []).map((it) => ({
          qty: Number(it.quantity) || 1,
          label: it.product_name,
          unitPrice: Number(it.unit_price) || 0,
        })),
        total: Number(sale.total) || 0,
        discount: Number(sale.discount) || 0,
        paymentMethod: sale.payment_method,
        channel: sale.channel,
        width: settings.width,
        receiptConfig: rc,
      });
      const err = await tryPrint(payload);
      if (err) {
        notify(`Aviso al reimprimir: ${err}`, 'warning');
      } else {
        notify(`Ticket #${sale.sale_number} reimpreso.`, 'success');
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Error al reimprimir ticket', 'error');
    } finally {
      setPrinting(false);
    }
  }

  async function executeVoid() {
    if (!confirmVoid) return;
    setVoiding(true);
    try {
      const res = await api.sales.cancel(confirmVoid.id);
      setConfirmVoid(null);
      setSelected((prev) => (prev && prev.id === res.sale.id ? { ...prev, status: res.sale.status } : prev));
      setSales((prev) => prev.map((s) => (s.id === res.sale.id ? { ...s, status: res.sale.status } : s)));
      qc.invalidateQueries({ queryKey: ['cash'] });
      notify(`Venta #${confirmVoid.sale_number} anulada.`, 'info');
    } catch (e) {
      setConfirmVoid(null);
      notify(e instanceof Error ? e.message : 'No se pudo anular la venta', 'error');
    } finally {
      setVoiding(false);
    }
  }

  return (
    <div className="overlay" style={{ zIndex: 80 }} onClick={onClose}>
      <div className="sheet sheet--tall" onClick={(e) => e.stopPropagation()}>
        {selected ? (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <button
                type="button"
                className="back-btn"
                style={{ fontSize: 15 }}
                onClick={() => setSelected(null)}
              >
                ‹ Volver al listado
              </button>
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  padding: '3px 8px',
                  borderRadius: 999,
                  background:
                    selected.status === 'cancelled'
                      ? 'rgba(229, 62, 62, 0.2)'
                      : 'rgba(104, 211, 145, 0.16)',
                  color:
                    selected.status === 'cancelled'
                      ? 'var(--danger, #e53e3e)'
                      : 'var(--success, #68d391)',
                }}
              >
                {selected.status === 'cancelled' ? 'Anulada' : 'Completada'}
              </span>
            </div>

            <h2 className="sheet__title" style={{ marginBottom: 4 }}>
              Venta #{selected.sale_number}
            </h2>
            <p className="muted-text" style={{ marginTop: 0, marginBottom: 12 }}>
              {formatTimeAR(selected.created_at)} · {CHANNEL_LABEL[selected.channel] ?? selected.channel} ·{' '}
              {METHOD_LABEL[selected.payment_method] ?? selected.payment_method}
              {selected.user_name ? ` · ${selected.user_name}` : ''}
            </p>

            {selected.note && (
              <div
                style={{
                  background: 'var(--surface-2)',
                  border: '1px solid var(--line)',
                  borderRadius: 8,
                  padding: '8px 10px',
                  fontSize: 12,
                  color: 'var(--ocre)',
                  marginBottom: 12,
                }}
              >
                📝 {selected.note}
              </div>
            )}

            <div
              style={{
                background: 'var(--surface-2)',
                border: '1px solid var(--line)',
                borderRadius: 10,
                padding: 12,
                marginBottom: 14,
              }}
            >
              {(selected.items ?? []).map((it) => (
                <div
                  key={it.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '5px 0',
                    borderBottom: '1px solid var(--line)',
                    fontSize: 14,
                  }}
                >
                  <span>
                    {it.quantity}× {it.product_name}
                  </span>
                  <strong>{formatARS(Number(it.line_total) || Number(it.unit_price) * Number(it.quantity))}</strong>
                </div>
              ))}

              {Number(selected.discount) > 0 && (
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    paddingTop: 8,
                    fontSize: 13,
                    color: 'var(--ocre)',
                  }}
                >
                  <span>Descuento</span>
                  <span>−{formatARS(Number(selected.discount))}</span>
                </div>
              )}

              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  paddingTop: 8,
                  fontSize: 18,
                  fontWeight: 800,
                }}
              >
                <span>Total</span>
                <strong style={{ color: 'var(--ocre)' }}>{formatARS(Number(selected.total))}</strong>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <button
                type="button"
                className="t-btn t-btn--primary t-btn--block"
                disabled={printing}
                onClick={() => void handleReprint(selected)}
              >
                {printing ? 'Imprimiendo…' : '🖨️ Reimprimir ticket'}
              </button>
              {selected.status !== 'cancelled' && (
                <button
                  type="button"
                  className="t-btn method-btn t-btn--block"
                  onClick={() => setInvoiceTarget(selected)}
                >
                  🧾 Emitir Factura ARCA
                </button>
              )}
              {allowVoid && selected.status !== 'cancelled' && (
                <button
                  type="button"
                  className="t-btn method-btn--danger t-btn--block"
                  disabled={voiding}
                  onClick={() => setConfirmVoid(selected)}
                >
                  🗑 Anular venta
                </button>
              )}
              <button type="button" className="sheet__cancel" onClick={onClose}>
                Cerrar
              </button>
            </div>
          </>
        ) : (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <h2 className="sheet__title" style={{ margin: 0 }}>
                🧾 Ventas del turno
              </h2>
              <button
                type="button"
                className="t-btn"
                style={{ minHeight: 32, padding: '4px 10px', fontSize: 12 }}
                onClick={() => void loadSales()}
                disabled={loading}
              >
                ↻ Actualizar
              </button>
            </div>

            {cashSessionId && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginBottom: 10 }}>
                <button
                  type="button"
                  className="t-btn"
                  style={{
                    minHeight: 34,
                    fontSize: 12,
                    fontWeight: 700,
                    background: onlyCurrentShift ? 'var(--ocre)' : 'var(--surface-2)',
                    color: onlyCurrentShift ? '#111' : 'var(--text)',
                    border: '1px solid var(--line)',
                  }}
                  onClick={() => setOnlyCurrentShift(true)}
                >
                  Turno actual (#{cashSessionId})
                </button>
                <button
                  type="button"
                  className="t-btn"
                  style={{
                    minHeight: 34,
                    fontSize: 12,
                    fontWeight: 700,
                    background: !onlyCurrentShift ? 'var(--ocre)' : 'var(--surface-2)',
                    color: !onlyCurrentShift ? '#111' : 'var(--text)',
                    border: '1px solid var(--line)',
                  }}
                  onClick={() => setOnlyCurrentShift(false)}
                >
                  Todas las de hoy
                </button>
              </div>
            )}

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '8px 12px',
                borderRadius: 10,
                background: 'var(--surface-2)',
                border: '1px solid var(--line)',
                marginBottom: 10,
                fontSize: 13,
              }}
            >
              <span>
                {visibleSales.filter((s) => s.status !== 'cancelled').length} ventas activas
              </span>
              <strong style={{ color: 'var(--ocre)', fontSize: 16 }}>
                {formatARS(totalActive)}
              </strong>
            </div>

            {error && <p className="t-error">{error}</p>}

            {loading || loadingDetail ? (
              <p className="muted-text" style={{ textAlign: 'center', padding: 20 }}>
                Cargando ventas…
              </p>
            ) : visibleSales.length === 0 ? (
              <p className="muted-text" style={{ textAlign: 'center', padding: 20 }}>
                No hay ventas registradas en este filtro todavía.
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: '48vh', overflowY: 'auto', marginBottom: 10 }}>
                {visibleSales.map((s) => {
                  const cancelled = s.status === 'cancelled';
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => void openDetail(s.id)}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 10,
                        textAlign: 'left',
                        padding: '10px 12px',
                        borderRadius: 10,
                        border: '1px solid var(--line)',
                        background: 'var(--surface-2)',
                        color: 'var(--text)',
                        opacity: cancelled ? 0.55 : 1,
                        cursor: 'pointer',
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 14 }}>
                          #{s.sale_number} · {CHANNEL_LABEL[s.channel] ?? s.channel}
                          {cancelled && (
                            <span style={{ color: 'var(--danger, #e53e3e)', marginLeft: 6, fontSize: 11 }}>
                              (ANULADA)
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                          {formatTimeAR(s.created_at)} · {METHOD_LABEL[s.payment_method] ?? s.payment_method}
                        </div>
                      </div>
                      <strong
                        style={{
                          fontSize: 15,
                          color: cancelled ? 'var(--muted)' : 'var(--ocre)',
                          textDecoration: cancelled ? 'line-through' : undefined,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {formatARS(Number(s.total))}
                      </strong>
                    </button>
                  );
                })}
              </div>
            )}

            <button type="button" className="sheet__cancel" onClick={onClose}>
              Cerrar
            </button>
          </>
        )}
      </div>

      {confirmVoid && (
        <ConfirmModal
          title={`Anular Venta #${confirmVoid.sale_number}`}
          message={`¿Confirmás anular esta venta por ${formatARS(Number(confirmVoid.total))}? Se restaurará el stock y se descontará de la caja.`}
          confirmLabel="Sí, anular venta"
          danger
          busy={voiding}
          onConfirm={() => void executeVoid()}
          onCancel={() => setConfirmVoid(null)}
        />
      )}

      {invoiceTarget && (
        <InvoiceModal
          saleId={invoiceTarget.id}
          saleNumber={invoiceTarget.sale_number}
          total={Number(invoiceTarget.total) || 0}
          discount={Number(invoiceTarget.discount) || 0}
          paymentMethod={invoiceTarget.payment_method}
          channel={invoiceTarget.channel}
          lines={(invoiceTarget.items ?? []).map((it) => ({
            qty: Number(it.quantity) || 1,
            label: it.product_name,
            unitPrice: Number(it.unit_price) || 0,
          }))}
          onClose={() => setInvoiceTarget(null)}
        />
      )}
    </div>
  );
}
