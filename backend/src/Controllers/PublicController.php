<?php
namespace Pizzalog\Controllers;

use DateTimeImmutable;
use Pizzalog\Core\Database;
use Pizzalog\Core\ProductVisibility;
use Pizzalog\Core\Request;
use Pizzalog\Core\Response;
use Pizzalog\Repositories\BusinessRepository;
use Pizzalog\Repositories\ComboRepository;
use Pizzalog\Repositories\VariantRepository;
use Pizzalog\Services\OrderService;

/**
 * Endpoints PÚBLICOS (sin token). El negocio se identifica por su slug.
 *
 * Solo exponen datos públicos (menú) y crean pedidos de canal 'web'. Los
 * precios SIEMPRE se toman del servidor, nunca del cliente. El pedido entra
 * como 'received' y no afecta stock ni facturación hasta que el local lo
 * confirme y concrete desde el panel.
 *
 * Visibilidad (migración 011):
 *   - show_online = 0  → no sale nunca por acá (existe solo para el TPV/salón).
 *   - is_secret = 1    → no sale en /menu, sí en /menu/secreta.
 *   - visible_days/from/until → `is_available_now`; se sigue mostrando, pero
 *     atenuado, y el checkout lo rechaza.
 * Horario (migración 012): gatea el PEDIDO, no la carta.
 */
class PublicController
{
    private const PAYMENT_METHODS = ['cash', 'card', 'transfer', 'mp'];

    private const BUSINESS_FIELDS = 'id, name, slug, phone, address, google_maps_url, description,
                                     logo_url, theme, accepts_online_orders,
                                     transfer_alias, card_surcharge_pct,
                                     pay_methods_pickup, pay_methods_delivery';

    private const PRODUCT_FIELDS = 'p.id, p.category_id, p.sort_order, p.name, p.description, p.price, p.image_url,
                                    p.has_variants, p.is_combo, p.is_open_price, p.is_combinable, p.is_vegan_opt, p.badge_text,
                                    p.visible_days, p.visible_from, p.visible_until, p.show_in_salon';

    private OrderService $orders;
    private VariantRepository $variants;
    private ComboRepository $combos;
    private BusinessRepository $businesses;

    public function __construct()
    {
        CategoryController::ensureSchema();
        ProductController::ensureColumns();
        $this->orders     = new OrderService();
        $this->variants   = new VariantRepository();
        $this->combos     = new ComboRepository();
        $this->businesses = new BusinessRepository();
    }

    /** GET /public/{slug}/menu */
    public function menu(Request $req): void
    {
        $mode = (string) ($req->query['mode'] ?? '');
        $this->respondMenu((string) $req->param('slug'), false, $mode);
    }

    /**
     * GET /public/{slug}/menu/secreta
     * Solo los productos con is_secret = 1. Mismo shape que menu(). No se
     * linkea desde la carta pública: es un link que se comparte por fuera.
     */
    public function secretMenu(Request $req): void
    {
        $mode = (string) ($req->query['mode'] ?? '');
        $this->respondMenu((string) $req->param('slug'), true, $mode);
    }

