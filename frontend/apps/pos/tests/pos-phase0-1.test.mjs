import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_POS_CONFIG,
  resolveInitialChannel,
  resolvePosConfig,
} from '../src/lib/posConfigPure.ts';
import {
  formatDateTimeAR,
  formatTimeAR,
  minutesSinceSafe,
  parseDateSafe,
} from '../src/lib/datetime.ts';
import {
  canAccessCash,
  canCancelSession,
  canCheckout,
  canEditApiUrl,
  canSplitOff,
  canTakeOrders,
  canVoidSale,
  isKitchenOnly,
} from '../src/lib/permissions.ts';
import {
  buildEqualSplitRows,
  calculateCardSurcharge,
  calculateCashChange,
} from '../src/modules/sale/paymentMath.ts';
import {
  filterCombinablePizzas,
  isFoodExtrasCategoryName,
  isOperationalFeeOrSurcharge,
  isProductUnavailable,
  partitionCatalog,
  pickDefaultVariant,
} from '../src/modules/order/catalogUtils.ts';
import { comandaTicket, saleTicket } from '../src/print/tickets.ts';
import { Outbox } from '../../../packages/shared/src/sync/outbox.ts';
import { ApiError } from '../../../packages/shared/src/api/client.ts';

// --- 1. PosConfig & Canal por defecto (F1.1 / F1.3) -------------------------

test('resolvePosConfig hereda defaults, aplica negocio y respeta override de dispositivo', () => {
  const inherited = resolvePosConfig(
    { default_channel: 'salon', waiter_can_checkout: true },
    { useDeviceOverride: false, override: { default_channel: 'delivery' } },
  );
  assert.equal(inherited.default_channel, 'salon');
  assert.equal(inherited.waiter_can_checkout, true);
  assert.deepEqual(inherited.enabled_channels, DEFAULT_POS_CONFIG.enabled_channels);

  const overridden = resolvePosConfig(
    { default_channel: 'salon', default_payment_flow: 'defer_to_account' },
    { useDeviceOverride: true, override: { default_channel: 'delivery' } },
  );
  assert.equal(overridden.default_channel, 'delivery');
  assert.equal(overridden.default_payment_flow, 'defer_to_account');
});

test('resolveInitialChannel maneja salon, takeaway, delivery, remember_last, ask_first y offline', () => {
  const cfgSalon = resolvePosConfig({ default_channel: 'salon' });
  assert.equal(resolveInitialChannel(cfgSalon, null, true), 'here');
  // Sin internet, salón no está disponible -> cae a takeaway
  assert.equal(resolveInitialChannel(cfgSalon, null, false), 'takeaway');

  const cfgAsk = resolvePosConfig({ default_channel: 'ask_first' });
  assert.equal(resolveInitialChannel(cfgAsk, 'delivery', true), null);

  // Si solo hay 1 canal habilitado, no pregunta aunque esté en ask_first
  const cfgSingle = resolvePosConfig({
    default_channel: 'ask_first',
    enabled_channels: ['delivery'],
  });
  assert.equal(resolveInitialChannel(cfgSingle, null, true), 'delivery');

  const cfgRemember = resolvePosConfig({ default_channel: 'remember_last' });
  assert.equal(resolveInitialChannel(cfgRemember, 'delivery', true), 'delivery');
  assert.equal(resolveInitialChannel(cfgRemember, 'salon', false), 'takeaway');
});

// --- 2. Fechas seguras para Android 8.1 (F0.7) ------------------------------

test('parseDateSafe y formatTimeAR parsean MySQL YYYY-MM-DD HH:MM:SS e ISO sin NaN', () => {
  const d1 = parseDateSafe('2026-12-27 21:35:00');
  assert.ok(d1 instanceof Date && !Number.isNaN(d1.getTime()));
  assert.equal(formatTimeAR('2026-12-27 21:35:00'), '21:35');

  const dt = formatDateTimeAR('2026-12-27 09:05:00');
  assert.ok(dt.includes('09:05'));

  assert.equal(parseDateSafe(null), null);
  assert.equal(parseDateSafe('fecha-invalida'), null);
  assert.equal(formatTimeAR('fecha-invalida'), '--:--');
  assert.equal(minutesSinceSafe('fecha-invalida'), 0);
});

// --- 3. Permisos por rol (F0.5 / F1.1) --------------------------------------

