<?php
namespace Pizzalog\Controllers;

use Pizzalog\Core\Database;
use Pizzalog\Core\Request;
use Pizzalog\Core\Response;
use Pizzalog\Services\OrderService;
use Pizzalog\Services\SaleService;

/**
 * Pedidos de delivery, agnósticos al canal.
 *
 * Ciclo de vida: received → confirmed → preparing → on_the_way → delivered.
 * 'cancelled' es alcanzable desde cualquier estado no final.
 * El pedido NO toca stock ni facturación hasta concretarse: al "completar"
 * genera una venta (vía SaleService) con el canal correspondiente y, recién
 * ahí, descuenta stock. Así un pedido cancelado no afecta reportes ni stock.
 */
class OrderController
{
    private const CHANNELS = ['web', 'whatsapp', 'pedidosya', 'rappi', 'phone', 'counter', 'delivery', 'takeaway'];
    private const PAYMENT_METHODS = ['cash', 'card', 'transfer', 'mp', 'other'];

    /** Orden del flujo; sirve para validar que el estado solo avance. */
    private const FLOW = [
        'received'   => 0,
        'confirmed'  => 1,
        'preparing'  => 2,
        'on_the_way' => 3,
        'delivered'  => 4,
    ];

    private SaleService $sales;
    private OrderService $orders;

    public function __construct()
    {
        $this->sales  = new SaleService();
        $this->orders = new OrderService();
    }

    /** GET /orders?status=&channel=&from=&to=&limit=&offset= */
    public function index(Request $req): void
    {
        $where  = ['o.business_id = ?'];
        $params = [(int) $req->auth['business_id']];

        if (!empty($req->query['status'])) {
            $where[]  = 'o.status = ?';
            $params[] = $req->query['status'];
        }
        if (!empty($req->query['channel'])) {
            $where[]  = 'o.channel = ?';
            $params[] = $req->query['channel'];
        }
        if (!empty($req->query['from'])) {
            $where[]  = 'o.created_at >= ?';
            $params[] = $req->query['from'] . ' 00:00:00';
        }
        if (!empty($req->query['to'])) {
            $where[]  = 'o.created_at <= ?';
            $params[] = $req->query['to'] . ' 23:59:59';
        }
        if (!empty($req->query['driver_id'])) {
            $where[]  = 'o.delivery_driver_id = ?';
            $params[] = (int) $req->query['driver_id'];
        }

        $limit  = min(max((int) ($req->query['limit'] ?? 100), 1), 300);
        $offset = max((int) ($req->query['offset'] ?? 0), 0);

        $sql = 'SELECT o.id, o.order_number, o.channel, o.status, o.customer_name,
                       o.customer_phone, o.address, o.delivery_fee, o.items_total,
                       o.total, o.payment_method, o.notes, o.sale_id, o.delivery_driver_id,
                       dd.name AS delivery_driver_name, o.created_at
                  FROM orders o
             LEFT JOIN delivery_drivers dd ON dd.id = o.delivery_driver_id
                 WHERE ' . implode(' AND ', $where) . '
                 ORDER BY o.created_at DESC
                 LIMIT ' . $limit . ' OFFSET ' . $offset;

        $stmt = Database::pdo()->prepare($sql);
        $stmt->execute($params);
        Response::ok(['orders' => array_map([$this, 'castOrder'], $stmt->fetchAll())]);
    }

    /** GET /orders/{id} */
    public function show(Request $req): void
    {
        $order = $this->findOwned((int) $req->auth['business_id'], (int) $req->param('id'));
        Response::ok(['order' => $this->withItems($order)]);
    }

    /** PUT /orders/{id}/assign-driver   Body: { delivery_driver_id: int|null } */
    public function assignDriver(Request $req): void
    {
        $bid   = (int) $req->auth['business_id'];
        $id    = (int) $req->param('id');
        $this->findOwned($bid, $id);

        $driverId = $req->input('delivery_driver_id');
        $driverId = ($driverId !== null && $driverId !== '' && (int) $driverId > 0) ? (int) $driverId : null;

        if ($driverId !== null) {
            $check = Database::pdo()->prepare(
                'SELECT id FROM delivery_drivers WHERE id = ? AND business_id = ? LIMIT 1'
            );
            $check->execute([$driverId, $bid]);
            if (!$check->fetch()) {
                Response::error('Cadete no encontrado en este negocio', 422);
            }
        }

        Database::pdo()
            ->prepare('UPDATE orders SET delivery_driver_id = ? WHERE id = ? AND business_id = ?')
            ->execute([$driverId, $id, $bid]);

        Response::ok(['order' => $this->withItems($this->findOwned($bid, $id))]);
    }