    private function respondMenu(string $slug, bool $secret, string $mode = ''): void
    {
        $business = $this->businessBySlug($slug);
        $bid      = (int) $business['id'];
        $now      = new DateTimeImmutable('now');
        $pdo      = Database::pdo();

        try {
            $cats = $pdo->prepare(
                'SELECT id, name, sort_order, COALESCE(allows_extras, 0) AS allows_extras, target_category_ids FROM categories
                  WHERE business_id = ? AND is_active = 1
                  ORDER BY sort_order, name'
            );
            $cats->execute([$bid]);
            $catRows = $cats->fetchAll();
        } catch (\Throwable) {
            $cats = $pdo->prepare(
                'SELECT id, name, sort_order FROM categories
                  WHERE business_id = ? AND is_active = 1
                  ORDER BY sort_order, name'
            );
            $cats->execute([$bid]);
            $catRows = $cats->fetchAll();
        }

        $extraWhere = '';
        if ($mode === 'mesa' || $mode === 'salon') {
            $extraWhere = ' AND (p.show_in_salon = 1 OR p.show_in_salon IS NULL)';
        }

        try {
            $prods = $pdo->prepare(
                'SELECT ' . self::PRODUCT_FIELDS . '
                   FROM products p
              LEFT JOIN categories c ON c.id = p.category_id
                  WHERE p.business_id = ? AND p.is_active = 1 AND p.show_online = 1 AND p.is_available = 1 AND p.is_secret = ?' . $extraWhere . '
                  ORDER BY COALESCE(c.sort_order, 999999) ASC, c.name ASC, p.sort_order ASC, p.id ASC'
            );
            $prods->execute([$bid, $secret ? 1 : 0]);
            $prodRows = $prods->fetchAll();
        } catch (\Throwable) {
            $fallbackFields = 'p.id, p.category_id, p.sort_order, p.name, p.description, p.price, p.image_url,
                               p.has_variants, p.is_combo, p.is_open_price, p.is_vegan_opt, p.badge_text,
                               p.visible_days, p.visible_from, p.visible_until';
            $prods = $pdo->prepare(
                'SELECT ' . $fallbackFields . '
                   FROM products p
              LEFT JOIN categories c ON c.id = p.category_id
                  WHERE p.business_id = ? AND p.is_active = 1 AND p.show_online = 1 AND p.is_available = 1 AND p.is_secret = ?
                  ORDER BY COALESCE(c.sort_order, 999999) ASC, c.name ASC, p.sort_order ASC, p.id ASC'
            );
            $prods->execute([$bid, $secret ? 1 : 0]);
            $prodRows = $prods->fetchAll();
        }

        $socialLinks = [];
        try {
            $socialLinks = array_map(static fn (array $l): array => [
                'platform' => $l['platform'],
                'url'      => $l['url'],
            ], $this->businesses->socialLinks($bid));
        } catch (\Throwable) {}

        $hours = [];
        try {
            $hours = $this->businesses->hours($bid);
        } catch (\Throwable) {}

        $isOpenForOrders = true;
        try {
            $isOpenForOrders = $this->businesses->isOpenForOrders($business, $now);
        } catch (\Throwable) {}

        Response::ok([
            'business' => [
                'name'              => $business['name'],
                'slug'              => $business['slug'],
                'phone'             => $business['phone'],
                'address'           => $business['address'],
                'google_maps_url'   => $business['google_maps_url'],
                'description'       => $business['description'],
                'logo_url'          => $business['logo_url'],
                'theme'             => $business['theme'] !== null
                    ? json_decode((string) $business['theme'], true)
                    : null,
                'social_links'      => $socialLinks,
                'is_open_for_orders' => $isOpenForOrders,
                'hours'              => $hours,
                'transfer_alias'     => $business['transfer_alias'],
                'card_surcharge_pct' => (float) $business['card_surcharge_pct'],
                'pay_methods_pickup'   => $this->decodeMethods($business['pay_methods_pickup']),
                'pay_methods_delivery' => $this->decodeMethods($business['pay_methods_delivery']),
            ],
            'categories' => array_map(static fn (array $c): array => [
                'id'         => (int) $c['id'],
                'name'       => $c['name'],
                'sort_order' => (int) $c['sort_order'],
                'allows_extras' => isset($c['allows_extras']) ? (int) $c['allows_extras'] : 0,
                'target_category_ids' => !empty($c['target_category_ids']) ? json_decode($c['target_category_ids'], true) : null,
            ], $catRows),
            'products' => $this->buildMenuProducts($bid, $prodRows, $now),
        ]);
    }

    private function buildMenuProducts(int $bid, array $rows, DateTimeImmutable $now): array
    {
        $out = [];
        foreach ($rows as $p) {
            $item = [
                'id'               => (int) $p['id'],
                'category_id'      => $p['category_id'] !== null ? (int) $p['category_id'] : null,
                'sort_order'       => (int) $p['sort_order'],
                'name'             => $p['name'],
                'description'      => $p['description'],
                'price'            => (float) $p['price'],
                'image_url'        => $p['image_url'],
                'has_variants'     => (int) $p['has_variants'],
                'is_combo'         => (int) $p['is_combo'],
                'is_open_price'    => (int) $p['is_open_price'],
                'is_vegan_opt'     => (int) $p['is_vegan_opt'],
                'badge_text'       => $p['badge_text'],
                'show_in_salon'    => (int) ($p['show_in_salon'] ?? 1),
                'is_available_now' => ProductVisibility::isVisibleNow($p, $now),
            ];
            if ((int) $p['has_variants'] === 1) {
                try {
                    $data = $this->variants->forProduct($bid, (int) $p['id']);
                    $item['options']  = $data['options'];
                    $item['variants'] = $data['variants'];
                } catch (\Throwable) {
                    $item['options']  = [];
                    $item['variants'] = [];
                }
            }
            if ((int) $p['is_combo'] === 1) {
                try {
                    $item['combo'] = $this->combos->forProduct($bid, (int) $p['id']);
                } catch (\Throwable) {
                    $item['combo'] = ['groups' => []];
                }
            }
            $out[] = $item;
        }
        return $out;
    }

