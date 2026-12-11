<?php
namespace Pizzalog\Controllers;

use Pizzalog\Core\Database;
use Pizzalog\Core\ProductVisibility;
use Pizzalog\Core\Request;
use Pizzalog\Core\Response;
use Pizzalog\Ingredients\ExtractorFactory;
use Pizzalog\Repositories\ComboRepository;
use Pizzalog\Repositories\IngredientRepository;
use Pizzalog\Repositories\VariantRepository;

class ProductController
{
    /** Columnas del producto para el panel (gestión interna: se ve todo siempre). */
    private const FIELDS = 'id, category_id, sort_order, name, description, price, cost, cost_is_current, cost_engine_version, cost_input_hash, cost_calculated_at, image_url,
                            track_stock, stock_quantity, stock_min, is_active, has_variants, is_combo,
                            is_open_price, is_combinable, show_online, show_in_salon, is_available, is_secret, is_vegan_opt, badge_text,
                            visible_days, visible_from, visible_until';

    private static bool $ensuredColumns = false;

    public static function ensureColumns(): void
    {
        if (self::$ensuredColumns) return;
        try {
            $pdo = Database::pdo();
            $col = $pdo->query("SHOW COLUMNS FROM products LIKE 'show_in_salon'")->fetch();
            if (!$col) {
                $pdo->exec("ALTER TABLE products ADD COLUMN show_in_salon TINYINT(1) NOT NULL DEFAULT 1 AFTER show_online");
            }
            if (!$pdo->query("SHOW COLUMNS FROM products LIKE 'cost_is_current'")->fetch()) {
                $pdo->exec("ALTER TABLE products ADD COLUMN cost_is_current TINYINT(1) NOT NULL DEFAULT 0 AFTER cost");
            }
            if (!$pdo->query("SHOW COLUMNS FROM products LIKE 'cost_engine_version'")->fetch()) {
                $pdo->exec("ALTER TABLE products ADD COLUMN cost_engine_version VARCHAR(32) NULL AFTER cost_is_current");
            }
            if (!$pdo->query("SHOW COLUMNS FROM products LIKE 'cost_input_hash'")->fetch()) {
                $pdo->exec("ALTER TABLE products ADD COLUMN cost_input_hash VARCHAR(64) NULL AFTER cost_engine_version");
            }
            if (!$pdo->query("SHOW COLUMNS FROM products LIKE 'cost_calculated_at'")->fetch()) {
                $pdo->exec("ALTER TABLE products ADD COLUMN cost_calculated_at DATETIME NULL AFTER cost_input_hash");
            }
            self::$ensuredColumns = true;
        } catch (\Throwable $e) {
            // Ignorar si no hay permisos de alter table
        }
    }

    private IngredientRepository $ingredients;
    private VariantRepository $variants;
    private ComboRepository $combos;

    public function __construct()
    {
        self::ensureColumns();
        $this->ingredients = new IngredientRepository();
        $this->variants    = new VariantRepository();
        $this->combos      = new ComboRepository();
    }

    /**
     * POST /products/preview-ingredients   Body: { description }
     * Detecta ingredientes SIN guardar nada. El front los muestra para que
     * el usuario confirme o edite antes de crear el producto.
     */
    public function previewIngredients(Request $req): void
    {
        $description = trim((string) $req->input('description', ''));
        if ($description === '') {
            Response::error('La descripción es obligatoria', 422);
        }

        $extractor = ExtractorFactory::forBusiness((int) $req->auth['business_id']);
        Response::ok(['ingredients' => $extractor->extract($description)]);
    }

    /** GET /products */
    public function index(Request $req): void
    {
        $bid  = (int) $req->auth['business_id'];
        $stmt = Database::pdo()->prepare(
            'SELECT ' . self::FIELDS . '
               FROM products
              WHERE business_id = ?
              ORDER BY sort_order ASC, id ASC'
        );
        $stmt->execute([$bid]);

        // Unidades vendidas en los últimos 30 días: el POS las usa para poner
        // arriba las más pedidas. Una sola consulta agregada, no una por producto.
        $cutoff   = (new \DateTimeImmutable('-30 days'))->format('Y-m-d H:i:s');
        $soldStmt = Database::pdo()->prepare(
            "SELECT si.product_id, SUM(si.quantity) AS units
               FROM sale_items si
               JOIN sales s ON s.id = si.sale_id
              WHERE s.business_id = ? AND s.status = 'completed'
                AND si.product_id IS NOT NULL
                AND s.created_at >= ?
              GROUP BY si.product_id"
        );
        $soldStmt->execute([$bid, $cutoff]);
        $sold = [];
        foreach ($soldStmt->fetchAll() as $r) {
            $sold[(int) $r['product_id']] = (float) $r['units'];
        }

        $products = [];
        foreach ($stmt->fetchAll() as $row) {
            $product = $this->hydrate($bid, $row);
            $product['sold_30d'] = $sold[(int) $row['id']] ?? 0.0;
            $products[] = $product;
        }

        Response::ok(['products' => $products]);
    }

