import { Esc } from './escpos';

export interface TicketLine {
  qty: number;
  label: string;
  unitPrice: number;
  note?: string;
}

export interface ReceiptConfigInput {
  showLogo?: boolean;
  headerText?: string | null;
  footerText?: string | null;
  showCustomerInfo?: boolean;
  showComments?: boolean;
  language?: string;
  show_logo?: boolean;
  header_text?: string | null;
  footer_text?: string | null;
  show_customer_info?: boolean;
  show_comments?: boolean;
}

const money = (n: number) =>
  '$' + n.toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 0 });

const CHANNEL_NAMES: Record<string, string> = {
  takeaway: 'PARA LLEVAR',
  delivery: 'DELIVERY',
  counter: 'MOSTRADOR',
  salon: 'SALON',
  dine_in: 'SALON',
};

/** Ticket de venta (Llevar / Delivery / Mostrador / Salón): se entrega al cliente. */
export function saleTicket(input: {
  businessName: string;
  lines: TicketLine[];
  total: number;
  paymentMethod: string;
  channel: string;
  width: number;
  discount?: number;
  surcharge?: number;
  cashReceived?: number;
  changeAmount?: number;
  openDrawer?: boolean;
  logoRasterBytes?: string | null;
  fiscalInvoice?: {
    invoiceType: string;
    pointOfSale: number;
    invoiceNumber: number;
    cae: string;
    caeExpiration: string;
    issuerCuit?: string;
    receptorDoc?: string;
  };
  receiptConfig?: ReceiptConfigInput;
  customer?: { name?: string; phone?: string; address?: string };
}): string {
  const t = new Esc(input.width);
  t.init();

  const rc = input.receiptConfig;
  const showLogo = rc?.showLogo ?? rc?.show_logo ?? true;
  if (showLogo && input.logoRasterBytes) {
    t.align('center').image(input.logoRasterBytes).feed(1);
    t.align('center').bold(true).line(input.businessName).bold(false);
  } else if (showLogo) {
    t.align('center').bold(true).size(2).line(input.businessName).size(1).bold(false);
  } else {
    t.align('center').bold(true).line(input.businessName).bold(false);
  }

  const header = rc?.headerText ?? rc?.header_text;
  if (header && header.trim()) {
    t.align('center').wrapped(header.trim()).feed(1);
  }

  if (input.fiscalInvoice) {
    const pv = String(input.fiscalInvoice.pointOfSale).padStart(4, '0');
    const num = String(input.fiscalInvoice.invoiceNumber).padStart(8, '0');
    t.align('center').bold(true).line(`FACTURA ${input.fiscalInvoice.invoiceType} ${pv}-${num}`).bold(false);
    if (input.fiscalInvoice.issuerCuit) {
      t.align('center').line(`CUIT: ${input.fiscalInvoice.issuerCuit}`);
    }
    if (input.fiscalInvoice.receptorDoc) {
      t.align('center').line(`Receptor: ${input.fiscalInvoice.receptorDoc}`);
    }
  }

  const ch = CHANNEL_NAMES[input.channel];
  if (ch) t.align('center').line(ch);
  t.line(new Date().toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short', hour12: false }));
  t.align('left').hr();

  const showCust = rc?.showCustomerInfo ?? rc?.show_customer_info ?? Boolean(input.customer?.name || input.customer?.address);
  if (showCust && input.customer && (input.customer.name || input.customer.phone || input.customer.address)) {
    if (input.customer.name) t.line(`Cliente: ${input.customer.name}`);
    if (input.customer.phone) t.line(`Tel: ${input.customer.phone}`);
    if (input.customer.address) t.line(`Dir: ${input.customer.address}`);
    t.hr('-');
  }

  const showComments = rc?.showComments ?? rc?.show_comments ?? true;
  for (const l of input.lines) {
    t.row(`${l.qty} x ${l.label}`, money(l.unitPrice * l.qty));
    if (showComments && l.note) t.wrapped(`  ${l.note}`, 2);
  }

  t.hr();
  if ((input.discount && input.discount > 0) || (input.surcharge && input.surcharge > 0)) {
    const rawSubtotal = input.lines.reduce((s, l) => s + l.unitPrice * l.qty, 0);
    t.row('Subtotal', money(rawSubtotal));
    if (input.discount && input.discount > 0) {
      t.row('Descuento', '-' + money(input.discount));
    }
    if (input.surcharge && input.surcharge > 0) {
      t.row('Recargo', '+' + money(input.surcharge));
    }
  }
  t.bold(true).size('tall').row('TOTAL', money(input.total)).size(1).bold(false);
  t.line(`Pago: ${paymentName(input.paymentMethod)}`);
  if (input.cashReceived && input.cashReceived > 0) {
    t.row('Recibido', money(input.cashReceived));
    if (input.changeAmount !== undefined && input.changeAmount >= 0) {
      t.bold(true).row('Vuelto', money(input.changeAmount)).bold(false);
    }
  }
  if (input.fiscalInvoice) {
    t.hr('-');
    t.align('center').bold(true).line(`CAE: ${input.fiscalInvoice.cae}`).bold(false);
    t.align('center').line(`Vto. CAE: ${input.fiscalInvoice.caeExpiration}`);
    t.align('center').line('Comprobante autorizado ARCA');
  }
  t.feed(1);

  const footer = rc?.footerText ?? rc?.footer_text ?? '¡Gracias por tu compra!';
  t.align('center').line(footer);
  if (input.openDrawer) {
    t.openDrawer(0);
  }
  t.cut();
  return t.toString();
}

/** Ticket de Cierre de Turno / Arqueo de Caja (Informe Z). */
export function cashCloseTicket(input: {
  businessName: string;
  session: any;
  width: number;
}): string {
  const s = input.session;
  const t = new Esc(input.width);
  t.init();

  t.align('center').bold(true).size(2).line(input.businessName).size(1).bold(false);
  t.bold(true).line('CIERRE DE TURNO / CAJA').bold(false);
  t.line(`Turno #${s.id}`);
  if (s.opened_by_name) {
    t.line(`Cajero: ${s.opened_by_name}`);
  }
  const opened = s.opened_at ? new Date(String(s.opened_at).replace(' ', 'T')).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' }) : '-';
  const closed = s.closed_at ? new Date(String(s.closed_at).replace(' ', 'T')).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' }) : new Date().toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' });
  t.line(`Apertura: ${opened}`);
  t.line(`Cierre:   ${closed}`);
  t.align('left').hr('=');

  // ARQUEO DE EFECTIVO
  t.bold(true).line('ARQUEO DE EFECTIVO').bold(false);
  t.row('Fondo inicial', money(Number(s.opening_amount) || 0));
  t.row('(+) Ventas efectivo', money(Number(s.cash_sales) || 0));
  t.row('(+) Ingresos caja', money(Number(s.movements_in) || 0));
  t.row('(-) Egresos/retiros', money(Number(s.movements_out) || 0));
  t.hr('-');
  t.row('(=) Efectivo esperado', money(Number(s.expected_amount) || 0));
  if (s.closing_amount !== null && s.closing_amount !== undefined) {
    t.row('Real en caja (contado)', money(Number(s.closing_amount) || 0));
    const diff = Number(s.difference) || ((Number(s.closing_amount) || 0) - (Number(s.expected_amount) || 0));
    const diffLabel = diff === 0 ? 'DIFERENCIA (Exacto)' : diff > 0 ? 'DIFERENCIA (Sobrante)' : 'DIFERENCIA (Faltante)';
    t.bold(true).row(diffLabel, (diff > 0 ? '+' : '') + money(diff)).bold(false);
  }

  // VENTAS POR FORMA DE PAGO
  t.hr('=');
  t.bold(true).line('VENTAS POR MEDIO DE PAGO').bold(false);
  const byMethod: Array<{ payment_method: string; total: number; count: number }> = Array.isArray(s.sales_by_method)
    ? s.sales_by_method
    : [];
  let totalSales = 0;
  for (const m of byMethod) {
    totalSales += Number(m.total) || 0;
    const name = paymentName(m.payment_method);
    t.row(`${name} (${m.count})`, money(Number(m.total) || 0));
  }
  t.hr('-');
  t.bold(true).size('tall').row('TOTAL VENTAS', money(totalSales)).size(1).bold(false);

  // MOVIMIENTOS DETALLADOS
  const movs: Array<{ type: string; amount: number; reason?: string }> = s.movements ?? [];
  if (movs.length > 0) {
    t.hr('=');
    t.bold(true).line('DETALLE DE MOVIMIENTOS').bold(false);
    for (const m of movs) {
      const typeLabel = m.type === 'in' ? '[+] INGRESO' : '[-] EGRESO';
      t.row(typeLabel, money(Number(m.amount) || 0));
      if (m.reason) t.wrapped(`  Motivo: ${m.reason}`, 2);
    }
  }

  if (s.note) {
    t.hr('-');
    t.line(`Nota: ${s.note}`);
  }

  t.feed(2);
  t.align('center').line('--------------------------------');
  t.line('Firma Cajero / Responsable');
  t.feed(1);
  t.cut();

  return t.toString();
}