    /**
     * POST /orders
     * Body: { channel, customer_name?, customer_phone?, address?, delivery_fee?,
     *         payment_method?, notes?, items: [ { product_id, quantity, unit_price?, notes? } ] }
     */
    public function store(Request $req): void
    {
        $bid    = (int) $req->auth['business_id'];
        $userId = (int) $req->auth['user_id'];

        $channel = (string) $req->input('channel', 'phone');
        if (!in_array($channel, self::CHANNELS, true)) {
            Response::error('Canal inválido', 422);
        }

        $rawMethod = $req->input('payment_method');
        $paymentMethod = ($rawMethod !== null && $rawMethod !== '')
            ? SaleController::normalizePaymentMethod((string) $rawMethod)
            : null;

        $deliveryFee = $req->input('delivery_fee', 0);
        if (!is_numeric($deliveryFee) || (float) $deliveryFee < 0) {
            Response::error('El costo de envío debe ser un número positivo', 422);
        }
        $deliveryFee = (float) $deliveryFee;

        $items = $req->input('items');
        if (!is_array($items) || $items === []) {
            Response::error('El pedido debe tener al menos un ítem', 422);
        }

        // Validar ítems y cargar productos.
        $productIds = [];
        foreach ($items as $it) {
            $pid = (int) ($it['product_id'] ?? 0);
            $qty = $it['quantity'] ?? null;
            if ($pid <= 0 || !is_numeric($qty) || (float) $qty <= 0) {
                Response::error('Cada ítem necesita product_id y quantity mayor a 0', 422);
            }
            $productIds[] = $pid;
        }
        $products = $this->loadProducts($bid, array_values(array_unique($productIds)));
        foreach (array_unique($productIds) as $pid) {
            if (!isset($products[$pid])) {
                Response::error("El producto #$pid no existe en este negocio", 422);
            }
        }

        $lines      = [];
        $itemsTotal = 0.0;
        foreach ($items as $it) {
            $pid       = (int) $it['product_id'];
            $qty       = (float) $it['quantity'];
            $product   = $products[$pid];
            $unitPrice = (isset($it['unit_price']) && is_numeric($it['unit_price']))
                ? (float) $it['unit_price']
                : (float) $product['price'];
            $lineTotal  = round($unitPrice * $qty, 2);
            $itemsTotal += $lineTotal;
            $lines[]    = [
                'product_id'   => $pid,
                'product_name' => $product['name'],
                'unit_price'   => $unitPrice,
                'quantity'     => $qty,
                'line_total'   => $lineTotal,
                'notes'        => isset($it['notes']) ? (trim((string) $it['notes']) ?: null) : null,
            ];
        }
        $itemsTotal = round($itemsTotal, 2);
        $total      = round($itemsTotal + $deliveryFee, 2);

        $pdo = Database::pdo();
        $pdo->beginTransaction();
        try {
            $orderId = $this->orders->create(
                $bid, $channel, $lines, $deliveryFee,
                trim((string) $req->input('customer_name', '')) ?: null,
                trim((string) $req->input('customer_phone', '')) ?: null,
                trim((string) $req->input('address', '')) ?: null,
                $paymentMethod,
                trim((string) $req->input('notes', '')) ?: null,
                $userId
            );
            $pdo->commit();
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }

        $created = $this->withItems($this->findOwned($bid, $orderId));
        if ((bool) $req->input('send_to_kitchen', false)) {
            Database::pdo()
                ->prepare('UPDATE orders SET status = "confirmed" WHERE id = ? AND business_id = ?')
                ->execute([$orderId, $bid]);
            $created = $this->withItems($this->findOwned($bid, $orderId));
            $this->dispatchOrderToKitchen($bid, $userId, $created);
        }

        Response::ok(['order' => $created], 201);
    }

