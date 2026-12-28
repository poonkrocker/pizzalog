import { useEffect, useMemo, useRef, useState } from 'react';
import { formatARS, type Order, type OrderStatus } from '@pizzalog/shared';
import { useApi } from '@/lib/auth';
import { useBusiness } from '@/lib/business';
import { formatTimeAR, minutesSinceSafe } from '@/lib/datetime';
import { useOnline } from '@/lib/network';
import { playAlertTone } from '@/lib/sound';
import { useCurrentCashSession } from '@/modules/cash/hooks';
import { PaymentSheet, type PaymentConfirmPayload } from '@/modules/sale/PaymentSheet';
import { useCatalog } from '@/modules/sale/hooks';
import { dispatchComandas, getPrinterSettings, isNative, tryPrint } from '@/print/printer';
import { saleTicket, type ReceiptConfigInput } from '@/print/tickets';
import { ConfirmModal, useToast } from '@/ui/Feedback';
import {
  useAssignDriver,
  useCancelOrder,
  useCompleteOrder,
  useDrivers,
  useOrders,
  useUpdateOrderStatus,
} from './hooks';

const STATUS_META: Record<OrderStatus, { label: string; color: string; bg: string }> = {
  received: { label: 'Nuevo', color: '#111', bg: 'var(--ocre)' },
  confirmed: { label: 'Confirmado', color: '#fff', bg: '#2b6cb0' },
  preparing: { label: 'En cocina', color: '#fff', bg: '#c05621' },
  on_the_way: { label: 'En camino', color: '#fff', bg: '#6b46c1' },
  delivered: { label: 'Entregado', color: 'var(--success)', bg: 'rgba(108, 192, 112, 0.18)' },
  cancelled: { label: 'Cancelado', color: '#f0a59b', bg: 'rgba(229, 62, 62, 0.2)' },
};

const CHANNEL_BADGE: Record<string, string> = {
  web: '🌐 Web',
  whatsapp: '💬 WhatsApp',
  delivery: '🛵 Delivery',
  takeaway: '🛍️ Llevar',
  phone: '📞 Teléfono',
  pedidosya: '🟠 PedidosYa',
  rappi: '🟠 Rappi',
  counter: '🏪 Mostrador',
};

const CHANNEL_PRINT_LABEL: Record<string, string> = {
  web: 'WEB',
  whatsapp: 'WHATSAPP',
  delivery: 'DELIVERY',
  takeaway: 'LLEVAR',
  phone: 'TELEFONO',
  pedidosya: 'PEDIDOSYA',
  rappi: 'RAPPI',
  counter: 'MOSTRADOR',
};

const PAYMENT_METHOD_META: Record<string, { label: string; printLabel: string; icon: string }> = {
  cash: { label: 'Efectivo', printLabel: 'Efectivo', icon: '💵' },
  transfer: { label: 'Transferencia', printLabel: 'Transferencia', icon: '🏦' },
  mp: { label: 'Mercado Pago', printLabel: 'Mercado Pago', icon: '📱' },
  card: { label: 'Tarjeta', printLabel: 'Tarjeta', icon: '💳' },
  other: { label: 'Otro medio', printLabel: 'Otro', icon: '🧾' },
};

function resolveOrderPaymentKey(raw?: string | null): string | null {
  if (!raw || !raw.trim()) return null;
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
  return null;
}

type FilterTab = 'active' | 'received' | 'preparing' | 'on_the_way' | 'history';

function cleanPhoneForWa(phone?: string | null): string {
  return (phone ?? '').replace(/[^\d]/g, '');
}