    /** GET /products/{id} */
    public function show(Request $req): void
    {
        $bid = (int) $req->auth['business_id'];
        Response::ok([
            'product' => $this->hydrate($bid, $this->findOwned($req, (int) $req->param('id'))),
        ]);
    }

    /**
     * POST /products
     * Body: { name, description?, price, cost?, category_id?, track_stock?,
     *         stock_quantity?, stock_min?, ingredients?: string[],
     *         show_online?, is_secret?, is_vegan_opt?, badge_text?,
     *         visible_days?: string[], visible_from?, visible_until? }
     */
    public function store(Request $req): void
    {
        $bid = (int) $req->auth['business_id'];
        $d   = $this->validate($req, $bid);
        $pdo = Database::pdo();

        $pdo->beginTransaction();
        try {
            // Entra al final de su categoría, no al principio con el default 0.
            $next = $pdo->prepare(
                'SELECT COALESCE(MAX(sort_order), -1) + 1 FROM products
                  WHERE business_id = ? AND category_id <=> ?'
            );
            $next->execute([$bid, $d['category_id']]);
            $sortOrder = (int) $next->fetchColumn();

            $stmt = $pdo->prepare(
                'INSERT INTO products
                    (business_id, category_id, sort_order, name, description, price, cost, cost_is_current,
                     track_stock, stock_quantity, stock_min, is_open_price, is_combinable, image_url,
                     show_online, show_in_salon, is_available, is_secret, is_vegan_opt, badge_text,
                     visible_days, visible_from, visible_until)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            );
            $stmt->execute([
                $bid, $d['category_id'], $sortOrder, $d['name'], $d['description'], $d['price'],
                $d['cost'], $d['track_stock'], $d['stock_quantity'], $d['stock_min'],
                $d['is_open_price'], $d['is_combinable'], $d['image_url'],
                $d['show_online'], $d['show_in_salon'], $d['is_available'], $d['is_secret'], $d['is_vegan_opt'], $d['badge_text'],
                $d['visible_days'], $d['visible_from'], $d['visible_until'],
            ]);
            $productId = (int) $pdo->lastInsertId();

            $ids = $this->ingredients->resolveNames($bid, $d['ingredients']);
            $this->ingredients->syncProduct($productId, $ids);

            $pdo->commit();
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }

        Response::ok(['product' => $this->hydrate($bid, $this->findOwned($req, $productId))], 201);
    }

    /** PUT /products/{id} */
    public function update(Request $req): void
    {
        $bid = (int) $req->auth['business_id'];
        $id  = (int) $req->param('id');
        $this->findOwned($req, $id); // 404 si no es de este negocio
        $d   = $this->validate($req, $bid);
        $pdo = Database::pdo();

        $pdo->beginTransaction();
        try {
            $stmt = $pdo->prepare(
                'UPDATE products
                    SET category_id = ?, name = ?, description = ?, price = ?, cost = ?, cost_is_current = 0,
                        track_stock = ?, stock_quantity = ?, stock_min = ?, is_open_price = ?, is_combinable = ?,
                        image_url = ?, show_online = ?, show_in_salon = ?, is_available = ?, is_secret = ?, is_vegan_opt = ?,
                        badge_text = ?, visible_days = ?, visible_from = ?, visible_until = ?
                  WHERE id = ? AND business_id = ?'
            );
            $stmt->execute([
                $d['category_id'], $d['name'], $d['description'], $d['price'], $d['cost'],
                $d['track_stock'], $d['stock_quantity'], $d['stock_min'], $d['is_open_price'], $d['is_combinable'],
                $d['image_url'], $d['show_online'], $d['show_in_salon'], $d['is_available'], $d['is_secret'], $d['is_vegan_opt'],
                $d['badge_text'], $d['visible_days'], $d['visible_from'], $d['visible_until'],
                $id, $bid,
            ]);

            $ids = $this->ingredients->resolveNames($bid, $d['ingredients']);
            $this->ingredients->syncProduct($id, $ids);
            $pdo->prepare('UPDATE product_variants SET price = ? WHERE product_id = ? AND business_id = ?')->execute([$d['price'], $id, $bid]);

            $pdo->commit();
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }

        Response::ok(['product' => $this->hydrate($bid, $this->findOwned($req, $id))]);
    }