    /** PUT /orders/{id}/status   Body: { status }  (avanzar el flujo o cancelar) */
    public function updateStatus(Request $req): void
    {
        $bid    = (int) $req->auth['business_id'];
        $userId = (int) $req->auth['user_id'];
        $id     = (int) $req->param('id');
        $order  = $this->findOwned($bid, $id);

        $status = (string) $req->input('status', '');

        if ($status === 'delivered') {
            Response::error('Para concretar el pedido usá /orders/{id}/complete', 422);
        }
        if ($status === 'cancelled') {
            $this->doCancel($bid, $id, $order);
            Response::ok(['order' => $this->withItems($this->findOwned($bid, $id))]);
        }
        if (!isset(self::FLOW[$status])) {
            Response::error('Estado inválido', 422);
        }
        if (in_array($order['status'], ['delivered', 'cancelled'], true)) {
            Response::error('El pedido ya está finalizado', 422);
        }
        if (self::FLOW[$status] <= self::FLOW[$order['status']]) {
            Response::error('El estado solo puede avanzar', 422);
        }

        Database::pdo()
            ->prepare('UPDATE orders SET status = ? WHERE id = ? AND business_id = ?')
            ->execute([$status, $id, $bid]);

        $updated = $this->withItems($this->findOwned($bid, $id));
        if (in_array($status, ['confirmed', 'preparing'], true)) {
            $this->dispatchOrderToKitchen($bid, $userId, $updated, $status === 'preparing' ? 'preparing' : 'pending');
        }

        Response::ok(['order' => $updated]);
    }

    /**
     * POST /orders/{id}/complete   Body: { payment_method? }
     * Concreta el pedido: genera la venta (con el canal del pedido), descuenta
     * stock y lo marca como entregado. El costo de envío entra como una línea.
     */
    public function complete(Request $req): void
    {
        $bid    = (int) $req->auth['business_id'];
        $userId = (int) $req->auth['user_id'];
        $id     = (int) $req->param('id');
        $order  = $this->findOwned($bid, $id);

        if ($order['status'] === 'cancelled') {
            Response::error('El pedido está cancelado', 422);
        }
        if ($order['sale_id'] !== null) {
            Response::error('El pedido ya fue concretado', 422);
        }

        $rawMethod     = $req->input('payment_method') ?: $order['payment_method'] ?: 'cash';
        $paymentMethod = SaleController::normalizePaymentMethod((string) $rawMethod);

        // Cargar ítems del pedido + el track_stock actual de cada producto.
        $stmt = Database::pdo()->prepare(
            'SELECT oi.product_id, oi.product_name, oi.unit_price, oi.quantity, oi.line_total,
                    oi.notes, p.track_stock
               FROM order_items oi
          LEFT JOIN products p ON p.id = oi.product_id
              WHERE oi.order_id = ?'
        );
        $stmt->execute([$id]);

        $lines = [];
        foreach ($stmt->fetchAll() as $r) {
            $lines[] = [
                'product_id'   => $r['product_id'] !== null ? (int) $r['product_id'] : null,
                'product_name' => $r['product_name'],
                'unit_price'   => (float) $r['unit_price'],
                'quantity'     => (float) $r['quantity'],
                'line_total'   => (float) $r['line_total'],
                'note'         => $r['notes'] ?? null,
                'track_stock'  => (int) ($r['track_stock'] ?? 0) === 1,
            ];
        }

        // El costo de envío se factura como una línea más (sin producto, sin stock).
        if ((float) $order['delivery_fee'] > 0) {
            $lines[] = [
                'product_id'   => null,
                'product_name' => 'Envío',
                'unit_price'   => (float) $order['delivery_fee'],
                'quantity'     => 1.0,
                'line_total'   => (float) $order['delivery_fee'],
                'track_stock'  => false,
            ];
        }

        $pdo = Database::pdo();
        $csStmt = $pdo->prepare(
            'SELECT id FROM cash_sessions WHERE business_id = ? AND status = "open" ORDER BY opened_at DESC LIMIT 1'
        );
        $csStmt->execute([$bid]);
        $csId = $csStmt->fetchColumn();
        $cashSessionId = $csId !== false ? (int) $csId : null;

        $pdo->beginTransaction();
        try {
            $saleId = $this->sales->create(
                $bid, $userId, $lines, $paymentMethod, 0.0,
                $order['channel'], $cashSessionId, null,
                'Pedido #' . $order['order_number']
            );

            $pdo->prepare(
                'UPDATE orders SET status = "delivered", sale_id = ?, payment_method = ?
                  WHERE id = ? AND business_id = ?'
            )->execute([$saleId, $paymentMethod, $id, $bid]);

            $pdo->commit();
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }

        $this->syncOrderKitchenRoundStatus($bid, $order, 'served');

        Response::ok([
            'order'   => $this->withItems($this->findOwned($bid, $id)),
            'sale_id' => $saleId,
        ]);
    }