    /**
     * POST /public/{slug}/orders
     * Body: { customer_name, customer_phone, address?, payment_method?, notes?,
     *         items: [ { product_id, quantity, notes?,
     *                    combo_selections?: [{ group_id, product_ids: number[] }] } ] }
     */
    public function createOrder(Request $req): void
    {
        $business = $this->businessBySlug((string) $req->param('slug'));
        $bid      = (int) $business['id'];
        $now      = new DateTimeImmutable('now');

        // El horario gatea en el SERVIDOR, no solo en la UI: la carta se puede
        // seguir viendo y el WhatsApp manual sigue andando, pero el checkout no.
        if (!$this->businesses->isOpenForOrders($business, $now)) {
            Response::error('El local no está aceptando pedidos en este momento', 422);
        }

        $name  = trim((string) $req->input('customer_name', ''));
        $phone = trim((string) $req->input('customer_phone', ''));
        if ($name === '' || $phone === '') {
            Response::error('Nombre y teléfono son obligatorios', 422);
        }

        // La modalidad viene del checkout: 'pickup' (retiro) o 'delivery'.
        // Con delivery la dirección es obligatoria. El método de pago tiene
        // que estar entre los que el negocio acepta para esa modalidad — se
        // valida en el servidor, no alcanza con esconderlo en la UI.
        $mode = $req->input('fulfillment') === 'delivery' ? 'delivery' : 'pickup';
        $address = trim((string) $req->input('address', ''));
        if ($mode === 'delivery' && $address === '') {
            Response::error('Para envío a domicilio necesitamos la dirección', 422);
        }

        $allowed = $this->decodeMethods(
            $business[$mode === 'delivery' ? 'pay_methods_delivery' : 'pay_methods_pickup']
        );

        $paymentMethod = $req->input('payment_method');
        $paymentMethod = ($paymentMethod === '' || $paymentMethod === null)
            ? null
            : SaleController::normalizePaymentMethod((string) $paymentMethod);
        if ($paymentMethod !== null) {
            if (!in_array($paymentMethod, self::PAYMENT_METHODS, true)) {
                Response::error('Medio de pago inválido', 422);
            }
            if (!in_array($paymentMethod, $allowed, true)) {
                Response::error('Ese medio de pago no está disponible para la modalidad elegida', 422);
            }
        }

        $items = $req->input('items');
        if (!is_array($items) || $items === []) {
            Response::error('El pedido debe tener al menos un ítem', 422);
        }

        $productIds = [];
        foreach ($items as $it) {
            $pid = (int) ($it['product_id'] ?? 0);
            $qty = $it['quantity'] ?? null;
            if ($pid <= 0 || !is_numeric($qty) || (float) $qty <= 0) {
                Response::error('Cada ítem necesita product_id y quantity mayor a 0', 422);
            }
            $productIds[] = $pid;
            if (!empty($it['half_product_id'])) {
                $productIds[] = (int) $it['half_product_id'];
            }
            if (!empty($it['extra_product_ids']) && is_array($it['extra_product_ids'])) {
                foreach ($it['extra_product_ids'] as $eid) {
                    if ((int) $eid > 0) $productIds[] = (int) $eid;
                }
            }
        }

        $products = $this->loadOrderableProducts($bid, array_values(array_unique($productIds)));
        foreach (array_unique($productIds) as $pid) {
            if (!isset($products[$pid])) {
                Response::error('Hay un producto que ya no está disponible', 422);
            }
            if (!ProductVisibility::isVisibleNow($products[$pid], $now)) {
                Response::error(
                    sprintf('"%s" no está disponible en este horario', $products[$pid]['name']),
                    422
                );
            }
        }

        // Precios SIEMPRE del servidor (el cliente no puede manipularlos).
        //
        // Nota sobre variantes: order_items no tiene columna variant_id (a
        // diferencia de sale_items) — nunca la tuvo, ni antes de este prompt.
        // Sin tocar el esquema, la variante elegida se resuelve acá contra
        // VariantRepository y se hornea en el snapshot existente
        // (product_name = "Nombre · Label", unit_price = precio de la
        // variante), igual que ya se hace con el nombre y precio del producto.
        $lines = [];
        foreach ($items as $it) {
            $pid       = (int) $it['product_id'];
            $qty       = (float) $it['quantity'];
            $product   = $products[$pid];
            $name      = $product['name'];
            $unitPrice = (float) $product['price'];

            $variantId = isset($it['variant_id']) ? (int) $it['variant_id'] : null;
            if ($variantId !== null) {
                $variant = $this->findActiveVariant($bid, $pid, $variantId);
                if ($variant === null) {
                    Response::error(sprintf('La opción elegida de "%s" ya no está disponible', $name), 422);
                }
                $name      = $name . ' · ' . $variant['label'];
                $unitPrice = $variant['price'];
            } elseif ((int) $product['has_variants'] === 1) {
                Response::error(sprintf('Elegí una opción de "%s"', $name), 422);
            }

            // Mitad y Mitad (Half & Half)
            $halfId = !empty($it['half_product_id']) ? (int) $it['half_product_id'] : null;
            if ($halfId !== null && isset($products[$halfId])) {
                $halfProd  = $products[$halfId];
                $name      = 'Pizza 1/2 ' . $product['name'] . ' + 1/2 ' . $halfProd['name'];
                $unitPrice = max($unitPrice, (float) $halfProd['price']);
            }

            if (!empty($it['extra_product_ids']) && is_array($it['extra_product_ids'])) {
                $extraNames = [];
                foreach ($it['extra_product_ids'] as $eid) {
                    $eid = (int) $eid;
                    if (isset($products[$eid])) {
                        $extraNames[] = $products[$eid]['name'];
                        $unitPrice += (float) $products[$eid]['price'];
                    }
                }
                if ($extraNames !== []) {
                    $name .= ' (+ ' . implode(', ', $extraNames) . ')';
                }
            }
            $lineTotal = round($unitPrice * $qty, 2);

            $selections = $it['combo_selections'] ?? null;
            if ((int) $product['is_combo'] === 1 && !is_array($selections)) {
                Response::error(sprintf('Elegí las opciones de "%s"', $name), 422);
            }

            $lines[] = [
                'product_id'       => $pid,
                'product_name'     => $name,
                'unit_price'       => $unitPrice,
                'quantity'         => $qty,
                'line_total'       => $lineTotal,
                'notes'            => isset($it['notes']) ? (trim((string) $it['notes']) ?: null) : null,
                'combo_selections' => is_array($selections) ? $selections : null,
            ];
        }

        $pdo = Database::pdo();
        $pdo->beginTransaction();
        try {
            // delivery_fee = 0: el envío lo define el local al confirmar.
            $orderId = $this->orders->create(
                $bid, 'web', $lines, 0.0, $name, $phone,
                $address ?: null,
                $paymentMethod,
                trim((string) $req->input('notes', '')) ?: null,
                null
            );
            $pdo->commit();
        } catch (\DomainException $e) {
            $pdo->rollBack();
            Response::error($e->getMessage(), 422);
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }

        $order = $this->orderSummary($bid, $orderId);
        Response::ok([
            'order'        => $order,
            'whatsapp_url' => $this->whatsappUrl($business, $order),
        ], 201);
    }