    /**
     * PUT /products/{id}/quick
     * Body: { name?, price?, category_id? }
     * Edición rápida en línea desde el listado de productos (doble clic).
     */
    public function quickUpdate(Request $req): void
    {
        $bid = (int) $req->auth['business_id'];
        $id  = (int) $req->param('id');
        $current = $this->findOwned($req, $id);

        $name = $req->input('name');
        $name = $name !== null ? trim((string) $name) : (string) $current['name'];
        if ($name === '') {
            Response::error('El nombre no puede estar vacío', 422);
        }

        $price = $req->input('price');
        if ($price !== null) {
            if (!is_numeric($price) || (float) $price < 0) {
                Response::error('El precio debe ser un número válido', 422);
            }
            $price = (float) $price;
        } else {
            $price = (float) $current['price'];
        }

        $hasCategoryKey = is_array($req->body) && array_key_exists('category_id', $req->body);
        if ($hasCategoryKey) {
            $catRaw = $req->input('category_id');
            $categoryId = ($catRaw === null || $catRaw === '' || $catRaw === 'none') ? null : (int) $catRaw;
            if ($categoryId !== null && !$this->categoryBelongs($bid, $categoryId)) {
                Response::error('La categoría indicada no existe', 422);
            }
        } else {
            $categoryId = $current['category_id'] !== null ? (int) $current['category_id'] : null;
        }

        Database::pdo()
            ->prepare('UPDATE products SET name = ?, price = ?, category_id = ? WHERE id = ? AND business_id = ?')
            ->execute([$name, $price, $categoryId, $id, $bid]);
        if ($req->input('price') !== null) {
            Database::pdo()->prepare('UPDATE product_variants SET price = ? WHERE product_id = ? AND business_id = ?')->execute([$price, $id, $bid]);
        }

        Response::ok(['product' => $this->hydrate($bid, $this->findOwned($req, $id))]);
    }

    /**
     * POST /products/bulk-price
     * Body: { category_id: int|string|null, delta: number }
     * Suma o resta un monto fijo ($1000 / -$1000) a todos los productos activos
     * de una categoría (y sus variantes si las tienen).
     */
    public function bulkPriceUpdate(Request $req): void
    {
        $bid   = (int) $req->auth['business_id'];
        $delta = $req->input('delta');
        if (!is_numeric($delta) || (float) $delta == 0) {
            Response::error('Indicá un monto válido para ajustar precios', 422);
        }
        $delta = (float) $delta;

        $catRaw = $req->input('category_id');
        $pdo    = Database::pdo();

        $pdo->beginTransaction();
        try {
            if ($catRaw === 'all') {
                $stmt = $pdo->prepare(
                    'UPDATE products SET price = GREATEST(0, price + ?) WHERE business_id = ? AND is_active = 1'
                );
                $stmt->execute([$delta, $bid]);
                $updated = $stmt->rowCount();

                $pdo->prepare(
                    'UPDATE product_variants pv
                       JOIN products p ON p.id = pv.product_id
                        SET pv.price = GREATEST(0, pv.price + ?)
                      WHERE p.business_id = ? AND p.is_active = 1'
                )->execute([$delta, $bid]);
            } elseif ($catRaw === null || $catRaw === '' || $catRaw === 'none') {
                $stmt = $pdo->prepare(
                    'UPDATE products SET price = GREATEST(0, price + ?) WHERE business_id = ? AND is_active = 1 AND category_id IS NULL'
                );
                $stmt->execute([$delta, $bid]);
                $updated = $stmt->rowCount();

                $pdo->prepare(
                    'UPDATE product_variants pv
                       JOIN products p ON p.id = pv.product_id
                        SET pv.price = GREATEST(0, pv.price + ?)
                      WHERE p.business_id = ? AND p.is_active = 1 AND p.category_id IS NULL'
                )->execute([$delta, $bid]);
            } else {
                $categoryId = (int) $catRaw;
                if (!$this->categoryBelongs($bid, $categoryId)) {
                    $pdo->rollBack();
                    Response::error('La categoría indicada no existe', 422);
                }
                $stmt = $pdo->prepare(
                    'UPDATE products SET price = GREATEST(0, price + ?) WHERE business_id = ? AND is_active = 1 AND category_id = ?'
                );
                $stmt->execute([$delta, $bid, $categoryId]);
                $updated = $stmt->rowCount();

                $pdo->prepare(
                    'UPDATE product_variants pv
                       JOIN products p ON p.id = pv.product_id
                        SET pv.price = GREATEST(0, pv.price + ?)
                      WHERE p.business_id = ? AND p.is_active = 1 AND p.category_id = ?'
                )->execute([$delta, $bid, $categoryId]);
            }

            $pdo->commit();
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }

        Response::ok(['updated' => $updated, 'delta' => $delta]);
    }

