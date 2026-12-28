import test from 'node:test';
import assert from 'node:assert/strict';

import { buildCashDrawerPulse, encodeRasterBitmap } from '../src/print/escpos.ts';
import { enqueuePrintJob, parseTcpAddress } from '../src/print/printQueue.ts';
import { saleTicket } from '../src/print/tickets.ts';
import {
  buildAllDaySummary,
  detectKdsChannel,
  filterRoundsByStation,
  isBarItem,
} from '../src/modules/kitchen/kdsUtils.ts';

// --- 1. Transporte TCP 9100 & Cola FIFO (F2.2) ------------------------------

test('parseTcpAddress reconoce direcciones TCP/IP y rechaza direcciones Bluetooth MAC', () => {
  assert.deepEqual(parseTcpAddress('tcp://192.168.1.50:9100'), { host: '192.168.1.50', port: 9100 });
  assert.deepEqual(parseTcpAddress('tcp://impresora-cocina.local'), { host: 'impresora-cocina.local', port: 9100 });
  assert.deepEqual(parseTcpAddress('192.168.0.105:9101'), { host: '192.168.0.105', port: 9101 });
  assert.equal(parseTcpAddress('AA:BB:CC:DD:EE:FF'), null);
  assert.equal(parseTcpAddress(''), null);
});

test('enqueuePrintJob serializa trabajos concurrentes en orden estricto FIFO y se recupera ante errores', async () => {
  const order = [];
  const p1 = enqueuePrintJob(async () => {
    await new Promise((r) => setTimeout(r, 25));
    order.push('job1');
    return 1;
  });
  const p2 = enqueuePrintJob(async () => {
    order.push('job2-err');
    throw new Error('fallo BT temporal');
  });
  const p3 = enqueuePrintJob(async () => {
    order.push('job3');
    return 3;
  });

  assert.equal(await p1, 1);
  await assert.rejects(p2, /fallo BT temporal/);
  assert.equal(await p3, 3);
  assert.deepEqual(order, ['job1', 'job2-err', 'job3']);
});

// --- 2. Cajón de dinero ESC p & Logo Raster GS v 0 (F2.2) -------------------

test('buildCashDrawerPulse genera secuencia estándar ESC p para pin 0 y pin 1', () => {
  const pulse0 = buildCashDrawerPulse(0);
  assert.equal(pulse0, '\x1bp\x00\x19\xfa');
  const pulse1 = buildCashDrawerPulse(1);
  assert.equal(pulse1, '\x1bp\x01\x19\xfa');
});

test('encodeRasterBitmap empaqueta bits MSB-first con encabezado GS v 0', () => {
  // 8px ancho x 2px alto: fila 0 = 10101010 (0xAA), fila 1 = 11110000 (0xF0)
  const mono = new Uint8Array([
    1, 0, 1, 0, 1, 0, 1, 0,
    1, 1, 1, 1, 0, 0, 0, 0,
  ]);
  const bytes = encodeRasterBitmap(8, 2, mono);
  assert.equal(bytes.slice(0, 3), '\x1dv0');
  assert.equal(bytes.charCodeAt(3), 0); // mode 0
  assert.equal(bytes.charCodeAt(4), 1); // xL = 1 byte por fila
  assert.equal(bytes.charCodeAt(5), 0); // xH
  assert.equal(bytes.charCodeAt(6), 2); // yL = 2 filas
  assert.equal(bytes.charCodeAt(7), 0); // yH
  assert.equal(bytes.charCodeAt(8), 0xaa);
  assert.equal(bytes.charCodeAt(9), 0xf0);
});

// --- 3. Ticket fiscal ARCA + Logo + Cajón (F2.2 / F2.4) ---------------------

test('saleTicket incluye encabezado de Factura ARCA, CAE, vencimiento, logo raster y pulso de cajón', () => {
  const fakeLogo = '\x1dv0\x00\x01\x00\x01\x00\xff';
  const raw = saleTicket({
    businessName: 'Pizzería Don Mario',
    lines: [{ qty: 2, label: 'Muzzarella', unitPrice: 12000 }],
    total: 24000,
    paymentMethod: 'cash',
    channel: 'takeaway',
    width: 32,
    openDrawer: true,
    logoRasterBytes: fakeLogo,
    fiscalInvoice: {
      invoiceType: 'B',
      pointOfSale: 3,
      invoiceNumber: 42,
      cae: '75123456789012',
      caeExpiration: '2026-12-31',
      issuerCuit: '20-12345678-9',
      receptorDoc: 'Consumidor Final',
    },
  });

  assert.ok(raw.includes(fakeLogo), 'Debe incrustar los bytes raster del logo');
  assert.ok(raw.includes('FACTURA B 0003-00000042'), 'Debe imprimir tipo y número de comprobante');
  assert.ok(raw.includes('CAE: 75123456789012'), 'Debe imprimir el CAE');
  assert.ok(raw.includes('2026-12-31'), 'Debe imprimir vencimiento del CAE');
  assert.ok(raw.includes(buildCashDrawerPulse(0)), 'Debe emitir pulso ESC p para abrir cajón');
});

