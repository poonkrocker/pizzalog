import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  formatARS,
  uuid,
  type Customer,
  type FloorTable,
  type PosOrderChannel,
  type Product,
  type SaleInput,
} from '@pizzalog/shared';
import { useApi, useAuth } from '@/lib/auth';
import { useBusiness } from '@/lib/business';
import { useOnline } from '@/lib/network';
import { canAccessCash, canCheckout } from '@/lib/permissions';
import {
  resolveInitialChannel,
  toUiChannel,
  usePosConfig,
  type UiOrderChannel,
} from '@/lib/posConfig';
import { useCurrentCashSession } from '@/modules/cash/hooks';
import { ShiftSalesModal } from '@/modules/cash/ShiftSalesModal';
import { useCreateOrder } from '@/modules/orders/hooks';
import { LineEditorModal } from '@/modules/order/LineEditorModal';
import { OrderComposer } from '@/modules/order/OrderComposer';
import { partitionCatalog } from '@/modules/order/catalogUtils';
import {
  useAddRound,
  useFloor,
  useOpenSession,
  useOpenSessions,
} from '@/modules/salon/hooks';
import {
  dispatchComandas,
  getPrinterSettings,
  isNative,
  openCashDrawer,
  tryPrint,
  type DispatchComandasInput,
} from '@/print/printer';
import { rasterizeLogoForEscPos } from '@/print/rasterLogo';
import { saleTicket, type ReceiptConfigInput, type TicketLine } from '@/print/tickets';
import { InvoiceModal } from '@/modules/fiscal/InvoiceModal';
import { Cart } from './Cart';
import { PaymentSheet, type PaymentConfirmPayload } from './PaymentSheet';
import { SendToAccountSheet } from './SendToAccountSheet';
import { useCatalog, useCheckout, type CartLine } from './hooks';

const CHANNEL_META: Record<
  UiOrderChannel,
  { posKey: PosOrderChannel; icon: string; emoji: string; label: string; subtitle: string }
> = {
  here: {
    posKey: 'salon',
    icon: '/category-icons/channel-table.svg',
    emoji: '🍽️',
    label: 'Salón',
    subtitle: 'Mesa o barra · enviar comanda a cocina',
  },
  takeaway: {
    posKey: 'takeaway',
    icon: '/category-icons/channel-takeaway.svg',
    emoji: '🛍️',
    label: 'Take Away',
    subtitle: 'Retiro por mostrador',
  },
  delivery: {
    posKey: 'delivery',
    icon: '/category-icons/channel-delivery.svg',
    emoji: '🛵',
    label: 'Delivery',
    subtitle: 'Envío a domicilio con datos de entrega',
  },
};