    /**
     * POST /public/{slug}/external-order
     * Recibe pedidos enviados desde una carta externa (ej. carta.arrabbiatapizzas.com.ar o track.php)
     * en simultáneo con el envío a WhatsApp. Acepta ítems con nombre y precio directos y los vincula
     * automáticamente con el catálogo de Pizzalog si coinciden en nombre, además de guardar el cliente por teléfono.
     */
    public function externalOrder(Request $req): void
    {
        $business = $this->businessBySlug((string) $req->param('slug'));
        $bid      = (int) $business['id'];
        $pdo      = Database::pdo();

        $customerName = trim((string) ($req->input('customer_name') ?? $req->input('name') ?? $req->input('nombre') ?? ''));
        $customerPhone = trim((string) ($req->input('customer_phone') ?? $req->input('phone') ?? $req->input('telefono') ?? $req->input('whatsapp') ?? ''));
        $address = trim((string) ($req->input('address') ?? $req->input('direccion') ?? $req->input('domicilio') ?? ''));
        $deliveryType = strtolower(trim((string) ($req->input('delivery_type') ?? $req->input('fulfillment') ?? $req->input('modalidad') ?? '')));
        $pickupTime = trim((string) ($req->input('pickup_time') ?? $req->input('horario') ?? ''));
        $rawNotes = trim((string) ($req->input('notes') ?? $req->input('nota') ?? $req->input('comentarios') ?? ''));
        $deliveryFee = max(0.0, (float) ($req->input('delivery_fee') ?? $req->input('envio_costo') ?? 0));

        if ($customerName === '') {
            $customerName = $customerPhone !== '' ? ('Cliente ' . $customerPhone) : 'Cliente Carta Web';
        }

        $noteParts = [];
        if ($deliveryType !== '') {
            $noteParts[] = 'Modalidad: ' . ($deliveryType === 'delivery' || $deliveryType === 'envio' ? 'Envío a domicilio' : 'Retiro en local');
        }
        if ($pickupTime !== '') {
            $noteParts[] = 'Horario: ' . $pickupTime;
        }
        if ($rawNotes !== '') {
            $noteParts[] = $rawNotes;
        }
        $notes = $noteParts !== [] ? implode(' | ', $noteParts) : 'Pedido desde Carta Web';

        $rawPay = $req->input('payment_method')
            ?? $req->input('pago')
            ?? $req->input('forma_pago')
            ?? $req->input('metodo_pago')
            ?? $req->input('medio_pago')
            ?? $req->input('payment')
            ?? $req->input('pay_method');
        if (($rawPay === null || trim((string) $rawPay) === '') && $rawNotes !== '') {
            if (preg_match('/(?:forma de pago|m[eé]todo de pago|medio de pago|pago)\s*[:\-]\s*([^\|\n,;]+)/iu', $rawNotes, $pm)) {
                $rawPay = trim($pm[1]);
            }
        }
        $paymentMethod = ($rawPay === null || trim((string) $rawPay) === '')
            ? null
            : SaleController::normalizePaymentMethod((string) $rawPay);

        // Cargar productos activos del negocio para conciliar ítems de carta externa
        // (ej. "Margherita (+ Anchoas)" → "Pizza Margarita", "Cerveza Fermentum APA" → "Cerveza", "Torta Vasca" → "Tarta Vasca")
        $prodStmt = $pdo->prepare('SELECT id, name, price, has_variants FROM products WHERE business_id = ? AND is_active = 1');
        $prodStmt->execute([$bid]);
        $catalogIndex = $this->buildExternalCatalogIndex($prodStmt->fetchAll());

        $rawItems = $req->input('items');
        if (is_string($rawItems)) {
            $decoded = json_decode($rawItems, true);
            $rawItems = is_array($decoded) ? $decoded : [];
        }
        if (!is_array($rawItems)) {
            $rawItems = [];
        }

        $lines = [];
        foreach ($rawItems as $it) {
            if (is_string($it)) {
                $txt = trim($it);
                if ($txt === '') continue;
                $qty = 1.0;
                $name = $txt;
                if (preg_match('/^(\d+(?:[.,]\d+)?)\s*[xX×]\s*(.+)$/', $txt, $m)) {
                    $qty = max(0.1, (float) str_replace(',', '.', $m[1]));
                    $name = trim($m[2]);
                }
                $matched = $this->matchExternalCatalogProduct($name, $catalogIndex);
                $unitPrice = $matched ? (float) $matched['price'] : 0.0;
                $lines[] = [
                    'product_id'   => $matched ? (int) $matched['id'] : null,
                    'product_name' => mb_substr($name, 0, 180),
                    'unit_price'   => $unitPrice,
                    'quantity'     => $qty,
                    'line_total'   => round($unitPrice * $qty, 2),
                    'notes'        => null,
                ];
                continue;
            }
            if (!is_array($it)) continue;
            $name = trim((string) ($it['product_name'] ?? $it['name'] ?? $it['title'] ?? $it['pizza'] ?? $it['item'] ?? ''));
            if ($name === '') continue;
            $qty = max(0.1, (float) ($it['quantity'] ?? $it['qty'] ?? $it['cant'] ?? $it['count'] ?? 1));
            $pid = isset($it['product_id']) && (int) $it['product_id'] > 0 ? (int) $it['product_id'] : null;

            $matched = $this->matchExternalCatalogProduct($name, $catalogIndex);
            if ($pid === null && $matched) {
                $pid = (int) $matched['id'];
            }

            $rawPrice = $it['unit_price'] ?? $it['price'] ?? $it['precio'] ?? null;
            if ($rawPrice !== null && is_numeric($rawPrice)) {
                $unitPrice = max(0.0, (float) $rawPrice);
            } elseif (isset($it['line_total']) && is_numeric($it['line_total']) && $qty > 0) {
                $unitPrice = round(max(0.0, (float) $it['line_total']) / $qty, 2);
            } elseif ($matched) {
                $unitPrice = (float) $matched['price'];
            } else {
                $unitPrice = 0.0;
            }

            $itemNotes = trim((string) ($it['notes'] ?? $it['note'] ?? $it['obs'] ?? '')) ?: null;
            $lines[] = [
                'product_id'   => $pid,
                'product_name' => mb_substr($name, 0, 180),
                'unit_price'   => $unitPrice,
                'quantity'     => $qty,
                'line_total'   => round($unitPrice * $qty, 2),
                'notes'        => $itemNotes,
            ];
        }

        $declaredTotal = $req->input('total');
        if ($lines === [] && is_numeric($declaredTotal) && (float) $declaredTotal > 0) {
            $lines[] = [
                'product_id'   => null,
                'product_name' => 'Pedido Carta Web',
                'unit_price'   => (float) $declaredTotal,
                'quantity'     => 1.0,
                'line_total'   => (float) $declaredTotal,
                'notes'        => $notes,
            ];
        }

        if ($lines === []) {
            Response::error('El pedido debe contener al menos un ítem', 422);
        }

        // Si el pedido trajo un total general y los ítems vinieron sin precio unitario, ajustar el primer ítem o distribuir
        $sumLines = array_sum(array_column($lines, 'line_total'));
        if ($sumLines <= 0 && is_numeric($declaredTotal) && (float) $declaredTotal > 0) {
            $lines[0]['unit_price'] = round((float) $declaredTotal / $lines[0]['quantity'], 2);
            $lines[0]['line_total'] = round((float) $declaredTotal, 2);
        }

        $channel = !empty($req->input('channel')) ? (string) $req->input('channel') : 'web';

        $pdo->beginTransaction();
        try {
            $orderId = $this->orders->create(
                $bid,
                $channel,
                $lines,
                $deliveryFee,
                $customerName,
                $customerPhone !== '' ? $customerPhone : null,
                $address !== '' ? $address : null,
                $paymentMethod,
                $notes,
                null
            );
            $pdo->commit();
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }

        $order = $this->orderSummary($bid, $orderId);
        Response::ok([
            'ok'    => true,
            'order' => $order,
        ], 201);
    }