    /** POST /orders/{id}/cancel */
    public function cancel(Request $req): void
    {
        $bid   = (int) $req->auth['business_id'];
        $id    = (int) $req->param('id');
        $order = $this->findOwned($bid, $id);
        $this->doCancel($bid, $id, $order);

        Response::ok(['order' => $this->withItems($this->findOwned($bid, $id))]);
    }

    // -----------------------------------------------------------------

    private function doCancel(int $bid, int $id, array $order): void
    {
        if ($order['status'] === 'delivered' || $order['sale_id'] !== null) {
            Response::error('No se puede cancelar un pedido ya concretado', 422);
        }
        if ($order['status'] === 'cancelled') {
            Response::error('El pedido ya está cancelado', 422);
        }
        Database::pdo()
            ->prepare('UPDATE orders SET status = "cancelled" WHERE id = ? AND business_id = ?')
            ->execute([$id, $bid]);
        $this->syncOrderKitchenRoundStatus($bid, $order, 'cancelled');
    }

    private function findOwned(int $bid, int $id): array
    {
        $stmt = Database::pdo()->prepare(
            'SELECT o.id, o.order_number, o.channel, o.status, o.customer_name, o.customer_phone, o.address,
                    o.delivery_fee, o.items_total, o.total, o.payment_method, o.notes, o.sale_id,
                    o.delivery_driver_id, dd.name AS delivery_driver_name, dd.phone AS delivery_driver_phone,
                    o.created_at
               FROM orders o
          LEFT JOIN delivery_drivers dd ON dd.id = o.delivery_driver_id
              WHERE o.id = ? AND o.business_id = ? LIMIT 1'
        );
        $stmt->execute([$id, $bid]);
        $order = $stmt->fetch();

        if (!$order) {
            Response::error('Pedido no encontrado', 404);
        }
        return $order;
    }

    private function withItems(array $order): array
    {
        $order = $this->castOrder($order);
        $stmt  = Database::pdo()->prepare(
            'SELECT id, product_id, product_name, unit_price, quantity, line_total, notes
               FROM order_items WHERE order_id = ? ORDER BY id'
        );
        $stmt->execute([(int) $order['id']]);

        $order['items'] = array_map(static function (array $i): array {
            $i['id']         = (int) $i['id'];
            $i['product_id'] = $i['product_id'] !== null ? (int) $i['product_id'] : null;
            $i['unit_price'] = (float) $i['unit_price'];
            $i['quantity']   = (float) $i['quantity'];
            $i['line_total'] = (float) $i['line_total'];
            return $i;
        }, $stmt->fetchAll());

        return $order;
    }

    private function castOrder(array $o): array
    {
        $o['id']                    = (int) $o['id'];
        $o['order_number']          = $o['order_number'] !== null ? (int) $o['order_number'] : null;
        $o['sale_id']               = $o['sale_id'] !== null ? (int) $o['sale_id'] : null;
        $o['delivery_driver_id']    = isset($o['delivery_driver_id']) && $o['delivery_driver_id'] !== null
            ? (int) $o['delivery_driver_id']
            : null;
        $o['delivery_driver_name']  = $o['delivery_driver_name'] ?? null;
        $o['delivery_driver_phone'] = $o['delivery_driver_phone'] ?? null;
        foreach (['delivery_fee', 'items_total', 'total'] as $k) {
            $o[$k] = (float) $o[$k];
        }
        return $o;
    }

    /** @param int[] $ids @return array<int, array> */
    private function loadProducts(int $bid, array $ids): array
    {
        if ($ids === []) {
            return [];
        }
        $placeholders = implode(',', array_fill(0, count($ids), '?'));
        $stmt = Database::pdo()->prepare(
            "SELECT id, name, price, track_stock
               FROM products WHERE business_id = ? AND id IN ($placeholders)"
        );
        $stmt->execute(array_merge([$bid], $ids));

        $map = [];
        foreach ($stmt->fetchAll() as $row) {
            $map[(int) $row['id']] = $row;
        }
        return $map;
    }

    private function buildOrderKitchenPrefix(array $order): string
    {
        $num = $order['order_number'] ?? $order['id'];
        return match ($order['channel'] ?? 'delivery') {
            'takeaway'  => "🛍️ Llevar #$num",
            'web'       => "🌐 Web #$num",
            'whatsapp'  => "💬 WhatsApp #$num",
            'pedidosya' => "🛵 PedidosYa #$num",
            'rappi'     => "🛵 Rappi #$num",
            default     => "🛵 Delivery #$num",
        };
    }