// --- 4. KDS Pro: Estaciones, All-Day Summary y Canales (F3.2) ---------------

test('isBarItem y filterRoundsByStation separan correctamente cocina/horno y barra/bebidas', () => {
  assert.equal(isBarItem('Coca-Cola 1.5L'), true);
  assert.equal(isBarItem('Cerveza Patagonia IPA'), true);
  assert.equal(isBarItem('Agua sin gas'), true);
  assert.equal(isBarItem('Pizza Muzzarella Grande'), false);
  assert.equal(isBarItem('Empanadas de Carne'), false);

  const sampleRounds = [
    {
      id: 1,
      session_id: 10,
      number: 1,
      status: 'pending',
      tables_label: 'Mesa 4',
      note: null,
      printed: false,
      printed_at: null,
      created_at: '2026-12-28 20:00:00',
      items: [
        { id: 101, product_id: 1, name: 'Muzzarella', qty: 2, note: null },
        { id: 102, product_id: 2, name: 'Coca-Cola 1.5L', qty: 1, note: null },
      ],
    },
    {
      id: 2,
      session_id: 11,
      number: 1,
      status: 'preparing',
      tables_label: '🛵 Delivery #12',
      note: null,
      printed: false,
      printed_at: null,
      created_at: '2026-12-28 20:02:00',
      items: [{ id: 103, product_id: 3, name: 'Cerveza Quilmes', qty: 2, note: null }],
    },
  ];

  const kitchenOnly = filterRoundsByStation(sampleRounds, 'kitchen');
  assert.equal(kitchenOnly.length, 1);
  assert.equal(kitchenOnly[0].items.length, 1);
  assert.equal(kitchenOnly[0].items[0].name, 'Muzzarella');

  const barOnly = filterRoundsByStation(sampleRounds, 'bar');
  assert.equal(barOnly.length, 2);
  assert.equal(barOnly[0].items[0].name, 'Coca-Cola 1.5L');
  assert.equal(barOnly[1].items[0].name, 'Cerveza Quilmes');
});

test('buildAllDaySummary suma ítems pendientes y en preparación e ignora comandas listas', () => {
  const rounds = [
    {
      id: 1,
      session_id: 1,
      number: 1,
      status: 'pending',
      tables_label: 'Mesa 1',
      note: null,
      printed: false,
      printed_at: null,
      created_at: '2026-12-28 20:00:00',
      items: [
        { id: 1, product_id: 1, name: 'Muzzarella', qty: 2, note: null },
        { id: 2, product_id: 2, name: 'Napolitana', qty: 1, note: null },
      ],
    },
    {
      id: 2,
      session_id: 2,
      number: 1,
      status: 'preparing',
      tables_label: '🛍️ Llevar #5',
      note: null,
      printed: false,
      printed_at: null,
      created_at: '2026-12-28 20:01:00',
      items: [{ id: 3, product_id: 1, name: 'muzzarella', qty: 3, note: null }],
    },
    {
      id: 3,
      session_id: 3,
      number: 1,
      status: 'ready',
      tables_label: 'Mesa 3',
      note: null,
      printed: false,
      printed_at: null,
      created_at: '2026-12-28 19:50:00',
      items: [{ id: 4, product_id: 1, name: 'Muzzarella', qty: 10, note: null }],
    },
  ];

  const summary = buildAllDaySummary(rounds);
  assert.deepEqual(summary, [
    { name: 'Muzzarella', qty: 5 },
    { name: 'Napolitana', qty: 1 },
  ]);
});

test('detectKdsChannel clasifica badges por canal correctamente', () => {
  assert.equal(detectKdsChannel('🌐 Web #14').channel, 'web');
  assert.equal(detectKdsChannel('🛵 Delivery #22').channel, 'delivery');
  assert.equal(detectKdsChannel('🛍️ Llevar #8 ✓').channel, 'llevar');
  assert.equal(detectKdsChannel('Mesa 4').channel, 'mesa');
  assert.equal(detectKdsChannel('12+13').channel, 'mesa');
  assert.equal(detectKdsChannel('Mostrador #3').channel, 'mostrador');
});