/** Comanda de cocina / barra: qué preparar y para qué cuenta. */
export function comandaTicket(input: {
  place: string; // "Barra 1", "Mostrador"...
  account?: string; // nombre de la cuenta ("Juan")
  lines: Array<{ qty: number; label: string; note?: string }>;
  width: number;
  groupTitle?: string; // e.g. "COCINA", "BARRA / BEBIDAS"
  roundNumber?: number;
  isReprint?: boolean;
  isCancellation?: boolean;
}): string {
  const t = new Esc(input.width);
  t.init();

  t.align('center').bold(true).size(2);
  if (input.isCancellation) {
    t.line('** ANULACION **');
  } else if (input.isReprint) {
    t.line('** REIMPRESION **');
  }
  t.line(input.groupTitle ? `COMANDA - ${input.groupTitle.toUpperCase()}` : 'COMANDA');
  t.size(1).bold(false);

  const timeStr = new Date().toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
  t.line(timeStr + (input.roundNumber ? ` · Ronda #${input.roundNumber}` : ''));
  t.align('left').hr('=');

  t.bold(true).size(2).line(input.place).size(1).bold(false);
  if (input.account) t.line(`Cuenta: ${input.account}`);
  t.hr('-');

  for (const l of input.lines) {
    t.bold(true).size('tall').line(`${input.isCancellation ? 'ANULAR ' : ''}${l.qty} x ${l.label}`).size(1).bold(false);
    if (l.note) t.wrapped(`>> ${l.note}`, 3);
    t.feed(1);
  }

  t.cut();
  return t.toString();
}