test('permisos de TPV por rol respetan matriz de producción y waiter_can_checkout', () => {
  assert.equal(canAccessCash('admin'), true);
  assert.equal(canAccessCash('cashier'), true);
  assert.equal(canAccessCash('waiter'), false);
  assert.equal(canAccessCash('kitchen'), false);

  assert.equal(canCheckout('waiter', false), false);
  assert.equal(canCheckout('waiter', true), true);
  assert.equal(canCheckout('cashier', false), true);
  assert.equal(canCheckout('kitchen', true), false);

  assert.equal(canVoidSale('admin'), true);
  assert.equal(canVoidSale('manager'), true);
  assert.equal(canVoidSale('cashier'), false);

  assert.equal(canCancelSession('manager'), true);
  assert.equal(canCancelSession('cashier'), false);

  assert.equal(canSplitOff('cashier'), true);
  assert.equal(canSplitOff('waiter'), false);

  assert.equal(canEditApiUrl('admin'), true);
  assert.equal(canEditApiUrl('cashier'), false);

  assert.equal(isKitchenOnly('kitchen'), true);
  assert.equal(canTakeOrders('kitchen'), false);
  assert.equal(canTakeOrders('waiter'), true);
});

// --- 4. Calculadora de vuelto, recargos y división (F1.4) -------------------

test('calculateCashChange calcula vuelto exacto, sobrante y faltante', () => {
  const exact = calculateCashChange(15500, 15500);
  assert.deepEqual(exact, { received: 15500, change: 0, missing: 0, isEnough: true });

  const over = calculateCashChange(12300, 20000);
  assert.deepEqual(over, { received: 20000, change: 7700, missing: 0, isEnough: true });

  const under = calculateCashChange(18000, 10000);
  assert.deepEqual(under, { received: 10000, change: 0, missing: 8000, isEnough: false });
});

test('calculateCardSurcharge y buildEqualSplitRows mantienen sumas exactas', () => {
  assert.deepEqual(calculateCardSurcharge(10000, 10), {
    surchargeAmount: 1000,
    finalTotal: 11000,
  });
  assert.deepEqual(calculateCardSurcharge(10000, 0), {
    surchargeAmount: 0,
    finalTotal: 10000,
  });

  const rows3 = buildEqualSplitRows(3, 10000);
  assert.equal(rows3.length, 3);
  const sum = rows3.reduce((acc, r) => acc + Number(r.amount), 0);
  assert.equal(sum, 10000);
});

// --- 5. Catálogo, Extras, Stock y Mitad y Mitad (F0.4 / F1.2) ---------------

test('filterCombinablePizzas excluye bebidas/combos y respeta is_combinable', () => {
  const categories = [
    { id: 1, name: 'Pizzas Clásicas', sort_order: 1 },
    { id: 2, name: 'Bebidas', sort_order: 2 },
    { id: 3, name: 'Extras', sort_order: 3 },
  ];
  const products = [
    { id: 10, name: 'Muzzarella', price: 12000, category_id: 1, is_active: 1, is_combinable: 1, is_open_price: 0, is_combo: 0, has_variants: 0 },
    { id: 11, name: 'Napolitana', price: 13500, category_id: 1, is_active: 1, is_combinable: 1, is_open_price: 0, is_combo: 0, has_variants: 0 },
    { id: 12, name: 'Coca-Cola 1.5L', price: 4000, category_id: 2, is_active: 1, is_combinable: 0, is_open_price: 0, is_combo: 0, has_variants: 0 },
    { id: 13, name: 'Combo 2 Pizzas', price: 22000, category_id: 1, is_active: 1, is_combinable: 1, is_open_price: 0, is_combo: 1, has_variants: 0 },
  ];

  const combinables = filterCombinablePizzas(products, categories);
  assert.deepEqual(combinables.map((p) => p.id), [10, 11]);

  // Fallback cuando ningún producto tiene is_combinable === 1
  const noFlag = products.map((p) => ({ ...p, is_combinable: 0 }));
  const fallback = filterCombinablePizzas(noFlag, categories);
  assert.deepEqual(fallback.map((p) => p.id), [10, 11]);
});

test('catalogUtils clasifica extras, tarifas, stock agotado y variante por defecto', () => {
  assert.equal(isFoodExtrasCategoryName('Extras'), true);
  assert.equal(isFoodExtrasCategoryName('Recargo envío'), false);
  assert.equal(isOperationalFeeOrSurcharge('Envío Delivery'), true);
  assert.equal(isOperationalFeeOrSurcharge('Muzzarella Extra'), false);

  assert.equal(isProductUnavailable({ track_stock: 1, stock_quantity: 0 }), true);
  assert.equal(isProductUnavailable({ track_stock: 1, stock_quantity: 5 }), false);
  assert.equal(isProductUnavailable({ track_stock: 0, stock_quantity: 0 }), false);

  const defVar = pickDefaultVariant({
    variants: [
      { id: 1, label: 'Queso Vegano', price: 14000, is_active: 1 },
      { id: 2, label: 'Queso Común', price: 12000, is_active: 1 },
    ],
  });
  assert.equal(defVar?.id, 2);

  const part = partitionCatalog(
    [
      { id: 1, name: 'Muzza', price: 10000, category_id: 1, is_active: 1, is_open_price: 0, is_combo: 0, has_variants: 0, show_in_salon: 1 },
      { id: 2, name: 'Huevo', price: 1500, category_id: 2, is_active: 1, is_open_price: 0, is_combo: 0, has_variants: 0, show_in_salon: 1 },
      { id: 3, name: 'Envío moto', price: 2500, category_id: 1, is_active: 1, is_open_price: 0, is_combo: 0, has_variants: 0, show_in_salon: 0 },
    ],
    [
      { id: 1, name: 'Pizzas', sort_order: 1 },
      { id: 2, name: 'Extras', sort_order: 2 },
    ],
    true, // salonOnly excluye productos con show_in_salon === 0
  );
  assert.deepEqual(part.extraProducts.map((p) => p.id), [2]);
  assert.deepEqual(part.products.map((p) => p.id), [1]);
});