    /**
     * PUT /products/reorder
     * Body: { category_id: number|null, product_ids: number[] }
     * El array completo de esa categoría, en el orden final. Todo o nada:
     * si falta o sobra alguno, o hay uno de otra categoría, 422 sin guardar.
     */
    public function reorder(Request $req): void
    {
        $bid = (int) $req->auth['business_id'];

        $categoryId = $req->input('category_id');
        $categoryId = ($categoryId === null || $categoryId === '') ? null : (int) $categoryId;

        $ids = $req->input('product_ids');
        if (!is_array($ids) || $ids === []) {
            Response::error('Mandá el listado completo de productos de la categoría', 422);
        }
        $ids = array_map('intval', $ids);
        if (count($ids) !== count(array_unique($ids))) {
            Response::error('Hay productos repetidos en el orden enviado', 422);
        }

        $pdo  = Database::pdo();
        $stmt = $pdo->prepare(
            'SELECT id FROM products WHERE business_id = ? AND category_id <=> ? AND is_active = 1'
        );
        $stmt->execute([$bid, $categoryId]);
        $actual = array_map('intval', $stmt->fetchAll(\PDO::FETCH_COLUMN));

        $sent = $ids;
        sort($actual);
        sort($sent);
        if ($actual !== $sent) {
            Response::error(
                'El orden enviado no coincide con los productos de esa categoría. Recargá y probá de nuevo.',
                422
            );
        }

        $pdo->beginTransaction();
        try {
            $upd = $pdo->prepare('UPDATE products SET sort_order = ? WHERE id = ? AND business_id = ?');
            foreach ($ids as $pos => $pid) {
                $upd->execute([$pos, $pid, $bid]);
            }
            $pdo->commit();
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }

        Response::ok(['reordered' => count($ids)]);
    }

    /** DELETE /products/{id}  (baja lógica: preserva históricos de venta) */
    /**
     * PATCH /products/{id}/availability   Body: { is_available: bool }
     * Toggle rápido de disponibilidad, para el botón del listado. No toca
     * nada más del producto: solo prende/apaga is_available.
     */
    public function setAvailability(Request $req): void
    {
        $bid = (int) $req->auth['business_id'];
        $id  = (int) $req->param('id');
        $this->findOwned($req, $id);

        $available = (int) (bool) $req->input('is_available', true);

        Database::pdo()
            ->prepare('UPDATE products SET is_available = ? WHERE id = ? AND business_id = ?')
            ->execute([$available, $id, $bid]);

        Response::ok(['product' => $this->hydrate($bid, $this->findOwned($req, $id))]);
    }

    /** DELETE /products/{id}  (baja lógica: preserva históricos de venta) */
    public function destroy(Request $req): void
    {
        $bid = (int) $req->auth['business_id'];
        $id  = (int) $req->param('id');
        $this->findOwned($req, $id);

        Database::pdo()
            ->prepare('UPDATE products SET is_active = 0 WHERE id = ? AND business_id = ?')
            ->execute([$id, $bid]);

        Response::ok(['deleted' => true]);
    }

    // ----------------------------------------------------------------

    /** Suma ingredientes, variantes y combo, y normaliza los campos nuevos. */
    private function hydrate(int $bid, array $p): array
    {
        $p['ingredients'] = $this->ingredients->forProduct((int) $p['id']);

        if ((int) $p['has_variants'] === 1) {
            $data = $this->variants->forProduct($bid, (int) $p['id']);
            $p['options']  = $data['options'];
            $p['variants'] = $data['variants'];
        }
        if ((int) $p['is_combo'] === 1) {
            $p['combo'] = $this->combos->forProduct($bid, (int) $p['id']);
        }

        $p['visible_days']  = ProductVisibility::decodeDays($p['visible_days'] ?? null);
        $p['visible_from']  = $p['visible_from'] !== null ? substr((string) $p['visible_from'], 0, 5) : null;
        $p['visible_until'] = $p['visible_until'] !== null ? substr((string) $p['visible_until'], 0, 5) : null;

        // Flags e ints/floats numéricos para evitar concatenación de strings en JS (e.g. "13000" + "0" + "5000")
        $p['id']             = (int) $p['id'];
        $p['category_id']    = $p['category_id'] !== null ? (int) $p['category_id'] : null;
        $p['sort_order']     = (int) ($p['sort_order'] ?? 0);
        $p['price']          = (float) ($p['price'] ?? 0);
        $p['cost']           = (float) ($p['cost'] ?? 0);
        $p['cost_is_current'] = (int) ($p['cost_is_current'] ?? 0);
        $p['stock_quantity'] = (int) ($p['stock_quantity'] ?? 0);
        $p['stock_min']      = (int) ($p['stock_min'] ?? 0);

        foreach (['is_active', 'has_variants', 'is_combo', 'is_open_price', 'is_combinable',
                  'track_stock', 'show_online', 'show_in_salon', 'is_available', 'is_secret', 'is_vegan_opt'] as $flag) {
            if (isset($p[$flag])) {
                $p[$flag] = (int) $p[$flag];
            }
        }

        return $p;
    }