export function SalePage() {
  const api = useApi();
  const catalog = useCatalog();
  const checkout = useCheckout();
  const createOrderMut = useCreateOrder();
  const online = useOnline();
  const { user } = useAuth();
  const { business, businessName } = useBusiness();
  const { config: posConfig, lastChannel, loaded: posConfigLoaded, rememberChannel } = usePosConfig();
  const cashQuery = useCurrentCashSession();
  const floorQuery = useFloor();
  const openSessionsQuery = useOpenSessions();
  const openSessionMut = useOpenSession();
  const addRoundMut = useAddRound();

  const isCashOpen = cashQuery.isLoading ? true : cashQuery.data !== null && cashQuery.data !== undefined;
  const allowCheckout = canCheckout(user?.role, posConfig.waiter_can_checkout);
  const allowShiftHistory = canAccessCash(user?.role);

  const allProducts = catalog.data?.products ?? [];
  const allCategories = catalog.data?.categories ?? [];

  const { extraProducts, categories, products } = useMemo(
    () => partitionCatalog(allProducts, allCategories, false),
    [allProducts, allCategories],
  );

  // Canal de pedido (null solo si default_channel === 'ask_first' antes de elegir)
  const initializedChannelRef = useRef(false);
  const [channel, setChannel] = useState<UiOrderChannel | null>(null);

  useEffect(() => {
    if (!posConfigLoaded || initializedChannelRef.current) return;
    initializedChannelRef.current = true;
    setChannel(resolveInitialChannel(posConfig, lastChannel, online));
  }, [posConfigLoaded, posConfig, lastChannel, online]);

  // Si se corta internet estando en Salón, migrar a Take Away (o primer canal offline habilitado)
  useEffect(() => {
    if (!online && channel === 'here') {
      const fallback = posConfig.enabled_channels.find((c) => c !== 'salon') ?? 'takeaway';
      setChannel(toUiChannel(fallback));
    }
  }, [online, channel, posConfig.enabled_channels]);

  const enabledUiChannels = useMemo<UiOrderChannel[]>(() => {
    const list = posConfig.enabled_channels.map(toUiChannel);
    return list.length > 0 ? list : ['takeaway'];
  }, [posConfig.enabled_channels]);

  function selectChannel(ch: UiOrderChannel) {
    setChannel(ch);
    void rememberChannel(ch);
  }

  // Contexto rápido por canal
  const [selectedTableId, setSelectedTableId] = useState<number | null>(null);
  const [takeawayCustomer, setTakeawayCustomer] = useState('');
  const [deliveryName, setDeliveryName] = useState('');
  const [deliveryPhone, setDeliveryPhone] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [deliveryNote, setDeliveryNote] = useState('');
  const [deliveryFee, setDeliveryFee] = useState('');
  const [deliveryFormOpen, setDeliveryFormOpen] = useState(true);
  const [customerSuggestions, setCustomerSuggestions] = useState<Customer[]>([]);

  // Autocompletado de clientes por teléfono/nombre en Delivery
  useEffect(() => {
    if (channel !== 'delivery' || !online) {
      setCustomerSuggestions([]);
      return;
    }
    const q = (deliveryPhone.trim() || deliveryName.trim());
    if (q.length < 3) {
      setCustomerSuggestions([]);
      return;
    }
    const timer = setTimeout(() => {
      void api.customers
        .list(q)
        .then((res) => setCustomerSuggestions((res.customers ?? []).slice(0, 4)))
        .catch(() => setCustomerSuggestions([]));
    }, 280);
    return () => clearTimeout(timer);
  }, [channel, online, deliveryPhone, deliveryName, api]);

  // Carrito y modales
  const [cart, setCart] = useState<CartLine[]>([]);
  const [globalDiscount, setGlobalDiscount] = useState<number>(0);
  const [editingLineKey, setEditingLineKey] = useState<string | null>(null);
  const [toAccount, setToAccount] = useState(false);
  const [paying, setPaying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [shiftSalesOpen, setShiftSalesOpen] = useState(false);
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [result, setResult] = useState<{
    kind: 'online' | 'queued' | 'round';
    detail?: string;
    saleNumber?: number;
    saleId?: number;
    total?: number;
    discount?: number;
    paymentMethod?: string;
    channel?: string;
    ticketLines?: TicketLine[];
    changeAmount?: number;
    withoutCash?: boolean;
  } | null>(null);
  const [lastPrint, setLastPrint] = useState<string | null>(null);
  const [lastComanda, setLastComanda] = useState<DispatchComandasInput | null>(null);
  const [printMsg, setPrintMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const flatTables = useMemo<FloorTable[]>(
    () => (floorQuery.data ?? []).flatMap((a) => a.tables),
    [floorQuery.data],
  );
  const selectedTable = useMemo(
    () => flatTables.find((t) => t.id === selectedTableId) ?? null,
    [flatTables, selectedTableId],
  );

  const subtotal = useMemo(
    () => cart.reduce((sum, l) => sum + l.unitPrice * l.quantity, 0),
    [cart],
  );

  const total = useMemo(
    () => Math.max(0, subtotal - globalDiscount),
    [subtotal, globalDiscount],
  );

  const editingLine = useMemo(
    () => cart.find((l) => l.key === editingLineKey) ?? null,
    [cart, editingLineKey],
  );

  function addLine(line: CartLine) {
    setCart((prev) => {
      const found = prev.find((l) => l.key === line.key);
      if (found) {
        return prev.map((l) => (l.key === line.key ? { ...l, quantity: l.quantity + 1 } : l));
      }
      return [...prev, line];
    });
  }

  function setLineDiscount(key: string, pct: number, fixedAmount?: number) {
    setCart((prev) =>
      prev.map((l) => {
        if (l.key !== key) return l;
        const orig = l.originalPrice ?? l.unitPrice;
        const cleanLabel = l.label.replace(/ \(-(?:\d+(?:\.\d+)?%|\$[\d.,]+)\)$/, '');
        if (fixedAmount !== undefined && fixedAmount > 0) {
          const amt = Math.min(orig, fixedAmount);
          const discountedPrice = Math.max(0, Math.round(orig - amt));
          const computedPct = orig > 0 ? Math.round((amt / orig) * 100) : 0;
          return {
            ...l,
            originalPrice: orig,
            unitPrice: discountedPrice,
            discountPct: computedPct,
            label: `${cleanLabel} (-$${amt.toLocaleString('es-AR')})`,
          };
        }
        if (pct <= 0) {
          return {
            ...l,
            unitPrice: orig,
            originalPrice: undefined,
            discountPct: undefined,
            label: cleanLabel,
          };
        }
        const discountedPrice = Math.round(orig * (1 - pct / 100));
        return {
          ...l,
          originalPrice: orig,
          unitPrice: discountedPrice,
          discountPct: pct,
          label: `${cleanLabel} (-${pct}%)`,
        };
      }),
    );
  }

  function setLineNote(key: string, note: string) {
    setCart((prev) =>
      prev.map((l) => (l.key === key ? { ...l, note: note || undefined } : l)),
    );
  }

  function attachExtraToLine(lineKey: string, extra: Product) {
    setCart((prev) =>
      prev.map((l) => {
        if (l.key !== lineKey) return l;
        return {
          ...l,
          key: `${l.key}-ex${extra.id}-${uuid().slice(0, 4)}`,
          unitPrice: (Number(l.unitPrice) || 0) + (Number(extra.price) || 0),
          label: `${l.label} (+ ${extra.name})`,
        };
      }),
    );
  }

  function inc(key: string) {
    setCart((p) => p.map((l) => (l.key === key ? { ...l, quantity: l.quantity + 1 } : l)));
  }

  function dec(key: string) {
    setCart((p) =>
      p.map((l) => (l.key === key ? { ...l, quantity: l.quantity - 1 } : l)).filter((l) => l.quantity > 0),
    );
  }

  function removeLine(key: string) {
    setCart((p) => p.filter((l) => l.key !== key));
  }

  function clearCart() {
    setCart([]);
    setGlobalDiscount(0);
    setTakeawayCustomer('');
    setDeliveryName('');
    setDeliveryPhone('');
    setDeliveryAddress('');
    setDeliveryNote('');
    setDeliveryFee('');
    setCustomerSuggestions([]);
    setSelectedTableId(null);
  }

  async function handleCreateDeliveryOrder() {
    if (cart.length === 0) return;
    setSaving(true);
    setError(null);
    const snapshotLines = [...cart];
    const fee = Math.max(0, parseFloat(deliveryFee) || 0);
    try {
      const res = await createOrderMut.mutateAsync({
        channel: 'delivery',
        customer_name: deliveryName.trim() || null,
        customer_phone: deliveryPhone.trim() || null,
        address: deliveryAddress.trim() || null,
        delivery_fee: fee,
        notes: deliveryNote.trim() || null,
        send_to_kitchen: true,
        items: snapshotLines.map((l) => ({
          product_id: l.product.id,
          quantity: l.quantity,
          unit_price: l.unitPrice,
          notes: l.note,
        })),
      });

      const ord = res.order;
      const placeLabel = `DELIVERY #${ord.order_number ?? ord.id}`;
      const accountName = [ord.customer_name, ord.address].filter(Boolean).join(' · ') || placeLabel;
      const comandaInput: DispatchComandasInput = {
        place: placeLabel,
        account: accountName,
        lines: snapshotLines.map((l) => ({
          qty: l.quantity,
          label: l.label,
          note: l.note,
          categoryId: l.product.category_id,
          categoryName: categories.find((c) => c.id === l.product.category_id)?.name,
        })),
      };
      setLastPrint(null);
      setLastComanda(comandaInput);
      setPrintMsg(null);
      clearCart();
      setResult({
        kind: 'round',
        detail: `${placeLabel}${ord.customer_name ? ` · ${ord.customer_name}` : ''} (en Bandeja de Pedidos)`,
        withoutCash: !isCashOpen,
      });
      void getPrinterSettings().then((settings) => {
        const paperMode = settings.useDigitalKds === false || business?.use_digital_kds === 0;
        if (settings.autoComanda || paperMode) {
          void dispatchComandas(comandaInput).then((r) => {
            if (r.error) setPrintMsg(r.error);
          });
        }
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo crear el pedido de delivery');
    } finally {
      setSaving(false);
    }
  }

  function buildOrderContextNote(): string | undefined {
    if (channel === 'takeaway') {
      const c = takeawayCustomer.trim();
      return c ? `Retira: ${c}` : undefined;
    }
    if (channel === 'delivery') {
      const parts = [
        deliveryName.trim() ? `Cliente: ${deliveryName.trim()}` : '',
        deliveryPhone.trim() ? `Tel: ${deliveryPhone.trim()}` : '',
        deliveryAddress.trim() ? `Dir: ${deliveryAddress.trim()}` : '',
        deliveryNote.trim() ? `Nota: ${deliveryNote.trim()}` : '',
      ].filter(Boolean);
      return parts.length > 0 ? parts.join(' · ') : undefined;
    }
    return undefined;
  }

  function buildCustomerInfo(): { name?: string; phone?: string; address?: string } | undefined {
    if (channel === 'takeaway' && takeawayCustomer.trim()) {
      return { name: takeawayCustomer.trim() };
    }
    if (
      channel === 'delivery' &&
      (deliveryName.trim() || deliveryPhone.trim() || deliveryAddress.trim())
    ) {
      return {
        name: deliveryName.trim() || undefined,
        phone: deliveryPhone.trim() || undefined,
        address: deliveryAddress.trim() || undefined,
      };
    }
    return undefined;
  }

  async function handleQuickSendToSelectedTable() {
    if (!selectedTable || cart.length === 0) {
      setToAccount(true);
      return;
    }
    // Si es una barra o tiene varias cuentas abiertas, usar el sheet completo para elegir cuenta
    const tableSessions = (openSessionsQuery.data ?? []).filter((s) =>
      (s.table_ids ?? []).includes(selectedTable.id),
    );
    if (selectedTable.kind === 'bar' || tableSessions.length > 1 || globalDiscount > 0) {
      setToAccount(true);
      return;
    }

    setSaving(true);
    setError(null);
    const snapshotLines = [...cart];
    try {
      let targetSessionId: number;
      const single = tableSessions[0];
      if (single) {
        targetSessionId = single.id;
      } else {
        const opened = await openSessionMut.mutateAsync({ tableIds: [selectedTable.id] });
        targetSessionId = opened.session.id;
      }
      await addRoundMut.mutateAsync({
        sessionId: targetSessionId,
        items: snapshotLines.map((l) => ({
          product_id: l.product.id,
          qty: l.quantity,
          ...(l.variant ? { variant_id: l.variant.id } : {}),
          unit_price: l.unitPrice,
          name: l.label,
          ...(l.discountPct && l.discountPct > 0 ? { discount_pct: l.discountPct } : {}),
          ...(l.note ? { note: l.note } : {}),
        })),
      });

      const placeLabel = `Mesa ${selectedTable.label}`;
      const accountName = single?.label || placeLabel;
      const comandaInput: DispatchComandasInput = {
        place: placeLabel,
        account: accountName,
        lines: snapshotLines.map((l) => ({
          qty: l.quantity,
          label: l.label,
          note: l.note,
          categoryId: l.product.category_id,
          categoryName: categories.find((c) => c.id === l.product.category_id)?.name,
        })),
      };
      setLastPrint(null);
      setLastComanda(comandaInput);
      setPrintMsg(null);
      clearCart();
      setResult({ kind: 'round', detail: accountName, withoutCash: !isCashOpen });
      void getPrinterSettings().then((settings) => {
        if (settings.autoComanda) {
          void dispatchComandas(comandaInput).then((res) => {
            if (res.error) setPrintMsg(res.error);
          });
        }
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo enviar la comanda a la mesa');
    } finally {
      setSaving(false);
    }
  }

  async function doCheckout(payloadData: PaymentConfirmPayload) {
    setSaving(true);
    setError(null);
    const snapshotLines = [...cart];
    const snapshotDiscount = globalDiscount;
    const surcharge = payloadData.surchargeAmount ?? 0;
    const snapshotTotal = payloadData.finalTotal;
    const activeChannel: UiOrderChannel = channel ?? 'takeaway';
    const saleChannel =
      activeChannel === 'delivery'
        ? 'delivery'
        : activeChannel === 'here'
          ? 'dine_in'
          : 'takeaway';
    const contextNote = buildOrderContextNote();
    const customerInfo = buildCustomerInfo();

    const input: SaleInput = {
      client_uuid: uuid(),
      items: snapshotLines.map((l) => ({
        product_id: l.product.id,
        variant_id: l.variant?.id,
        product_name: l.label,
        unit_price: l.unitPrice,
        quantity: l.quantity,
        ...(l.note ? { note: l.note } : {}),
        ...(l.comboSelections && l.comboSelections.length > 0
          ? { combo_selections: l.comboSelections }
          : {}),
      })),
      payment_method: payloadData.payment_method,
      ...(payloadData.payments && payloadData.payments.length > 1
        ? { payments: payloadData.payments }
        : {}),
      discount: snapshotDiscount > 0 ? snapshotDiscount : undefined,
      surcharge: surcharge > 0 ? surcharge : undefined,
      channel: saleChannel,
      cash_session_id: cashQuery.data?.status === 'open' ? cashQuery.data.id : null,
      client_created_at: new Date().toISOString(),
      ...(contextNote ? { note: contextNote } : {}),
    };

    try {
      const { outcome, saleId, saleNumber } = await checkout(input);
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

      const ticketLines: TicketLine[] = snapshotLines.map((l) => ({
        qty: l.quantity,
        label: l.label,
        unitPrice: l.unitPrice,
        note: l.note,
      }));

      const ticketPayload = saleTicket({
        businessName,
        lines: ticketLines,
        total: snapshotTotal,
        discount: snapshotDiscount,
        surcharge: surcharge > 0 ? surcharge : undefined,
        cashReceived: payloadData.cashReceived,
        changeAmount: payloadData.changeAmount,
        openDrawer: shouldKickDrawer && settings.autoTicket,
        logoRasterBytes,
        paymentMethod: payloadData.payment_method,
        channel: saleChannel,
        width: settings.width,
        receiptConfig: rc,
        customer: customerInfo,
      });

      const placeBase =
        saleChannel === 'delivery'
          ? 'DELIVERY'
          : saleChannel === 'dine_in'
            ? 'SALON'
            : 'PARA LLEVAR';
      const comandaInput: DispatchComandasInput = {
        place: saleNumber ? `${placeBase} #${saleNumber}` : placeBase,
        account: contextNote,
        lines: snapshotLines.map((l) => ({
          qty: l.quantity,
          label: l.label,
          note: l.note,
          categoryId: l.product.category_id,
          categoryName: categories.find((c) => c.id === l.product.category_id)?.name,
        })),
      };

      setLastPrint(ticketPayload);
      setLastComanda(comandaInput);
      setPrintMsg(null);

      // La cola FIFO en printer.ts serializa todo automáticamente sin colisiones
      const shouldPrintComanda = settings.autoComanda && snapshotLines.length > 0;
      const shouldPrintTicket = settings.autoTicket && isNative();
      if (shouldPrintComanda || shouldPrintTicket || shouldKickDrawer) {
        void (async () => {
          const msgs: string[] = [];
          if (shouldPrintComanda) {
            const res = await dispatchComandas(comandaInput);
            if (res.error) msgs.push(`Comanda: ${res.error}`);
          }
          if (shouldPrintTicket) {
            const err = await tryPrint(ticketPayload);
            if (err) msgs.push(`Ticket: ${err}`);
          } else if (shouldKickDrawer && isNative()) {
            const err = await openCashDrawer();
            if (err) msgs.push(`Cajón: ${err}`);
          }
          if (msgs.length > 0) setPrintMsg(msgs.join(' · '));
        })();
      }

      setResult({
        kind: outcome,
        saleId,
        saleNumber,
        total: snapshotTotal,
        discount: snapshotDiscount,
        paymentMethod: payloadData.payment_method,
        channel: saleChannel,
        ticketLines,
        changeAmount: payloadData.changeAmount,
        withoutCash: !isCashOpen,
      });
      clearCart();
      setPaying(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo registrar la venta');
    } finally {
      setSaving(false);
    }
  }

  if (catalog.isLoading || !posConfigLoaded) {
    return <div className="boot">Cargando catálogo…</div>;
  }
  if (catalog.isError && products.length === 0) {
    return <div className="boot">No hay catálogo disponible todavía.</div>;
  }

  // Modo "Preguntar antes de cada pedido" (default_channel === 'ask_first')
  if (channel === null) {
    return (
      <div style={{ maxWidth: 680, margin: '24px auto', padding: '0 16px' }}>
        <div className="retro-page-heading" style={{ justifyContent: 'center', marginBottom: 8 }}>
          <img src="/category-icons/porcion-pizza.svg" alt="" className="retro-page-heading__icon" />
          <h1>¿Cómo entra este pedido?</h1>
        </div>
        <p className="muted-text" style={{ textAlign: 'center', marginTop: 0, marginBottom: 20 }}>
          Elegí el canal para arrancar. Podés cambiarlo en cualquier momento desde la barra superior.
        </p>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: 12,
          }}
        >
          {enabledUiChannels.map((ch) => {
            const meta = CHANNEL_META[ch];
            const disabled = ch === 'here' && !online;
            return (
              <button
                key={ch}
                type="button"
                disabled={disabled}
                onClick={() => selectChannel(ch)}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  textAlign: 'center',
                  gap: 8,
                  padding: '22px 16px',
                  borderRadius: 16,
                  border: '1px solid var(--line)',
                  background: 'var(--surface)',
                  color: 'var(--text)',
                  cursor: disabled ? 'not-allowed' : 'pointer',
                  opacity: disabled ? 0.45 : 1,
                }}
              >
                <img src={meta.icon} alt="" style={{ width: 44, height: 44 }} />
                <strong style={{ fontSize: 18 }}>{meta.label}</strong>
                <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                  {disabled ? 'Requiere conexión' : meta.subtitle}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  // Configurar etiquetas y acción principal según canal y PosConfig
  const isSalon = channel === 'here';
  const isDelivery = channel === 'delivery';
  const deferPrimary =
    isSalon || (posConfig.default_payment_flow === 'defer_to_account' && online);

  const deferLabel = isSalon
    ? selectedTable
      ? `🔥 Enviar a Mesa ${selectedTable.label}`
      : '🔥 Enviar comanda'
    : isDelivery
      ? '🛵 Marchar sin cobrar'
      : '🛍️ Marchar sin cobrar';

  const checkoutLabel = isSalon
    ? 'Cobrar directo'
    : isDelivery
      ? '💵 Cobrar Delivery'
      : '💵 Cobrar y marchar';

  const initialAccountCustomer =
    channel === 'takeaway'
      ? takeawayCustomer.trim()
      : channel === 'delivery'
        ? [deliveryName.trim(), deliveryAddress.trim()].filter(Boolean).join(' - ')
        : '';

  const initialAccountNote =
    channel === 'delivery'
      ? [deliveryPhone.trim() ? `Tel: ${deliveryPhone.trim()}` : '', deliveryNote.trim()]
          .filter(Boolean)
          .join(' · ')
      : '';

  return (
    <div className="sale">
      <div className="sale__main">
        <div
          className="retro-page-heading"
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <img src="/category-icons/porcion-pizza.svg" alt="" className="retro-page-heading__icon" />
            <h1>Nuevo Pedido</h1>
          </div>
          {allowShiftHistory && (
            <button
              type="button"
              className="t-btn"
              style={{
                minHeight: 34,
                padding: '4px 10px',
                fontSize: 12,
                fontWeight: 700,
                background: 'var(--surface-2)',
                border: '1px solid var(--line)',
                color: 'var(--text)',
                whiteSpace: 'nowrap',
              }}
              onClick={() => setShiftSalesOpen(true)}
            >
              🧾 Ventas del turno
            </button>
          )}
        </div>

        {/* Selector de canal */}
        <div className="channel-bar">
          {enabledUiChannels.map((ch) => {
            const meta = CHANNEL_META[ch];
            return (
              <button
                key={ch}
                type="button"
                className={`channel-btn${channel === ch ? ' channel-btn--active' : ''}`}
                disabled={ch === 'here' && !online}
                onClick={() => selectChannel(ch)}
              >
                <span className="channel-btn__icon" aria-hidden="true">
                  <img src={meta.icon} alt="" />
                </span>
                {meta.label}
              </button>
            );
          })}
        </div>

        {/* Barra contextual por canal */}
        {isSalon && online && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '6px 10px',
              marginBottom: 8,
              borderRadius: 10,
              background: 'var(--surface-2)',
              border: '1px solid var(--line)',
              flexWrap: 'wrap',
            }}
          >
            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>
              📍 Mesa destino:
            </span>
            <select
              className="t-input"
              style={{ flex: 1, minHeight: 34, fontSize: 13, minWidth: 160 }}
              value={selectedTableId ?? ''}
              onChange={(e) =>
                setSelectedTableId(e.target.value ? Number(e.target.value) : null)
              }
            >
              <option value="">Elegir mesa o barra al enviar…</option>
              {(floorQuery.data ?? []).map((area) => (
                <optgroup key={area.id} label={area.name}>
                  {area.tables.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.kind === 'bar' ? t.label : `Mesa ${t.label}`}
                      {t.status === 'occupied' ? ' (Ocupada)' : t.kind === 'bar' ? ' (Barra)' : ' (Libre)'}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            {selectedTableId && (
              <button
                type="button"
                className="t-btn"
                style={{ minHeight: 32, padding: '2px 8px', fontSize: 12 }}
                onClick={() => setSelectedTableId(null)}
              >
                ✕
              </button>
            )}
          </div>
        )}

        {channel === 'takeaway' && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              marginBottom: 8,
            }}
          >
            <input
              type="text"
              className="t-input"
              style={{ minHeight: 36, fontSize: 13 }}
              placeholder="🛍️ Cliente / retiro (opcional, ej: María · retira 21:30)"
              value={takeawayCustomer}
              onChange={(e) => setTakeawayCustomer(e.target.value)}
            />
          </div>
        )}

        {isDelivery && (
          <div
            style={{
              padding: '8px 10px',
              marginBottom: 8,
              borderRadius: 10,
              background: 'var(--surface-2)',
              border: '1px solid var(--line)',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: deliveryFormOpen ? 6 : 0,
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--ocre)' }}>
                🛵 Datos de entrega{' '}
                {!deliveryFormOpen && (deliveryName || deliveryAddress)
                  ? `— ${[deliveryName, deliveryAddress].filter(Boolean).join(' · ')}`
                  : ''}
              </span>
              <button
                type="button"
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'var(--muted)',
                  fontSize: 12,
                  cursor: 'pointer',
                  textDecoration: 'underline',
                }}
                onClick={() => setDeliveryFormOpen((v) => !v)}
              >
                {deliveryFormOpen ? 'Ocultar' : 'Editar datos'}
              </button>
            </div>
            {deliveryFormOpen && (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <input
                    type="tel"
                    className="t-input"
                    style={{ minHeight: 34, fontSize: 13 }}
                    placeholder="Teléfono / WhatsApp (busca cliente)"
                    value={deliveryPhone}
                    onChange={(e) => setDeliveryPhone(e.target.value)}
                  />
                  <input
                    type="text"
                    className="t-input"
                    style={{ minHeight: 34, fontSize: 13 }}
                    placeholder="Nombre del cliente"
                    value={deliveryName}
                    onChange={(e) => setDeliveryName(e.target.value)}
                  />
                  <input
                    type="text"
                    className="t-input"
                    style={{ minHeight: 34, fontSize: 13 }}
                    placeholder="Dirección de entrega"
                    value={deliveryAddress}
                    onChange={(e) => setDeliveryAddress(e.target.value)}
                  />
                  <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 0.8fr', gap: 6 }}>
                    <input
                      type="text"
                      className="t-input"
                      style={{ minHeight: 34, fontSize: 13 }}
                      placeholder="Timbre / Piso / Nota"
                      value={deliveryNote}
                      onChange={(e) => setDeliveryNote(e.target.value)}
                    />
                    <input
                      type="number"
                      min="0"
                      className="t-input"
                      style={{ minHeight: 34, fontSize: 13 }}
                      placeholder="Envío $"
                      value={deliveryFee}
                      onChange={(e) => setDeliveryFee(e.target.value)}
                    />
                  </div>
                </div>
                {customerSuggestions.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                    {customerSuggestions.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setDeliveryName(c.name || '');
                          setDeliveryPhone(c.phone || '');
                          setDeliveryAddress(c.address || '');
                          if (c.notes) setDeliveryNote(c.notes);
                          setCustomerSuggestions([]);
                        }}
                        style={{
                          padding: '4px 8px',
                          borderRadius: 999,
                          border: '1px solid var(--ocre)',
                          background: 'rgba(253, 183, 64, 0.14)',
                          color: 'var(--ocre)',
                          fontSize: 11,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        👤 {c.name}
                        {c.address ? ` · ${c.address}` : ''}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {error && <p className="t-error">{error}</p>}

        {/* Motor unificado de catálogo */}
        <OrderComposer
          allProducts={allProducts}
          allCategories={allCategories}
          lines={cart}
          salonOnly={isSalon}
          onAddLine={addLine}
          onAttachExtra={attachExtraToLine}
        />
      </div>

      <Cart
        lines={cart}
        subtotal={subtotal}
        discount={globalDiscount}
        total={total}
        onInc={inc}
        onDec={dec}
        onSetLineDiscount={setLineDiscount}
        onSetGlobalDiscount={setGlobalDiscount}
        onEditLine={(key) => setEditingLineKey(key)}
        onClear={clearCart}
        checkoutLabel={checkoutLabel}
        showCheckout={allowCheckout || !online}
        onCheckout={() => {
          setError(null);
          setPaying(true);
        }}
        deferLabel={isDelivery ? '🛵 Enviar a Pedidos' : deferLabel}
        onDefer={
          online
            ? () => {
                if (isSalon && selectedTable) {
                  void handleQuickSendToSelectedTable();
                } else if (isDelivery) {
                  void handleCreateDeliveryOrder();
                } else {
                  setToAccount(true);
                }
              }
            : undefined
        }
        primaryAction={deferPrimary ? 'defer' : 'checkout'}
      />

      {editingLine && (
        <LineEditorModal
          line={editingLine}
          quickNotes={posConfig.quick_notes}
          extraProducts={extraProducts}
          allowDiscount
          onSaveNote={setLineNote}
          onAttachExtra={attachExtraToLine}
          onSetDiscount={setLineDiscount}
          onInc={inc}
          onDec={dec}
          onRemove={removeLine}
          onClose={() => setEditingLineKey(null)}
        />
      )}

      {toAccount && (
        <SendToAccountSheet
          lines={cart}
          channel={channel}
          isCashOpen={isCashOpen}
          globalDiscount={globalDiscount}
          initialCustomerName={initialAccountCustomer}
          initialNote={initialAccountNote}
          onDone={(accountName, placeLabel) => {
            const snapshotLines = [...cart];
            const comandaInput: DispatchComandasInput = {
              place: placeLabel,
              account: accountName,
              lines: snapshotLines.map((l) => ({
                qty: l.quantity,
                label: l.label,
                note: l.note,
                categoryId: l.product.category_id,
                categoryName: categories.find((c) => c.id === l.product.category_id)?.name,
              })),
            };
            setToAccount(false);
            setLastPrint(null);
            setLastComanda(comandaInput);
            setPrintMsg(null);
            clearCart();
            setResult({ kind: 'round', detail: accountName, withoutCash: !isCashOpen });
            void getPrinterSettings().then((settings) => {
              if (settings.autoComanda) {
                void dispatchComandas(comandaInput).then((res) => {
                  if (res.error) setPrintMsg(res.error);
                });
              }
            });
          }}
          onClose={() => setToAccount(false)}
        />
      )}

      {paying && (
        <PaymentSheet
          title={`Cobrar ${CHANNEL_META[channel].label}`}
          baseTotal={total}
          subtotal={subtotal}
          discount={globalDiscount}
          isCashOpen={isCashOpen}
          online={online}
          saving={saving}
          error={error}
          onConfirm={doCheckout}
          onClose={() => !saving && setPaying(false)}
        />
      )}

      {shiftSalesOpen && (
        <ShiftSalesModal
          cashSessionId={cashQuery.data?.status === 'open' ? cashQuery.data.id : null}
          onClose={() => setShiftSalesOpen(false)}
        />
      )}

      {result && (
        <div
          className="overlay"
          onClick={() => {
            setResult(null);
            if (posConfig.default_channel === 'ask_first' && enabledUiChannels.length > 1) {
              setChannel(null);
            }
          }}
        >
          <div className="sheet sheet--center" onClick={(e) => e.stopPropagation()}>
            <div className="ok-mark">✓</div>
            <h2 className="sheet__title">
              {result.kind === 'round'
                ? 'Enviado a la cuenta'
                : result.kind === 'online'
                  ? result.saleNumber
                    ? `Venta #${result.saleNumber} registrada`
                    : 'Venta registrada'
                  : 'Venta guardada offline'}
            </h2>
            {result.detail && <p className="sheet__sub">{result.detail}</p>}
            {result.changeAmount !== undefined && result.changeAmount > 0 && (
              <p
                style={{
                  fontSize: 18,
                  fontWeight: 800,
                  color: 'var(--success, #68d391)',
                  margin: '4px 0 8px',
                }}
              >
                Vuelto a entregar: {formatARS(result.changeAmount)}
              </p>
            )}
            {result.kind === 'queued' && (
              <p className="sheet__sub">Se enviará sola apenas vuelva internet.</p>
            )}
            {result.withoutCash && (
              <p className="sheet__sub" style={{ color: 'var(--ocre)', fontWeight: 600 }}>
                ⚠️ Registrada sin caja abierta (visible en Reportes → Ventas sin caja).
              </p>
            )}
            {printMsg && <p className="sheet__sub">{printMsg}</p>}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', width: '100%' }}>
              {lastPrint && (
                <button
                  className="t-btn method-btn t-btn--block"
                  onClick={async () => {
                    const err = await tryPrint(lastPrint);
                    setPrintMsg(err ?? 'Ticket impreso.');
                  }}
                >
                  🖨 Imprimir ticket
                </button>
              )}
              {result.kind === 'online' && result.saleId && allowShiftHistory && (
                <button
                  type="button"
                  className="t-btn method-btn t-btn--block"
                  onClick={() => setInvoiceOpen(true)}
                >
                  🧾 Emitir Factura ARCA
                </button>
              )}
              {lastComanda && (
                <button
                  className="t-btn method-btn t-btn--block"
                  onClick={async () => {
                    const res = await dispatchComandas(lastComanda);
                    setPrintMsg(res.error ?? 'Comanda impresa.');
                  }}
                >
                  🍳 Imprimir comanda
                </button>
              )}
              <button
                className="t-btn t-btn--primary t-btn--block"
                onClick={() => {
                  setResult(null);
                  setInvoiceOpen(false);
                  if (posConfig.default_channel === 'ask_first' && enabledUiChannels.length > 1) {
                    setChannel(null);
                  }
                }}
              >
                Nuevo pedido
              </button>
            </div>
          </div>
        </div>
      )}

      {invoiceOpen && result?.saleId && (
        <InvoiceModal
          saleId={result.saleId}
          saleNumber={result.saleNumber}
          total={result.total ?? 0}
          discount={result.discount ?? 0}
          paymentMethod={result.paymentMethod ?? 'cash'}
          channel={result.channel ?? 'takeaway'}
          lines={result.ticketLines ?? []}
          onClose={() => setInvoiceOpen(false)}
        />
      )}
    </div>
  );
}