// --- 6. Tickets ESC/POS (F0.1 / F0.6 / F1.4 / F1.5) -------------------------

test('saleTicket y comandaTicket imprimen nombre real del negocio, SALON, vuelto, recargo y ANULACION', () => {
  const ticket = saleTicket({
    businessName: 'Pizzeria La Esquina',
    lines: [{ qty: 2, label: 'Muzzarella', unitPrice: 10000, note: 'Bien cocida' }],
    total: 22000,
    surcharge: 2000,
    cashReceived: 25000,
    changeAmount: 3000,
    paymentMethod: 'cash',
    channel: 'dine_in',
    width: 32,
    customer: { name: 'Lucía', address: 'San Martín 120' },
  });
  assert.ok(ticket.includes('Pizzeria La Esquina'));
  assert.ok(!ticket.includes('Arrabbiata'));
  assert.ok(ticket.includes('SALON'));
  assert.ok(ticket.includes('Recargo'));
  assert.ok(ticket.includes('Recibido'));
  assert.ok(ticket.includes('Vuelto'));
  assert.ok(ticket.includes('Luc'));

  const cancelCmd = comandaTicket({
    place: 'Mesa 4',
    lines: [{ qty: 1, label: 'Fugazzeta' }],
    width: 32,
    isCancellation: true,
  });
  assert.ok(cancelCmd.includes('** ANULACION **'));
  assert.ok(cancelCmd.includes('ANULAR 1 x Fugazzeta'));
});

// --- 7. Outbox offline sin bloqueo de cola (F0.3) ---------------------------

class MemoryOutboxStore {
  constructor() {
    this.items = new Map();
  }
  async add(item) {
    this.items.set(item.id, { ...item });
  }
  async all() {
    return Array.from(this.items.values()).sort((a, b) => a.createdAt - b.createdAt);
  }
  async update(item) {
    this.items.set(item.id, { ...item });
  }
  async remove(id) {
    this.items.delete(id);
  }
}

test('Outbox marca 422 como failed sin bloquear el resto y mantiene 401/500 como pending', async () => {
  const store = new MemoryOutboxStore();
  const outbox = new Outbox(store);
  let mode = 'first_fails_422';
  const sentIds = [];

  const handler = async (item) => {
    if (mode === 'first_fails_422' && item.id === 'bad-uuid') {
      throw new ApiError('Producto eliminado', 422);
    }
    if (mode === 'auth_expired') {
      throw new ApiError('Sesión vencida', 401);
    }
    sentIds.push(item.id);
  };

  await outbox.enqueue('sale', 'bad-uuid', {
    client_uuid: 'bad-uuid',
    items: [{ product_id: 999, product_name: 'Vieja', unit_price: 1000, quantity: 1 }],
    payment_method: 'cash',
  });
  await outbox.enqueue('sale', 'good-uuid', {
    client_uuid: 'good-uuid',
    items: [{ product_id: 1, product_name: 'Muzza', unit_price: 10000, quantity: 1 }],
    payment_method: 'cash',
  });

  const res = await outbox.flush(handler);
  assert.equal(res.sent, 1);
  assert.equal(res.permanentFailed, 1);
  assert.equal(res.failed, 1);
  assert.deepEqual(sentIds, ['good-uuid']);

  // Un segundo flush automático ignora el ítem marcado como failed (no entra en bucle infinito)
  const res2 = await outbox.flush(handler);
  assert.deepEqual(res2, { sent: 0, failed: 0, permanentFailed: 0 });

  const all = await outbox.all();
  assert.equal(all.length, 1);
  assert.equal(all[0].id, 'bad-uuid');
  assert.equal(all[0].status, 'failed');
  assert.equal(all[0].lastStatus, 422);

  // retryOne() con 401 vuelve a dejarla pending (recuperable al re-loguearse)
  mode = 'auth_expired';
  const retryRes = await outbox.retryOne('bad-uuid', handler);
  assert.equal(retryRes.ok, false);
  const afterRetry = await outbox.all();
  assert.equal(afterRetry[0].status, 'pending');
  assert.equal(afterRetry[0].lastStatus, 401);

  // remove() permite descartar manualmente
  await outbox.remove('bad-uuid');
  assert.equal((await outbox.all()).length, 0);
});