    /** GET /public/{slug}/table/{id} */
    public function tableInfo(Request $req): void
    {
        $business   = $this->businessBySlug((string) $req->param('slug'));
        $bid        = (int) $business['id'];
        $tableParam = trim((string) $req->param('id'));

        $stmt = Database::pdo()->prepare(
            'SELECT t.id, t.label, t.kind, t.capacity, a.name AS area_name
               FROM tables t
          LEFT JOIN table_areas a ON a.id = t.area_id
              WHERE t.business_id = ? AND (t.id = ? OR t.label = ?) AND t.is_active = 1
              LIMIT 1'
        );
        $stmt->execute([$bid, is_numeric($tableParam) ? (int) $tableParam : 0, $tableParam]);
        $table = $stmt->fetch();

        if (!$table) {
            Response::error('Mesa no encontrada o inactiva', 404);
        }

        Response::ok([
            'table' => [
                'id'        => (int) $table['id'],
                'label'     => $table['label'],
                'area_name' => $table['area_name'] ?? null,
                'kind'      => $table['kind'] ?? 'table',
                'capacity'  => (int) $table['capacity'],
            ],
            'business' => [
                'name' => $business['name'],
                'slug' => $business['slug'],
            ],
        ]);
    }

    /**
     * POST /public/{slug}/table-order
     * Body: { table_id, customer_name?, notes?, items: [ { product_id, quantity, variant_id?, half_product_id?, notes? } ] }
     */
    public function createTableOrder(Request $req): void
    {
        $business = $this->businessBySlug((string) $req->param('slug'));
        $bid      = (int) $business['id'];

        $tableId = (int) $req->input('table_id', 0);
        if ($tableId <= 0) {
            Response::error('Identificador de mesa inválido', 422);
        }

        $stmt = Database::pdo()->prepare(
            'SELECT id, label, is_active FROM tables WHERE id = ? AND business_id = ? AND is_active = 1 LIMIT 1'
        );
        $stmt->execute([$tableId, $bid]);
        $table = $stmt->fetch();
        if (!$table) {
            Response::error('La mesa no existe o está inactiva', 422);
        }

        $items = $req->input('items');
        if (!is_array($items) || $items === []) {
            Response::error('El pedido debe tener al menos un ítem', 422);
        }

        $customerName = trim((string) $req->input('customer_name', '')) ?: null;
        $orderNotes   = trim((string) $req->input('notes', '')) ?: null;

        $productIds = [];
        foreach ($items as $it) {
            $pid = (int) ($it['product_id'] ?? 0);
            $qty = $it['quantity'] ?? null;
            if ($pid <= 0 || !is_numeric($qty) || (float) $qty <= 0) {
                Response::error('Cada ítem necesita product_id y quantity mayor a 0', 422);
            }
            $productIds[] = $pid;
            if (!empty($it['half_product_id'])) {
                $productIds[] = (int) $it['half_product_id'];
            }
            if (!empty($it['extra_product_ids']) && is_array($it['extra_product_ids'])) {
                foreach ($it['extra_product_ids'] as $eid) {
                    if ((int) $eid > 0) $productIds[] = (int) $eid;
                }
            }
        }

        $products = $this->loadOrderableProducts($bid, array_values(array_unique($productIds)));
        foreach (array_unique($productIds) as $pid) {
            if (!isset($products[$pid])) {
                Response::error('Hay un producto que ya no está disponible', 422);
            }
        }

        $lines           = [];
        $totalRound      = 0.0;
        $totalItemsCount = 0;

        foreach ($items as $it) {
            $pid       = (int) $it['product_id'];
            $qty       = max(1, (int) $it['quantity']);
            $product   = $products[$pid];
            $name      = $product['name'];
            $unitPrice = (float) $product['price'];
            $variantId = null;

            if (!empty($it['variant_id'])) {
                $vid     = (int) $it['variant_id'];
                $variant = $this->findActiveVariant($bid, $pid, $vid);
                if ($variant === null) {
                    Response::error(sprintf('La opción elegida de "%s" ya no está disponible', $name), 422);
                }
                $name      = $name . ' — ' . $variant['label'];
                $unitPrice = $variant['price'];
                $variantId = $vid;
            }

            // Mitad y Mitad
            if (!empty($it['half_product_id'])) {
                $halfId = (int) $it['half_product_id'];
                if (isset($products[$halfId])) {
                    $halfProd  = $products[$halfId];
                    $name      = 'Pizza 1/2 ' . $product['name'] . ' + 1/2 ' . $halfProd['name'];
                    $unitPrice = max($unitPrice, (float) $halfProd['price']);
                }
            }

            if (!empty($it['extra_product_ids']) && is_array($it['extra_product_ids'])) {
                $extraNames = [];
                foreach ($it['extra_product_ids'] as $eid) {
                    $eid = (int) $eid;
                    if (isset($products[$eid])) {
                        $extraNames[] = $products[$eid]['name'];
                        $unitPrice += (float) $products[$eid]['price'];
                    }
                }
                if ($extraNames !== []) {
                    $name .= ' (+ ' . implode(', ', $extraNames) . ')';
                }
            }
            $lineTotal       = round($unitPrice * $qty, 2);
            $totalRound     += $lineTotal;
            $totalItemsCount += $qty;

            $lines[] = [
                'product_id' => $pid,
                'variant_id' => $variantId,
                'name'       => $name,
                'qty'        => $qty,
                'unit_price' => $unitPrice,
                'note'       => isset($it['notes']) ? (trim((string) $it['notes']) ?: null) : null,
            ];
        }

        $pdo = Database::pdo();
        $pdo->beginTransaction();
        try {
            // 1. Buscar si ya existe una sesión abierta para esta mesa
            $sessStmt = $pdo->prepare(
                'SELECT s.id
                   FROM session_tables st
                   JOIN table_sessions s ON s.id = st.session_id
                  WHERE s.business_id = ? AND st.table_id = ?
                    AND s.status IN ("open", "bill_requested")
                  ORDER BY s.id DESC LIMIT 1'
            );
            $sessStmt->execute([$bid, $tableId]);
            $existingSessionId = $sessStmt->fetchColumn();

            if ($existingSessionId !== false) {
                $sessionId = (int) $existingSessionId;
            } else {
                // Abrir nueva sesión de mesa
                $label    = 'Mesa ' . $table['label'];
                $sessNote = 'Auto-pedido QR' . ($customerName ? ' (' . $customerName . ')' : '');
                $pdo->prepare(
                    'INSERT INTO table_sessions (business_id, status, party_size, label, opened_by, note)
                     VALUES (?, "open", NULL, ?, NULL, ?)'
                )->execute([$bid, $label, $sessNote]);
                $sessionId = (int) $pdo->lastInsertId();

                $pdo->prepare(
                    'INSERT INTO session_tables (session_id, table_id) VALUES (?, ?)'
                )->execute([$sessionId, $tableId]);
            }

            // 2. Crear la ronda (comanda) que va a la cocina
            $numStmt = $pdo->prepare(
                'SELECT COALESCE(MAX(number), 0) + 1 FROM table_rounds WHERE session_id = ?'
            );
            $numStmt->execute([$sessionId]);
            $roundNumber = (int) $numStmt->fetchColumn();

            $roundNoteParts = [];
            if ($customerName) {
                $roundNoteParts[] = 'Comensal: ' . $customerName;
            }
            if ($orderNotes) {
                $roundNoteParts[] = $orderNotes;
            }
            $roundNote = $roundNoteParts !== [] ? implode(' | ', $roundNoteParts) : 'Auto-pedido QR';

            $pdo->prepare(
                'INSERT INTO table_rounds (business_id, session_id, number, status, note, created_by)
                 VALUES (?, ?, ?, "pending", ?, NULL)'
            )->execute([$bid, $sessionId, $roundNumber, $roundNote]);
            $roundId = (int) $pdo->lastInsertId();

            // 3. Insertar los ítems de la ronda
            $itemStmt = $pdo->prepare(
                'INSERT INTO table_round_items
                    (business_id, session_id, round_id, product_id, variant_id, name, qty, unit_price, note, status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, "ordered")'
            );
            foreach ($lines as $l) {
                $itemStmt->execute([
                    $bid, $sessionId, $roundId, $l['product_id'], $l['variant_id'],
                    $l['name'], $l['qty'], $l['unit_price'], $l['note'],
                ]);
            }

            $pdo->commit();
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }

        Response::ok([
            'ok'           => true,
            'table'        => [
                'id'    => (int) $table['id'],
                'label' => $table['label'],
            ],
            'session_id'   => $sessionId,
            'round_id'     => $roundId,
            'round_number' => $roundNumber,
            'items_count'  => $totalItemsCount,
            'total'        => round($totalRound, 2),
            'message'      => '¡Pedido enviado a la cocina con éxito!',
        ], 201);
    }