export function OrdersPage() {
  const online = useOnline();
  const api = useApi();
  const { business, businessName } = useBusiness();
  const { notify } = useToast();
  const ordersQuery = useOrders();
  const driversQuery = useDrivers();
  const catalog = useCatalog();
  const cashQuery = useCurrentCashSession();

  const updateStatus = useUpdateOrderStatus();
  const assignDriver = useAssignDriver();
  const completeOrder = useCompleteOrder();
  const cancelOrder = useCancelOrder();

  const [tab, setTab] = useState<FilterTab>('active');
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [orderDetails, setOrderDetails] = useState<Record<number, Order>>({});
  const [payingOrder, setPayingOrder] = useState<Order | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Order | null>(null);
  const [error, setError] = useState<string | null>(null);

  const prevReceivedIdsRef = useRef<Set<number> | null>(null);

  const allOrders = ordersQuery.data ?? [];
  const drivers = (driversQuery.data ?? []).filter((d) => d.is_active !== 0);
  const categories = catalog.data?.categories ?? [];
  const isCashOpen = cashQuery.isLoading ? true : cashQuery.data !== null && cashQuery.data !== undefined;

  // Alerta sonora cuando entra un pedido nuevo (status === 'received')
  useEffect(() => {
    const receivedIds = new Set(allOrders.filter((o) => o.status === 'received').map((o) => o.id));
    if (prevReceivedIdsRef.current !== null && soundEnabled) {
      for (const id of receivedIds) {
        if (!prevReceivedIdsRef.current.has(id)) {
          playAlertTone('order');
          notify('🔔 ¡Ingresó un pedido nuevo!', 'info');
          break;
        }
      }
    }
    prevReceivedIdsRef.current = receivedIds;
  }, [allOrders, soundEnabled, notify]);

  const counts = useMemo(() => {
    let active = 0;
    let received = 0;
    let preparing = 0;
    let onTheWay = 0;
    for (const o of allOrders) {
      if (o.status === 'received') {
        received++;
        active++;
      } else if (o.status === 'confirmed' || o.status === 'preparing') {
        preparing++;
        active++;
      } else if (o.status === 'on_the_way') {
        onTheWay++;
        active++;
      }
    }
    return { active, received, preparing, onTheWay };
  }, [allOrders]);

  const filtered = useMemo(() => {
    return allOrders.filter((o) => {
      if (tab === 'active') return o.status !== 'delivered' && o.status !== 'cancelled';
      if (tab === 'received') return o.status === 'received';
      if (tab === 'preparing') return o.status === 'confirmed' || o.status === 'preparing';
      if (tab === 'on_the_way') return o.status === 'on_the_way';
      return o.status === 'delivered' || o.status === 'cancelled';
    });
  }, [allOrders, tab]);

  async function ensureOrderDetail(order: Order): Promise<Order> {
    if (order.items && order.items.length > 0) return order;
    if (orderDetails[order.id]?.items) return orderDetails[order.id]!;
    const res = await api.orders.get(order.id);
    setOrderDetails((prev) => ({ ...prev, [order.id]: res.order }));
    return res.order;
  }

  async function toggleExpand(order: Order) {
    if (expandedId === order.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(order.id);
    try {
      await ensureOrderDetail(order);
    } catch {
      /* ignore */
    }
  }

  async function printOrderComanda(order: Order, isReprint = false) {
    try {
      const full = await ensureOrderDetail(order);
      const items = full.items ?? [];
      if (items.length === 0) return;
      const chLabel = CHANNEL_PRINT_LABEL[full.channel] ?? 'PEDIDO';
      const payKey = resolveOrderPaymentKey(full.payment_method);
      const payMeta = payKey ? PAYMENT_METHOD_META[payKey] : null;
      const accountInfo = [
        full.customer_name,
        full.address,
        full.customer_phone ? `Tel: ${full.customer_phone}` : null,
        payMeta ? `Pago: ${payMeta.printLabel}` : null,
        full.notes ? `Nota: ${full.notes}` : null,
      ]
        .filter(Boolean)
        .join(' · ');

      const res = await dispatchComandas({
        place: `${chLabel} #${full.order_number ?? full.id}`,
        account: accountInfo || undefined,
        isReprint,
        lines: items.map((it) => {
          const p = catalog.data?.products?.find((prod) => prod.id === it.product_id);
          return {
            qty: Number(it.quantity) || 1,
            label: it.product_name,
            note: it.notes ?? undefined,
            categoryId: p ? p.category_id : null,
            categoryName: p?.category_id ? categories.find((c) => c.id === p.category_id)?.name : undefined,
          };
        }),
      });
      if (res.error) notify(`Aviso comanda: ${res.error}`, 'warning');
      else notify('Comanda enviada a impresora.', 'success');
    } catch (e) {
      notify(e instanceof Error ? e.message : 'No se pudo imprimir la comanda', 'error');
    }
  }

  async function handleAdvance(order: Order, next: OrderStatus) {
    setError(null);
    try {
      const res = await updateStatus.mutateAsync({ id: order.id, status: next });
      setOrderDetails((prev) => ({ ...prev, [order.id]: res.order }));
      notify(`Pedido #${order.order_number ?? order.id} → ${STATUS_META[next].label}`, 'success');
      if (order.status === 'received' && (next === 'confirmed' || next === 'preparing')) {
        const settings = await getPrinterSettings();
        const paperMode = settings.useDigitalKds === false || business?.use_digital_kds === 0;
        if (settings.autoComanda || paperMode) {
          void printOrderComanda(res.order, false);
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'No se pudo actualizar el pedido';
      setError(msg);
      notify(msg, 'error');
    }
  }

  async function handleAssignDriver(orderId: number, driverId: number | null) {
    try {
      const res = await assignDriver.mutateAsync({ id: orderId, driverId });
      setOrderDetails((prev) => ({ ...prev, [orderId]: res.order }));
      notify(driverId ? 'Cadete asignado.' : 'Cadete quitado.', 'success');
    } catch (e) {
      notify(e instanceof Error ? e.message : 'No se pudo asignar el cadete', 'error');
    }
  }

  async function handleCompletePayment(payload: PaymentConfirmPayload) {
    if (!payingOrder) return;
    setError(null);
    try {
      const full = await ensureOrderDetail(payingOrder);
      const res = await completeOrder.mutateAsync({
        id: payingOrder.id,
        paymentMethod: payload.payment_method,
      });
      setOrderDetails((prev) => ({ ...prev, [payingOrder.id]: res.order }));
      setPayingOrder(null);
      notify(`Pedido #${full.order_number ?? full.id} cobrado y entregado.`, 'success');

      const settings = await getPrinterSettings();
      const rc: ReceiptConfigInput | undefined =
        settings.receiptConfig ?? business?.receipt_config ?? undefined;
      const lines = (full.items ?? []).map((it) => ({
        qty: Number(it.quantity) || 1,
        label: it.product_name,
        unitPrice: Number(it.unit_price) || 0,
        note: it.notes ?? undefined,
      }));
      if (Number(full.delivery_fee) > 0) {
        lines.push({ qty: 1, label: 'Envío', unitPrice: Number(full.delivery_fee), note: undefined });
      }
      const ticket = saleTicket({
        businessName,
        lines,
        total: payload.finalTotal,
        cashReceived: payload.cashReceived,
        changeAmount: payload.changeAmount,
        paymentMethod: payload.payment_method,
        channel: full.channel,
        width: settings.width,
        receiptConfig: rc,
        customer: {
          name: full.customer_name ?? undefined,
          phone: full.customer_phone ?? undefined,
          address: full.address ?? undefined,
        },
      });
      if (settings.autoTicket && isNative()) {
        void tryPrint(ticket);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo completar el pedido');
    }
  }

  async function executeCancel() {
    if (!cancelTarget) return;
    try {
      await cancelOrder.mutateAsync(cancelTarget.id);
      setCancelTarget(null);
      notify('Pedido cancelado.', 'info');
    } catch (e) {
      setCancelTarget(null);
      notify(e instanceof Error ? e.message : 'No se pudo cancelar el pedido', 'error');
    }
  }

  if (!online) return <div className="boot">La bandeja de pedidos necesita conexión.</div>;
  if (ordersQuery.isLoading) return <div className="boot">Cargando pedidos…</div>;

  return (
    <div style={{ padding: '14px 16px', maxWidth: 960, margin: '0 auto', overflowY: 'auto' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
          marginBottom: 12,
          flexWrap: 'wrap',
        }}
      >
        <div className="retro-page-heading" style={{ margin: 0 }}>
          <img src="/category-icons/channel-delivery.svg" alt="" className="retro-page-heading__icon" />
          <h1>Pedidos & Delivery</h1>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className="t-btn"
            style={{
              minHeight: 34,
              padding: '4px 10px',
              fontSize: 12,
              fontWeight: 700,
              background: soundEnabled ? 'rgba(253, 183, 64, 0.16)' : 'var(--surface-2)',
              border: `1px solid ${soundEnabled ? 'var(--ocre)' : 'var(--line)'}`,
              color: soundEnabled ? 'var(--ocre)' : 'var(--muted)',
            }}
            onClick={() => {
              const next = !soundEnabled;
              setSoundEnabled(next);
              if (next) playAlertTone('order');
            }}
          >
            {soundEnabled ? '🔔 Sonido ON' : '🔕 Sonido OFF'}
          </button>
          <button
            type="button"
            className="t-btn"
            style={{ minHeight: 34, padding: '4px 10px', fontSize: 12 }}
            onClick={() => void ordersQuery.refetch()}
          >
            ↻ Actualizar
          </button>
        </div>
      </div>

      {/* Tabs de estado */}
      <div className="cat-tabs" style={{ marginBottom: 14 }}>
        {[
          { id: 'active' as const, label: `Activos (${counts.active})` },
          { id: 'received' as const, label: `Nuevos (${counts.received})` },
          { id: 'preparing' as const, label: `Cocina (${counts.preparing})` },
          { id: 'on_the_way' as const, label: `En camino (${counts.onTheWay})` },
          { id: 'history' as const, label: 'Finalizados' },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            className={`cat-tab${tab === t.id ? ' cat-tab--active' : ''}`}
            onClick={() => setTab(t.id)}
          >
            <span className="cat-tab__label">{t.label}</span>
          </button>
        ))}
      </div>

      {error && <p className="t-error">{error}</p>}

      {filtered.length === 0 ? (
        <div
          style={{
            padding: '28px 16px',
            textAlign: 'center',
            color: 'var(--muted)',
            background: 'var(--surface)',
            border: '1px dashed var(--line)',
            borderRadius: 14,
          }}
        >
          No hay pedidos en esta vista.
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(310px, 1fr))', gap: 12 }}>
          {filtered.map((raw) => {
            const o = orderDetails[raw.id] ? { ...raw, items: orderDetails[raw.id]!.items } : raw;
            const st = STATUS_META[o.status] ?? STATUS_META.received;
            const isFinal = o.status === 'delivered' || o.status === 'cancelled';
            const isExpanded = expandedId === o.id;
            const mins = minutesSinceSafe(o.created_at);
            const waPhone = cleanPhoneForWa(o.customer_phone);

            return (
              <div
                key={o.id}
                style={{
                  background: 'var(--surface)',
                  border: o.status === 'received' ? '2px solid var(--ocre)' : '1px solid var(--line)',
                  borderRadius: 14,
                  padding: 14,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 17 }}>#{o.order_number ?? o.id}</strong>
                      <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                        {CHANNEL_BADGE[o.channel] ?? o.channel}
                      </span>
                      <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                        · {formatTimeAR(o.created_at)} ({mins}′)
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                      <span style={{ fontSize: 15, fontWeight: 700 }}>
                        {o.customer_name || 'Sin nombre'}
                      </span>
                      {(() => {
                        const pk = resolveOrderPaymentKey(o.payment_method);
                        const pm = pk ? PAYMENT_METHOD_META[pk] : null;
                        if (!pm) return null;
                        return (
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 700,
                              padding: '2px 7px',
                              borderRadius: 999,
                              background: 'var(--surface-2)',
                              border: '1px solid var(--line)',
                              color: 'var(--cream)',
                            }}
                          >
                            {pm.icon} {pm.label}
                          </span>
                        );
                      })()}
                    </div>
                  </div>
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 800,
                      padding: '3px 8px',
                      borderRadius: 999,
                      background: st.bg,
                      color: st.color,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {st.label}
                  </span>
                </div>

                {(o.address || o.customer_phone || o.notes) && (
                  <div style={{ fontSize: 13, color: 'var(--text)', display: 'flex', flexDirection: 'column', gap: 3 }}>
                    {o.address && <div>📍 {o.address}</div>}
                    {o.customer_phone && <div>📞 {o.customer_phone}</div>}
                    {o.notes && <div style={{ color: 'var(--ocre)' }}>📝 {o.notes}</div>}
                  </div>
                )}

                {/* Accesos rápidos de contacto / mapa */}
                {(waPhone || o.address) && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {waPhone && (
                      <>
                        <a
                          href={`tel:${waPhone}`}
                          className="t-btn"
                          style={{ minHeight: 30, padding: '3px 8px', fontSize: 11, textDecoration: 'none' }}
                        >
                          📞 Llamar
                        </a>
                        <a
                          href={`https://wa.me/${waPhone}`}
                          target="_blank"
                          rel="noreferrer"
                          className="t-btn"
                          style={{ minHeight: 30, padding: '3px 8px', fontSize: 11, textDecoration: 'none' }}
                        >
                          💬 WhatsApp
                        </a>
                      </>
                    )}
                    {o.address && (
                      <a
                        href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(o.address)}`}
                        target="_blank"
                        rel="noreferrer"
                        className="t-btn"
                        style={{ minHeight: 30, padding: '3px 8px', fontSize: 11, textDecoration: 'none' }}
                      >
                        🗺️ Mapa
                      </a>
                    )}
                  </div>
                )}

                {/* Detalle desplegable de ítems */}
                <button
                  type="button"
                  onClick={() => void toggleExpand(o)}
                  style={{
                    background: 'var(--surface-2)',
                    border: '1px solid var(--line)',
                    borderRadius: 8,
                    padding: '6px 10px',
                    color: 'var(--text)',
                    fontSize: 12,
                    fontWeight: 600,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <span>{isExpanded ? 'Ocultar productos' : 'Ver productos del pedido'}</span>
                  <strong style={{ color: 'var(--ocre)', fontSize: 15 }}>
                    {formatARS(o.total)}
                  </strong>
                </button>

                {isExpanded && (
                  <div
                    style={{
                      background: 'var(--surface-2)',
                      borderRadius: 8,
                      padding: '8px 10px',
                      fontSize: 13,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    {(o.items ?? []).length === 0 ? (
                      <span className="muted-text">Cargando detalle…</span>
                    ) : (
                      (o.items ?? []).map((it) => (
                        <div key={it.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                          <span>
                            {it.quantity}× {it.product_name}
                            {it.notes ? <em style={{ color: 'var(--ocre)' }}> ({it.notes})</em> : null}
                          </span>
                          <span>{formatARS(it.line_total)}</span>
                        </div>
                      ))
                    )}
                    {Number(o.delivery_fee) > 0 && (
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          color: 'var(--muted)',
                          borderTop: '1px solid var(--line)',
                          paddingTop: 4,
                          marginTop: 2,
                        }}
                      >
                        <span>Envío</span>
                        <span>{formatARS(o.delivery_fee)}</span>
                      </div>
                    )}
                  </div>
                )}

                {/* Selector de cadete */}
                {!isFinal && drivers.length > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 12, color: 'var(--muted)', whiteSpace: 'nowrap' }}>🛵 Cadete:</span>
                    <select
                      className="t-input"
                      style={{ minHeight: 34, fontSize: 13, flex: 1 }}
                      value={o.delivery_driver_id ?? ''}
                      onChange={(e) =>
                        void handleAssignDriver(o.id, e.target.value ? Number(e.target.value) : null)
                      }
                    >
                      <option value="">Sin asignar</option>
                      {drivers.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Acciones principales */}
                {!isFinal && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {o.status === 'received' && (
                      <button
                        type="button"
                        className="t-btn t-btn--primary t-btn--block"
                        disabled={updateStatus.isPending}
                        onClick={() => void handleAdvance(o, 'confirmed')}
                      >
                        ✓ Aceptar y marchar a cocina
                      </button>
                    )}
                    {o.status === 'confirmed' && (
                      <button
                        type="button"
                        className="t-btn t-btn--primary t-btn--block"
                        disabled={updateStatus.isPending}
                        onClick={() => void handleAdvance(o, 'preparing')}
                      >
                        🔥 Marcar en preparación
                      </button>
                    )}
                    {o.status === 'preparing' && (
                      <button
                        type="button"
                        className="t-btn t-btn--primary t-btn--block"
                        disabled={updateStatus.isPending}
                        onClick={() => void handleAdvance(o, 'on_the_way')}
                      >
                        🛵 Enviar con cadete
                      </button>
                    )}

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr auto auto', gap: 6 }}>
                      <button
                        type="button"
                        className={`t-btn ${o.status === 'on_the_way' ? 't-btn--primary' : 'method-btn'}`}
                        onClick={() => {
                          setError(null);
                          setPayingOrder(o);
                        }}
                      >
                        💵 Cobrar y entregar
                      </button>
                      <button
                        type="button"
                        className="t-btn method-btn"
                        onClick={() => void printOrderComanda(o, true)}
                        title="Imprimir comanda"
                      >
                        🖨️
                      </button>
                      <button
                        type="button"
                        className="t-btn method-btn--danger"
                        onClick={() => setCancelTarget(o)}
                        title="Cancelar pedido"
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {payingOrder && (
        <PaymentSheet
          title={`Cobrar Pedido #${payingOrder.order_number ?? payingOrder.id}`}
          baseTotal={payingOrder.total}
          defaultPaymentMethod={payingOrder.payment_method}
          isCashOpen={isCashOpen}
          online={online}
          saving={completeOrder.isPending}
          error={error}
          onConfirm={handleCompletePayment}
          onClose={() => !completeOrder.isPending && setPayingOrder(null)}
        />
      )}

      {cancelTarget && (
        <ConfirmModal
          title={`Cancelar Pedido #${cancelTarget.order_number ?? cancelTarget.id}`}
          message="¿Confirmás cancelar este pedido? No generará venta ni descontará stock."
          confirmLabel="Sí, cancelar pedido"
          danger
          busy={cancelOrder.isPending}
          onConfirm={() => void executeCancel()}
          onCancel={() => setCancelTarget(null)}
        />
      )}
    </div>
  );
}