/** Ticket de Cuenta / Pre-ticket de mesa (para entregar al cliente antes de cobrar). */
export function accountTicket(input: {
  businessName: string;
  place: string;
  account?: string;
  lines: Array<{
    qty: number;
    label: string;
    unitPrice: number;
    originalPrice?: number;
    discountPct?: number;
    note?: string;
  }>;
  subtotal: number;
  discount?: number;
  total: number;
  width: number;
  fiscalData?: {
    enabled?: boolean;
    cuit?: string;
    iibb?: string;
    ivaCondition?: string;
    address?: string;
    fantasyName?: string;
  };
  footerNote?: string;
  receiptConfig?: ReceiptConfigInput;
  customer?: { name?: string; phone?: string; address?: string };
}): string {
  const t = new Esc(input.width);
  t.init();

  const rc = input.receiptConfig;
  const showLogo = rc?.showLogo ?? rc?.show_logo ?? true;

  // Encabezado
  t.align('center');
  if (showLogo) {
    t.bold(true)
      .size(2)
      .line(input.fiscalData?.fantasyName || input.businessName)
      .size(1)
      .bold(false);
  } else {
    t.bold(true)
      .line(input.fiscalData?.fantasyName || input.businessName)
      .bold(false);
  }

  if (input.fiscalData?.enabled) {
    if (input.fiscalData.address) t.line(input.fiscalData.address);
    if (input.fiscalData.cuit) t.line(`CUIT: ${input.fiscalData.cuit}`);
    if (input.fiscalData.ivaCondition) t.line(`IVA: ${input.fiscalData.ivaCondition}`);
    if (input.fiscalData.iibb) t.line(`Ing. Brutos: ${input.fiscalData.iibb}`);
  }

  const customHeader = rc?.headerText ?? rc?.header_text;
  if (customHeader && customHeader.trim()) {
    t.wrapped(customHeader.trim());
    t.feed(1);
  }

  t.bold(true).line('CONTROL DE MESA / PRE-CUENTA').bold(false);
  t.line(new Date().toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' }));
  t.align('left').hr('=');

  t.bold(true).line(`Ubicacion: ${input.place}`).bold(false);
  if (input.account) t.line(`Cuenta: ${input.account}`);

  const showCust = rc?.showCustomerInfo ?? rc?.show_customer_info ?? false;
  if (showCust && input.customer) {
    if (input.customer.name) t.line(`Cliente: ${input.customer.name}`);
    if (input.customer.phone) t.line(`Tel: ${input.customer.phone}`);
    if (input.customer.address) t.line(`Dir: ${input.customer.address}`);
  }
  t.hr('-');

  const showComments = rc?.showComments ?? rc?.show_comments ?? true;
  for (const l of input.lines) {
    const lineTotal = l.unitPrice * l.qty;
    t.row(`${l.qty} x ${l.label}`, money(lineTotal));
    if (l.discountPct && l.discountPct > 0) {
      t.wrapped(`  (Desc. ${Math.round(l.discountPct)}% incluido)`, 2);
    }
    if (showComments && l.note) {
      t.wrapped(`  ${l.note}`, 2);
    }
  }

  t.hr('-');
  if (input.discount && input.discount > 0) {
    t.row('Subtotal', money(input.subtotal));
    t.row('Descuento', '-' + money(input.discount));
  }
  t.bold(true).size('tall').row('TOTAL', money(input.total)).size(1).bold(false);
  t.hr('=');

  t.align('center');
  t.line('DOCUMENTO NO VALIDO COMO FACTURA');

  const customFooter = rc?.footerText ?? rc?.footer_text ?? input.footerNote ?? '¡Muchas gracias por su visita!';
  t.line(customFooter);
  t.cut();

  return t.toString();
}

function paymentName(m: string): string {
  const names: Record<string, string> = {
    efectivo: 'Efectivo',
    tarjeta: 'Tarjeta',
    transferencia: 'Transferencia',
    cash: 'Efectivo',
    card: 'Tarjeta',
    transfer: 'Transferencia',
    mp: 'Mercado Pago',
    mercadopago: 'Mercado Pago',
    other: 'Otro',
    otro: 'Otro',
  };
  return names[m] ?? m;
}