    // -----------------------------------------------------------------

    private const PAY_METHODS_ALL = ['cash', 'card', 'transfer', 'mp'];

    /** @return string[] métodos efectivos de una modalidad (todos si null). */
    private function decodeMethods(mixed $raw): array
    {
        if ($raw === null || $raw === '') {
            return self::PAY_METHODS_ALL;
        }
        $arr = is_array($raw) ? $raw : json_decode((string) $raw, true);
        if (!is_array($arr) || $arr === []) {
            return self::PAY_METHODS_ALL;
        }
        return array_values(array_intersect(self::PAY_METHODS_ALL, array_map('strval', $arr)));
    }

    private function businessBySlug(string $slug): array
    {
        $stmt = Database::pdo()->prepare(
            'SELECT ' . self::BUSINESS_FIELDS . '
               FROM businesses
              WHERE slug = ? AND is_active = 1 LIMIT 1'
        );
        $stmt->execute([$slug]);
        $b = $stmt->fetch();

        if (!$b) {
            Response::error('Local no encontrado', 404);
        }
        return $b;
    }

    /**
     * Pedibles por web: activos y con show_online = 1. Los secretos SÍ se
     * pueden pedir (para eso se comparte el link), los ocultos no.
     *
     * @param int[] $ids @return array<int, array>
     */
    private function loadOrderableProducts(int $bid, array $ids): array
    {
        if ($ids === []) {
            return [];
        }
        $placeholders = implode(',', array_fill(0, count($ids), '?'));
        $stmt = Database::pdo()->prepare(
            "SELECT id, name, price, is_combo, visible_days, visible_from, visible_until
               FROM products
              WHERE business_id = ? AND is_active = 1 AND show_online = 1 AND is_available = 1
                AND id IN ($placeholders)"
        );
        $stmt->execute(array_merge([$bid], $ids));

        $map = [];
        foreach ($stmt->fetchAll() as $row) {
            $map[(int) $row['id']] = $row;
        }
        return $map;
    }