    private function validate(Request $req, int $bid): array
    {
        $name  = trim((string) $req->input('name', ''));
        $price = $req->input('price');

        if ($name === '') {
            Response::error('El nombre es obligatorio', 422);
        }
        if (!is_numeric($price)) {
            Response::error('El precio es obligatorio y debe ser numérico', 422);
        }

        $categoryId = $req->input('category_id');
        $categoryId = ($categoryId === null || $categoryId === '') ? null : (int) $categoryId;
        if ($categoryId !== null && !$this->categoryBelongs($bid, $categoryId)) {
            Response::error('La categoría indicada no existe', 422);
        }

        $cost        = $req->input('cost');
        $ingredients = $req->input('ingredients');

        $badge = trim((string) $req->input('badge_text', ''));
        if (mb_strlen($badge) > 40) {
            Response::error('El badge no puede superar los 40 caracteres', 422);
        }

        $days = ProductVisibility::decodeDays($req->input('visible_days'));

        return [
            'name'           => $name,
            'description'    => trim((string) $req->input('description', '')) ?: null,
            'price'          => (float) $price,
            'cost'           => is_numeric($cost) ? (float) $cost : 0.0,
            'category_id'    => $categoryId,
            'track_stock'    => (int) (bool) $req->input('track_stock', false),
            'stock_quantity' => (int) $req->input('stock_quantity', 0),
            'stock_min'      => (int) $req->input('stock_min', 0),
            'is_open_price'  => (int) (bool) $req->input('is_open_price', false),
            'is_combinable'  => (int) (bool) $req->input('is_combinable', false),
            'image_url'      => substr(trim((string) $req->input('image_url', '')), 0, 300) ?: null,
            'ingredients'    => is_array($ingredients) ? $ingredients : [],
            'show_online'    => (int) (bool) $req->input('show_online', true),
            'show_in_salon'  => (int) (bool) $req->input('show_in_salon', true),
            'is_available'   => (int) (bool) $req->input('is_available', true),
            'is_secret'      => (int) (bool) $req->input('is_secret', false),
            'is_vegan_opt'   => (int) (bool) $req->input('is_vegan_opt', false),
            'badge_text'     => $badge !== '' ? $badge : null,
            'visible_days'   => $days !== null ? json_encode($days) : null,
            'visible_from'   => $this->time($req->input('visible_from')),
            'visible_until'  => $this->time($req->input('visible_until')),
        ];
    }

    private function time(mixed $v): ?string
    {
        $v = trim((string) ($v ?? ''));
        if ($v === '') {
            return null;
        }
        if (!preg_match('/^([01]\d|2[0-3]):([0-5]\d)(:[0-5]\d)?$/', $v)) {
            Response::error('Horario inválido (usá el formato HH:MM)', 422);
        }
        return strlen($v) === 5 ? $v . ':00' : $v;
    }

    private function findOwned(Request $req, int $id): array
    {
        $stmt = Database::pdo()->prepare(
            'SELECT ' . self::FIELDS . '
               FROM products
              WHERE id = ? AND business_id = ?
              LIMIT 1'
        );
        $stmt->execute([$id, (int) $req->auth['business_id']]);
        $product = $stmt->fetch();

        if (!$product) {
            Response::error('Producto no encontrado', 404);
        }
        return $product;
    }

    private function categoryBelongs(int $bid, int $categoryId): bool
    {
        $stmt = Database::pdo()->prepare(
            'SELECT 1 FROM categories WHERE id = ? AND business_id = ? LIMIT 1'
        );
        $stmt->execute([$categoryId, $bid]);
        return (bool) $stmt->fetch();
    }
}