    /**
     * Genera (o actualiza) una ronda en cocina (KDS) para un pedido confirmado/en preparación.
     * Se crea siempre —incluso si el local usa hoy comandas en papel— para que el KDS
     * muestre el pedido al instante y se limpie automáticamente al entregarlo o cancelarlo.
     */
    private function dispatchOrderToKitchen(int $bid, int $userId, array $order, string $initialStatus = 'pending'): void
    {
        $items = $order['items'] ?? [];
        if (!is_array($items) || $items === []) {
            return;
        }

        $pdo = Database::pdo();
        $prefix = $this->buildOrderKitchenPrefix($order);
        $customerSuffix = !empty($order['customer_name']) ? ' · ' . mb_substr((string) $order['customer_name'], 0, 30) : '';
        $label = $prefix . $customerSuffix;

        try {
            // Chequear coincidencia exacta de pedido (evita colisión #1 con #10)
            $existsStmt = $pdo->prepare(
                'SELECT id FROM table_sessions
                  WHERE business_id = ?
                    AND status != "cancelled"
                    AND (label = ? OR label LIKE ?)
                  ORDER BY id DESC LIMIT 1'
            );
            $existsStmt->execute([$bid, $prefix, $prefix . ' · %']);
            $existingSessionId = $existsStmt->fetchColumn();
            if ($existingSessionId) {
                if ($initialStatus === 'preparing') {
                    $pdo->prepare(
                        'UPDATE table_rounds SET status = "preparing"
                          WHERE business_id = ? AND session_id = ? AND status = "pending"'
                    )->execute([$bid, (int) $existingSessionId]);
                }
                return;
            }

            $noteParts = array_filter([
                !empty($order['address']) ? 'Dir: ' . $order['address'] : null,
                !empty($order['notes']) ? (string) $order['notes'] : null,
            ]);
            $note = $noteParts !== [] ? mb_substr(implode(' · ', $noteParts), 0, 255) : null;

            $pdo->prepare(
                'INSERT INTO table_sessions (business_id, status, party_size, label, opened_by, closed_at, note)
                 VALUES (?, "closed", NULL, ?, ?, NOW(), ?)'
            )->execute([$bid, $label, $userId, $note]);
            $sessionId = (int) $pdo->lastInsertId();

            $roundStatus = in_array($initialStatus, ['pending', 'preparing'], true) ? $initialStatus : 'pending';
            $pdo->prepare(
                'INSERT INTO table_rounds (business_id, session_id, number, status, note, created_by)
                 VALUES (?, ?, 1, ?, ?, ?)'
            )->execute([$bid, $sessionId, $roundStatus, $note, $userId]);
            $roundId = (int) $pdo->lastInsertId();

            $itemStmt = $pdo->prepare(
                'INSERT INTO table_round_items
                    (business_id, session_id, round_id, product_id, variant_id, name, qty, unit_price, note, status)
                 VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, "ordered")'
            );
            foreach ($items as $it) {
                $itemStmt->execute([
                    $bid,
                    $sessionId,
                    $roundId,
                    $it['product_id'] ?? null,
                    $it['product_name'],
                    max(1, (int) round((float) ($it['quantity'] ?? 1))),
                    (float) ($it['unit_price'] ?? 0),
                    !empty($it['notes']) ? (string) $it['notes'] : null,
                ]);
            }
        } catch (\Throwable $e) {
            error_log('dispatchOrderToKitchen falló: ' . $e->getMessage());
        }
    }

    /** Sincroniza el cierre/cancelación del pedido con su ronda en KDS para no acumular comandas viejas. */
    private function syncOrderKitchenRoundStatus(int $bid, array $order, string $targetStatus): void
    {
        try {
            $pdo = Database::pdo();
            $prefix = $this->buildOrderKitchenPrefix($order);
            $stmt = $pdo->prepare(
                'SELECT id FROM table_sessions
                  WHERE business_id = ?
                    AND (label = ? OR label LIKE ?)
                  ORDER BY id DESC LIMIT 1'
            );
            $stmt->execute([$bid, $prefix, $prefix . ' · %']);
            $sessionId = $stmt->fetchColumn();
            if (!$sessionId) {
                return;
            }
            $pdo->prepare(
                'UPDATE table_rounds SET status = ?
                  WHERE business_id = ? AND session_id = ? AND status NOT IN ("served", "cancelled")'
            )->execute([$targetStatus, $bid, (int) $sessionId]);
        } catch (\Throwable $e) {
            error_log('syncOrderKitchenRoundStatus falló: ' . $e->getMessage());
        }
    }
}