    /** @return array{label:string, price:float}|null */
    private function findActiveVariant(int $bid, int $productId, int $variantId): ?array
    {
        $stmt = Database::pdo()->prepare(
            'SELECT label, price FROM product_variants
              WHERE id = ? AND product_id = ? AND business_id = ? AND is_active = 1
              LIMIT 1'
        );
        $stmt->execute([$variantId, $productId, $bid]);
        $row = $stmt->fetch();
        return $row ? ['label' => $row['label'], 'price' => (float) $row['price']] : null;
    }

    private function orderSummary(int $bid, int $orderId): array
    {
        $stmt = Database::pdo()->prepare(
            'SELECT id, order_number, channel, status, customer_name, customer_phone,
                    address, total, created_at
               FROM orders WHERE id = ? AND business_id = ? LIMIT 1'
        );
        $stmt->execute([$orderId, $bid]);
        $o = $stmt->fetch();

        $items = Database::pdo()->prepare(
            'SELECT product_name, unit_price, quantity, line_total, parent_order_item_id
               FROM order_items WHERE order_id = ? ORDER BY id'
        );
        $items->execute([$orderId]);

        return [
            'id'            => (int) $o['id'],
            'order_number'  => (int) $o['order_number'],
            'status'        => $o['status'],
            'customer_name' => $o['customer_name'],
            'address'       => $o['address'],
            'total'         => (float) $o['total'],
            'items'         => array_map(static fn (array $i): array => [
                'product_name' => $i['product_name'],
                'unit_price'   => (float) $i['unit_price'],
                'quantity'     => (float) $i['quantity'],
                'line_total'   => (float) $i['line_total'],
                'is_child'     => $i['parent_order_item_id'] !== null,
            ], $items->fetchAll()),
        ];
    }

    /** Arma el link wa.me con el pedido pre-cargado. Usa el teléfono del local. */
    private function whatsappUrl(array $business, array $order): ?string
    {
        $number = self::formatWhatsAppNumber((string) ($business['phone'] ?? ''));
        if ($number === null || $number === '') {
            return null;
        }

        $lines = ["Hola! Quiero hacer un pedido en {$business['name']}:", ''];
        foreach ($order['items'] as $i) {
            $qty = rtrim(rtrim(number_format($i['quantity'], 3, '.', ''), '0'), '.');
            // Las líneas hijas del combo van indentadas y sin precio.
            $lines[] = $i['is_child']
                ? '   ↳ ' . $qty . 'x ' . $i['product_name']
                : '• ' . $qty . 'x ' . $i['product_name']
                    . ' - $' . number_format($i['line_total'], 2, ',', '.');
        }
        $lines[] = '';
        $lines[] = 'Total: $' . number_format($order['total'], 2, ',', '.');
        $lines[] = 'Nombre: ' . $order['customer_name'];
        if (!empty($order['address'])) {
            $lines[] = 'Dirección: ' . $order['address'];
        }
        $lines[] = 'Pedido #' . $order['order_number'];

        return 'https://wa.me/' . $number . '?text=' . rawurlencode(implode("\n", $lines));
    }

    public static function formatWhatsAppNumber(?string $raw): ?string
    {
        if ($raw === null) return null;
        $num = preg_replace('/\D+/', '', $raw);
        if ($num === '') return null;

        if (str_starts_with($num, '549') && strlen($num) >= 12) {
            return $num;
        }
        if (str_starts_with($num, '54') && strlen($num) >= 12) {
            return '549' . substr($num, 2);
        }
        if (str_starts_with($num, '0')) {
            $num = substr($num, 1);
        }
        if (strlen($num) === 12 && preg_match('/^(\d{2,4})15(\d{6,8})$/', $num, $m)) {
            $num = $m[1] . $m[2];
        }
        if (strlen($num) === 10) {
            return '549' . $num;
        }

        return $num;
    }

    private function normalizeExternalProductName(string $name): string
    {
        $s = mb_strtolower(trim($name));
        $s = strtr($s, [
            'á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ü' => 'u', 'ñ' => 'n',
        ]);
        // Quitar modificadores entre paréntesis o variantes tras guión (ej. "Margherita (+ Anchoas)", "Fugazzeta - Común")
        $s = preg_replace('/\([^)]*\)/u', ' ', $s) ?? $s;
        $s = preg_replace('/\s+[-–—]\s+.+$/u', '', $s) ?? $s;
        $s = preg_replace('/[^a-z0-9\s]+/u', ' ', $s) ?? $s;
        $s = preg_replace('/\s+/', ' ', $s) ?? $s;
        $s = trim($s);

        // Alias frecuentes entre carta externa y catálogo de Pizzalog
        $aliases = [
            'margherita'        => 'margarita',
            'torta vasca'       => 'tarta vasca',
            'pizilante'         => 'pizzilante',
            'pizza porro e peppe' => 'pizza porro e pepe',
            'porro e peppe'     => 'pizza porro e pepe',
        ];
        if (isset($aliases[$s])) {
            $s = $aliases[$s];
        }
        $s = preg_replace('/^sanguche\b/u', 'sandwich', $s) ?? $s;
        return trim($s);
    }

    /**
     * @param array<int, array<string, mixed>> $products
     * @return array{exact: array<string, array>, bare: array<string, array>, beer: ?array}
     */
    private function buildExternalCatalogIndex(array $products): array
    {
        $exact = [];
        $bare  = [];
        $beer  = null;

        foreach ($products as $p) {
            $norm = $this->normalizeExternalProductName((string) $p['name']);
            if ($norm === '') {
                continue;
            }
            $exact[$norm] = $p;
            if (str_starts_with($norm, 'pizza ')) {
                $withoutPrefix = trim(substr($norm, 6));
                if ($withoutPrefix !== '' && !isset($bare[$withoutPrefix])) {
                    $bare[$withoutPrefix] = $p;
                }
            }
            if ($norm === 'cerveza' && ((int) ($p['has_variants'] ?? 0) === 1 || $beer === null)) {
                $beer = $p;
            }
        }

        return ['exact' => $exact, 'bare' => $bare, 'beer' => $beer];
    }

    /**
     * @param array{exact: array<string, array>, bare: array<string, array>, beer: ?array} $index
     */
    private function matchExternalCatalogProduct(string $rawName, array $index): ?array
    {
        $norm = $this->normalizeExternalProductName($rawName);
        if ($norm === '') {
            return null;
        }
        if (isset($index['exact'][$norm])) {
            return $index['exact'][$norm];
        }
        if (isset($index['bare'][$norm])) {
            return $index['bare'][$norm];
        }
        if (isset($index['exact']['pizza ' . $norm])) {
            return $index['exact']['pizza ' . $norm];
        }
        // Cualquier opción de cerveza ("Cerveza Fermentum APA", "Stella Noire", "Peroni") → producto maestro "Cerveza"
        if (
            $index['beer'] !== null
            && (
                str_starts_with($norm, 'cerveza ')
                || $norm === 'cerveza'
                || str_starts_with($norm, 'stella')
                || str_starts_with($norm, 'peroni')
                || str_starts_with($norm, 'fermentum')
            )
        ) {
            return $index['beer'];
        }
        return null;
    }
}
