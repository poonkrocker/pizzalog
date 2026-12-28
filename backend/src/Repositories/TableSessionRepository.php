<?php
namespace Pizzalog\Repositories;

use Pizzalog\Core\Database;

/**
 * Cuentas de mesa: apertura, rondas (comandas), ítems y el cálculo de la
 * cuenta en vivo. No descuenta stock ni factura: eso ocurre al cobrar (cierre).
 */
class TableSessionRepository
{
    private const OPEN_STATES = ['open', 'bill_requested'];

    private static bool $ensuredColumns = false;

    public function __construct()
    {
        self::ensureColumns();
    }

    private static function ensureColumns(): void
    {
        if (self::$ensuredColumns) return;
        try {
            $pdo = Database::pdo();
            $col1 = $pdo->query("SHOW COLUMNS FROM table_round_items LIKE 'original_unit_price'")->fetch();
            if (!$col1) {
                $pdo->exec("ALTER TABLE table_round_items ADD COLUMN original_unit_price DECIMAL(10,2) NULL DEFAULT NULL AFTER unit_price");
            }
            $col2 = $pdo->query("SHOW COLUMNS FROM table_round_items LIKE 'discount_pct'")->fetch();
            if (!$col2) {
                $pdo->exec("ALTER TABLE table_round_items ADD COLUMN discount_pct DECIMAL(5,2) NOT NULL DEFAULT 0 AFTER original_unit_price");
            }
            self::$ensuredColumns = true;
        } catch (\Throwable $e) {
            // Ignorar si no hay permisos de alter table
        }
    }

    // --- Apertura -----------------------------------------------------

    /** @return array{ok:bool, error?:string, busy?:string} */
    public function validateTablesFree(int $bid, array $tableIds): array
    {
        $pdo = Database::pdo();
        $in  = implode(',', array_fill(0, count($tableIds), '?'));

        // Que existan y estén activas.
        $stmt = $pdo->prepare(
            "SELECT id, label FROM tables
              WHERE business_id = ? AND is_active = 1 AND id IN ($in)"
        );
        $stmt->execute([$bid, ...$tableIds]);
        $found = $stmt->fetchAll();
        if (count($found) !== count($tableIds)) {
            return ['ok' => false, 'error' => 'Alguna mesa no existe o está inactiva'];
        }

        // Que ninguna esté en una sesión abierta.
        $stmt = $pdo->prepare(
            "SELECT t.label
               FROM session_tables st
               JOIN table_sessions s ON s.id = st.session_id
               JOIN tables t ON t.id = st.table_id
              WHERE s.business_id = ? AND s.status IN ('open','bill_requested')
                AND t.kind = 'table'
                AND st.table_id IN ($in) LIMIT 1"
        );
        $stmt->execute([$bid, ...$tableIds]);
        $busy = $stmt->fetchColumn();
        if ($busy !== false) {
            return ['ok' => false, 'busy' => (string) $busy];
        }

        return ['ok' => true];
    }

    public function openSession(int $bid, int $userId, array $tableIds, ?int $partySize, ?string $note, ?string $label = null): int
    {
        $pdo = Database::pdo();
        $pdo->beginTransaction();
        try {
            $pdo->prepare(
                'INSERT INTO table_sessions (business_id, status, party_size, label, opened_by, note)
                 VALUES (?, "open", ?, ?, ?, ?)'
            )->execute([$bid, $partySize, $label, $userId, $note]);
            $sessionId = (int) $pdo->lastInsertId();

            $stmt = $pdo->prepare('INSERT INTO session_tables (session_id, table_id) VALUES (?, ?)');
            foreach ($tableIds as $tid) {
                $stmt->execute([$sessionId, (int) $tid]);
            }

            $pdo->commit();
            return $sessionId;
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }
    }

    /** Actualiza label, party_size y/o note de una cuenta abierta. */
    public function updateSession(int $bid, int $id, array $fields): bool
    {
        $sets   = [];
        $params = [];
        if (array_key_exists('label', $fields)) {
            $sets[]   = 'label = ?';
            $params[] = $fields['label'];
        }
        if (array_key_exists('party_size', $fields)) {
            $sets[]   = 'party_size = ?';
            $params[] = $fields['party_size'];
        }
        if (array_key_exists('note', $fields)) {
            $sets[]   = 'note = ?';
            $params[] = $fields['note'];
        }
        if ($sets === []) {
            return true;
        }
        $params[] = $id;
        $params[] = $bid;
        $stmt = Database::pdo()->prepare(
            'UPDATE table_sessions SET ' . implode(', ', $sets) . '
              WHERE id = ? AND business_id = ? AND status IN ("open", "bill_requested")'
        );
        $stmt->execute($params);
        return $stmt->rowCount() >= 0;
    }

    // --- Lectura ------------------------------------------------------

    public function getSession(int $bid, int $id): ?array
    {
        $stmt = Database::pdo()->prepare(
            'SELECT id, status, party_size, label, opened_by, opened_at, closed_at, note
               FROM table_sessions WHERE id = ? AND business_id = ? LIMIT 1'
        );
        $stmt->execute([$id, $bid]);
        return $stmt->fetch() ?: null;
    }

    /** Sesiones abiertas con su subtotal y las mesas que ocupan. */
    public function listOpenSessions(int $bid): array
    {
        $stmt = Database::pdo()->prepare(
            'SELECT s.id, s.status, s.party_size, s.label, s.opened_at,
                    (SELECT COALESCE(SUM(i.qty * i.unit_price), 0)
                       FROM table_round_items i
                      WHERE i.session_id = s.id AND i.status = "ordered") AS subtotal,
                    (SELECT GROUP_CONCAT(t.label ORDER BY t.label SEPARATOR "+")
                       FROM session_tables st
                       JOIN tables t ON t.id = st.table_id
                      WHERE st.session_id = s.id) AS tables_label,
                    (SELECT GROUP_CONCAT(st.table_id)
                       FROM session_tables st
                      WHERE st.session_id = s.id) AS table_ids
               FROM table_sessions s
              WHERE s.business_id = ? AND s.status IN ("open", "bill_requested")
              ORDER BY s.opened_at'
        );
        $stmt->execute([$bid]);

        return array_map(static function (array $r): array {
            return [
                'id'           => (int) $r['id'],
                'status'       => $r['status'],
                'party_size'   => $r['party_size'] !== null ? (int) $r['party_size'] : null,
                'label'        => $r['label'],
                'opened_at'    => $r['opened_at'],
                'subtotal'     => (float) $r['subtotal'],
                'tables_label' => $r['tables_label'],
                'table_ids'    => $r['table_ids'] !== null
                    ? array_map('intval', explode(',', (string) $r['table_ids']))
                    : [],
            ];
        }, $stmt->fetchAll());
    }

    /** Detalle completo: la cuenta en vivo (mesas + rondas + ítems + total). */
    public function getSessionDetail(int $bid, int $id): ?array
    {
        $session = $this->getSession($bid, $id);
        if (!$session) {
            return null;
        }
        $pdo = Database::pdo();

        $stmt = $pdo->prepare(
            'SELECT t.id, t.label, a.name AS area_name
               FROM session_tables st
               JOIN tables t ON t.id = st.table_id
               JOIN table_areas a ON a.id = t.area_id
              WHERE st.session_id = ? ORDER BY t.label'
        );
        $stmt->execute([$id]);
        $tables = array_map(static function (array $t): array {
            $t['id'] = (int) $t['id'];
            return $t;
        }, $stmt->fetchAll());

        $stmt = $pdo->prepare(
            'SELECT id, number, status, note, printed_at, created_at
               FROM table_rounds WHERE session_id = ? ORDER BY number'
        );
        $stmt->execute([$id]);
        $rounds = [];
        $roundIndex = [];
        foreach ($stmt->fetchAll() as $r) {
            $r['id']         = (int) $r['id'];
            $r['number']     = (int) $r['number'];
            $r['items']      = [];
            $rounds[]        = $r;
            $roundIndex[$r['id']] = count($rounds) - 1;
        }

        $stmt = $pdo->prepare(
            'SELECT id, round_id, product_id, name, qty, unit_price, original_unit_price, discount_pct, note, status
               FROM table_round_items WHERE session_id = ? ORDER BY id'
        );
        $stmt->execute([$id]);

        $subtotal = 0.0;
        $count    = 0;
        foreach ($stmt->fetchAll() as $it) {
            $it['id']         = (int) $it['id'];
            $it['round_id']   = (int) $it['round_id'];
            $it['product_id'] = $it['product_id'] !== null ? (int) $it['product_id'] : null;
            $it['qty']        = (int) $it['qty'];
            $it['unit_price'] = (float) $it['unit_price'];
            $it['original_unit_price'] = isset($it['original_unit_price']) && $it['original_unit_price'] !== null ? (float) $it['original_unit_price'] : null;
            $it['discount_pct'] = isset($it['discount_pct']) ? (float) $it['discount_pct'] : 0.0;
            $it['line_total'] = round($it['qty'] * $it['unit_price'], 2);

            if ($it['status'] === 'ordered') {
                $subtotal += $it['line_total'];
                $count    += $it['qty'];
            }
            if (isset($roundIndex[$it['round_id']])) {
                $rounds[$roundIndex[$it['round_id']]]['items'][] = $it;
            }
        }

        $session['id']         = (int) $session['id'];
        $session['party_size'] = $session['party_size'] !== null ? (int) $session['party_size'] : null;
        $session['tables']     = $tables;
        $session['rounds']     = $rounds;
        $session['totals']     = ['items_count' => $count, 'subtotal' => round($subtotal, 2)];

        return $session;
    }

    // --- Rondas (comandas) --------------------------------------------

    /**
     * Agrega una ronda con sus ítems. Los precios y nombres se toman del
     * servidor (snapshot), nunca del cliente.
     *
     * @param array<array{product_id:int, qty:int, note?:string}> $items
     * @return int id de la ronda creada
     */
    public function addRound(int $bid, int $sessionId, int $userId, array $items, ?string $note): int
    {
        $pdo = Database::pdo();

        // Snapshot de productos.
        $ids = array_values(array_unique(array_map(static fn($i) => (int) $i['product_id'], $items)));
        $in  = implode(',', array_fill(0, count($ids), '?'));
        $stmt = $pdo->prepare("SELECT id, name, price, has_variants, is_open_price FROM products WHERE business_id = ? AND id IN ($in)");
        $stmt->execute([$bid, ...$ids]);
        $catalog = [];
        foreach ($stmt->fetchAll() as $p) {
            $catalog[(int) $p['id']] = $p;
        }

        // Variantes referenciadas (precio y etiqueta).
        $vids = [];
        foreach ($items as $i) {
            if (isset($i['variant_id']) && (int) $i['variant_id'] > 0) {
                $vids[] = (int) $i['variant_id'];
            }
        }
        $variants = [];
        if ($vids !== []) {
            $uniq = array_values(array_unique($vids));
            $vin  = implode(',', array_fill(0, count($uniq), '?'));
            $vstmt = $pdo->prepare("SELECT id, product_id, label, price FROM product_variants WHERE business_id = ? AND id IN ($vin)");
            $vstmt->execute([$bid, ...$uniq]);
            foreach ($vstmt->fetchAll() as $v) {
                $variants[(int) $v['id']] = $v;
            }
        }

        $pdo->beginTransaction();
        try {
            $number = (int) $pdo->query(
                'SELECT COALESCE(MAX(number), 0) + 1 FROM table_rounds WHERE session_id = ' . $sessionId
            )->fetchColumn();

            $pdo->prepare(
                'INSERT INTO table_rounds (business_id, session_id, number, status, note, created_by)
                 VALUES (?, ?, ?, "pending", ?, ?)'
            )->execute([$bid, $sessionId, $number, $note, $userId]);
            $roundId = (int) $pdo->lastInsertId();

            $stmt = $pdo->prepare(
                'INSERT INTO table_round_items
                    (business_id, session_id, round_id, product_id, variant_id, name, qty, unit_price, original_unit_price, discount_pct, note)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            );
            foreach ($items as $it) {
                $pid = (int) $it['product_id'];
                if (!isset($catalog[$pid])) {
                    throw new \RuntimeException('El producto ' . $pid . ' no existe');
                }
                $product   = $catalog[$pid];
                $qty       = max(1, (int) $it['qty']);
                $variantId = null;
                $name      = $product['name'];
                $price     = (float) $product['price'];

                if ((int) $product['has_variants'] === 1) {
                    $vid = (int) ($it['variant_id'] ?? 0);
                    if ($vid <= 0 || !isset($variants[$vid]) || (int) $variants[$vid]['product_id'] !== $pid) {
                        throw new \RuntimeException('Elegí una variante válida para ' . $product['name']);
                    }
                    $variantId = $vid;
                    $price     = (float) $variants[$vid]['price'];
                    $name      = $product['name'] . ' — ' . $variants[$vid]['label'];
                } elseif ((int) $product['is_open_price'] === 1) {
                    $up = $it['unit_price'] ?? null;
                    if (!is_numeric($up) || (float) $up <= 0) {
                        throw new \RuntimeException('Ingresá el precio de ' . $product['name']);
                    }
                    $price = (float) $up;
                }

                $origPrice   = null;
                $discountPct = 0.0;
                if (!empty($it['name']) && is_string($it['name'])) {
                    $name = trim($it['name']);
                }

                if (isset($it['unit_price']) && is_numeric($it['unit_price']) && (int) $product['is_open_price'] !== 1) {
                    $sentPrice = max(0.0, (float) $it['unit_price']);
                    if ($sentPrice > $price) {
                        $price = $sentPrice;
                    } elseif ($sentPrice < $price) {
                        $origPrice   = $price;
                        $price       = $sentPrice;
                        $discountPct = isset($it['discount_pct']) && is_numeric($it['discount_pct'])
                            ? (float) $it['discount_pct']
                            : ($origPrice > 0 ? round((1.0 - $price / $origPrice) * 100, 1) : 0.0);
                        if ($discountPct > 0 && !preg_match('/ \(-?\d+(?:\.\d+)?%\)$/', $name)) {
                            $pctTxt = rtrim(rtrim(number_format($discountPct, 1, '.', ''), '0'), '.');
                            $name .= " (-{$pctTxt}%)";
                        }
                    }
                }

                $stmt->execute([
                    $bid, $sessionId, $roundId, $pid, $variantId,
                    $name, $qty, $price, $origPrice, $discountPct,
                    isset($it['note']) ? trim((string) $it['note']) : null,
                ]);
            }

            $pdo->commit();
            return $roundId;
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }
    }

    public function getRound(int $bid, int $roundId): ?array
    {
        $pdo  = Database::pdo();
        $stmt = $pdo->prepare(
            'SELECT id, session_id, number, status, note, printed_at, created_at
               FROM table_rounds WHERE id = ? AND business_id = ? LIMIT 1'
        );
        $stmt->execute([$roundId, $bid]);
        $round = $stmt->fetch();
        if (!$round) {
            return null;
        }

        $stmt = $pdo->prepare(
            'SELECT id, product_id, name, qty, unit_price, original_unit_price, discount_pct, note, status
               FROM table_round_items WHERE round_id = ? ORDER BY id'
        );
        $stmt->execute([$roundId]);
        $items = array_map(static function (array $it): array {
            $it['id']         = (int) $it['id'];
            $it['product_id'] = $it['product_id'] !== null ? (int) $it['product_id'] : null;
            $it['qty']        = (int) $it['qty'];
            $it['unit_price'] = (float) $it['unit_price'];
            $it['original_unit_price'] = isset($it['original_unit_price']) && $it['original_unit_price'] !== null ? (float) $it['original_unit_price'] : null;
            $it['discount_pct'] = isset($it['discount_pct']) ? (float) $it['discount_pct'] : 0.0;
            $it['line_total'] = round($it['qty'] * $it['unit_price'], 2);
            return $it;
        }, $stmt->fetchAll());

        $round['id']         = (int) $round['id'];
        $round['session_id'] = (int) $round['session_id'];
        $round['number']     = (int) $round['number'];
        $round['items']      = $items;
        return $round;
    }

    // --- Estado / ítems -----------------------------------------------

    public function requestBill(int $bid, int $id): bool
    {
        $stmt = Database::pdo()->prepare(
            'UPDATE table_sessions SET status = "bill_requested"
              WHERE id = ? AND business_id = ? AND status = "open"'
        );
        $stmt->execute([$id, $bid]);
        return $stmt->rowCount() > 0;
    }

    public function cancelItem(int $bid, int $sessionId, int $itemId): bool
    {
        $stmt = Database::pdo()->prepare(
            'UPDATE table_round_items SET status = "cancelled"
              WHERE id = ? AND session_id = ? AND business_id = ? AND status = "ordered"'
        );
        $stmt->execute([$itemId, $sessionId, $bid]);
        return $stmt->rowCount() > 0;
    }

    /**
     * Aplica o quita un descuento a un ítem específico de la cuenta abierta.
     */
    public function discountItem(int $bid, int $sessionId, int $itemId, ?float $discountPct, ?float $discountAmount): bool
    {
        $pdo  = Database::pdo();
        $stmt = $pdo->prepare(
            'SELECT id, name, unit_price, original_unit_price, discount_pct
               FROM table_round_items
              WHERE id = ? AND session_id = ? AND business_id = ? AND status = "ordered"
              LIMIT 1'
        );
        $stmt->execute([$itemId, $sessionId, $bid]);
        $item = $stmt->fetch();
        if (!$item) {
            return false;
        }

        $origPrice = ($item['original_unit_price'] !== null && (float) $item['original_unit_price'] > 0)
            ? (float) $item['original_unit_price']
            : (float) $item['unit_price'];

        // Limpiar sufijos de descuento previos del nombre.
        $baseName = preg_replace('/ \(-(?:\d+(?:\.\d+)?%|\$[\d.,]+)\)$/', '', (string) $item['name']) ?? (string) $item['name'];

        if ($discountAmount !== null && $discountAmount > 0) {
            $amt     = min($origPrice, max(0.0, $discountAmount));
            $newUnit = max(0.0, round($origPrice - $amt, 2));
            $pct     = $origPrice > 0 ? round(($amt / $origPrice) * 100.0, 1) : 0.0;
            $newName = $amt > 0 ? $baseName . ' (-$' . number_format($amt, 0, ',', '.') . ')' : $baseName;
            $saveOrig = $amt > 0 ? $origPrice : null;
        } elseif ($discountPct !== null && $discountPct > 0) {
            $pct     = min(100.0, max(0.0, $discountPct));
            $newUnit = max(0.0, round($origPrice * (1.0 - $pct / 100.0), 2));
            $pctTxt  = rtrim(rtrim(number_format($pct, 1, '.', ''), '0'), '.');
            $newName = $baseName . " (-{$pctTxt}%)";
            $saveOrig = $origPrice;
        } else {
            $newUnit  = $origPrice;
            $pct      = 0.0;
            $newName  = $baseName;
            $saveOrig = null;
        }

        $upd = $pdo->prepare(
            'UPDATE table_round_items
                SET unit_price = ?, original_unit_price = ?, discount_pct = ?, name = ?
              WHERE id = ? AND session_id = ? AND business_id = ?'
        );
        $upd->execute([$newUnit, $saveOrig, $pct, $newName, $itemId, $sessionId, $bid]);
        return true;
    }

    public function isOpen(array $session): bool
    {
        return in_array($session['status'], self::OPEN_STATES, true);
    }

    // --- Maniobras (juntar / transferir) ------------------------------

    /** @return int[] ids de las mesas que ocupa la sesión */
    public function getSessionTableIds(int $sessionId): array
    {
        $stmt = Database::pdo()->prepare('SELECT table_id FROM session_tables WHERE session_id = ?');
        $stmt->execute([$sessionId]);
        return array_map('intval', $stmt->fetchAll(\PDO::FETCH_COLUMN));
    }

    /**
     * Reemplaza el conjunto de mesas de la sesión (sirve para transferir y
     * para juntar/soltar mesas). Valida que las mesas nuevas estén libres.
     *
     * @return array{ok:bool, error?:string, busy?:string}
     */
    public function replaceTables(int $bid, int $sessionId, array $tableIds): array
    {
        $current = $this->getSessionTableIds($sessionId);
        $incoming = array_values(array_unique(array_map('intval', $tableIds)));
        $newOnes  = array_values(array_diff($incoming, $current));

        if ($newOnes !== []) {
            $check = $this->validateTablesFree($bid, $newOnes);
            if (!($check['ok'] ?? false)) {
                return $check;
            }
        } else {
            // Igual validar que las que quedan existan y sean del negocio.
            $check = $this->validateTablesExist($bid, $incoming);
            if (!($check['ok'] ?? false)) {
                return $check;
            }
        }

        $pdo = Database::pdo();
        $pdo->beginTransaction();
        try {
            $pdo->prepare('DELETE FROM session_tables WHERE session_id = ?')->execute([$sessionId]);
            $stmt = $pdo->prepare('INSERT INTO session_tables (session_id, table_id) VALUES (?, ?)');
            foreach ($incoming as $tid) {
                $stmt->execute([$sessionId, $tid]);
            }
            $pdo->commit();
            return ['ok' => true];
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }
    }

    /** @return array{ok:bool, error?:string} */
    public function validateTablesExist(int $bid, array $tableIds): array
    {
        if ($tableIds === []) {
            return ['ok' => false, 'error' => 'La cuenta debe ocupar al menos una mesa'];
        }
        $in   = implode(',', array_fill(0, count($tableIds), '?'));
        $stmt = Database::pdo()->prepare(
            "SELECT COUNT(*) FROM tables WHERE business_id = ? AND is_active = 1 AND id IN ($in)"
        );
        $stmt->execute([$bid, ...$tableIds]);
        return (int) $stmt->fetchColumn() === count($tableIds)
            ? ['ok' => true]
            : ['ok' => false, 'error' => 'Alguna mesa no existe o está inactiva'];
    }

    /**
     * Fusiona la sesión origen dentro de la destino: mueve sus mesas, rondas
     * e ítems, y deja la origen cancelada. Las rondas se renumeran para no
     * colisionar con las de la destino.
     */
    public function mergeSessions(int $bid, int $targetId, int $sourceId): void
    {
        $pdo = Database::pdo();
        $pdo->beginTransaction();
        try {
            // Mesas de la origen que no estén ya en la destino.
            $targetTables = $this->getSessionTableIds($targetId);
            foreach ($this->getSessionTableIds($sourceId) as $tid) {
                if (!in_array($tid, $targetTables, true)) {
                    $pdo->prepare('INSERT INTO session_tables (session_id, table_id) VALUES (?, ?)')
                        ->execute([$targetId, $tid]);
                }
            }
            $pdo->prepare('DELETE FROM session_tables WHERE session_id = ?')->execute([$sourceId]);

            // Renumerar y mover rondas.
            $offset = (int) $pdo->query(
                'SELECT COALESCE(MAX(number), 0) FROM table_rounds WHERE session_id = ' . $targetId
            )->fetchColumn();
            $pdo->prepare('UPDATE table_rounds SET session_id = ?, number = number + ? WHERE session_id = ?')
                ->execute([$targetId, $offset, $sourceId]);

            // Mover ítems.
            $pdo->prepare('UPDATE table_round_items SET session_id = ? WHERE session_id = ?')
                ->execute([$targetId, $sourceId]);

            // Cerrar la origen como cancelada.
            $pdo->prepare(
                'UPDATE table_sessions
                    SET status = "cancelled", closed_at = NOW(),
                        note = CONCAT(COALESCE(note, ""), " [fusionada en #' . $targetId . ']")
                  WHERE id = ? AND business_id = ?'
            )->execute([$sourceId, $bid]);

            $pdo->commit();
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }
    }

    // --- Separar ítems a una cuenta "bis" -----------------------------

    /**
     * Mueve ítems (admite cantidades parciales) de una cuenta abierta a una
     * cuenta nueva "bis" que comparte la(s) misma(s) mesa(s). Es la única
     * operación que permite dos cuentas abiertas en una mesa que no es barra.
     *
     * - Los descuentos viajan con el ítem (se copian todas sus columnas).
     * - No se imprime nada: las rondas de la cuenta nueva son "espejo" de las
     *   originales y conservan su estado y su printed_at. Así, lo que Cocina
     *   todavía no terminó sigue a la vista y lo ya servido no reaparece.
     * - Si la cuenta de origen queda sin ítems activos se cierra sin generar
     *   una venta ($0, 0 productos).
     *
     * @param array<int, array{item_id:int, qty:int}> $moves
     * @return array{new_session_id:int, source_closed:bool}
     * @throws \InvalidArgumentException con mensajes pensados para quien usa el POS
     */
    public function splitOffItems(int $bid, int $userId, int $sessionId, array $moves): array
    {
        $pdo = Database::pdo();
        $pdo->beginTransaction();
        try {
            $stmt = $pdo->prepare(
                'SELECT id, status, label FROM table_sessions
                  WHERE id = ? AND business_id = ? FOR UPDATE'
            );
            $stmt->execute([$sessionId, $bid]);
            $session = $stmt->fetch();
            if (!$session) {
                throw new \InvalidArgumentException('Cuenta no encontrada');
            }
            if (!in_array($session['status'], self::OPEN_STATES, true)) {
                throw new \InvalidArgumentException('La cuenta no está abierta');
            }

            // Cantidad a mover por ítem (si un ítem viene repetido se suma).
            $want = [];
            foreach ($moves as $m) {
                $itemId = (int) ($m['item_id'] ?? 0);
                $qty    = (int) ($m['qty'] ?? 0);
                if ($itemId <= 0 || $qty <= 0) {
                    throw new \InvalidArgumentException('Producto o cantidad inválidos');
                }
                $want[$itemId] = ($want[$itemId] ?? 0) + $qty;
            }
            if ($want === []) {
                throw new \InvalidArgumentException('Elegí al menos un producto para separar');
            }

            // Ítems a mover (bloqueados), todos deben pertenecer a esta cuenta.
            $ids  = array_keys($want);
            $in   = implode(',', array_fill(0, count($ids), '?'));
            $stmt = $pdo->prepare(
                "SELECT * FROM table_round_items
                  WHERE business_id = ? AND session_id = ? AND status = 'ordered' AND id IN ($in)
                  ORDER BY id FOR UPDATE"
            );
            $stmt->execute([$bid, $sessionId, ...$ids]);
            $items = [];
            foreach ($stmt->fetchAll(\PDO::FETCH_ASSOC) as $row) {
                $items[(int) $row['id']] = $row;
            }
            foreach ($want as $itemId => $qty) {
                if (!isset($items[$itemId])) {
                    throw new \InvalidArgumentException('Un producto ya no está en la cuenta (¿lo anuló otra persona?)');
                }
                if ($qty > (int) $items[$itemId]['qty']) {
                    throw new \InvalidArgumentException('No se puede separar más cantidad de la que tiene la cuenta');
                }
            }

            // Rondas de origen de esos ítems.
            $roundIds = array_values(array_unique(array_map(
                static fn(array $r): int => (int) $r['round_id'],
                $items
            )));
            $rin  = implode(',', array_fill(0, count($roundIds), '?'));
            $stmt = $pdo->prepare(
                "SELECT id, number, status, printed_at FROM table_rounds
                  WHERE business_id = ? AND id IN ($rin) ORDER BY number FOR UPDATE"
            );
            $stmt->execute([$bid, ...$roundIds]);
            $rounds = $stmt->fetchAll(\PDO::FETCH_ASSOC);

            // Cuenta nueva sobre las mismas mesas (se saltea validateTablesFree
            // a propósito: esta es la excepción permitida).
            $tableIds = $this->getSessionTableIds($sessionId);
            $label    = $this->bisLabel($pdo, $bid, $session['label'] ?? null, $tableIds);
            $pdo->prepare(
                "INSERT INTO table_sessions (business_id, status, party_size, label, opened_by, note)
                 VALUES (?, 'open', NULL, ?, ?, ?)"
            )->execute([$bid, $label, $userId, 'Separada de la cuenta #' . $sessionId]);
            $newId = (int) $pdo->lastInsertId();

            $st = $pdo->prepare('INSERT INTO session_tables (session_id, table_id) VALUES (?, ?)');
            foreach ($tableIds as $tid) {
                $st->execute([$newId, $tid]);
            }

            // Una ronda espejo por cada ronda de origen: mismo estado, misma
            // marca de impresión (printed_at NULL queda NULL: no se imprime).
            $mirror = [];
            $n      = 0;
            $ri     = $pdo->prepare(
                'INSERT INTO table_rounds (business_id, session_id, number, status, note, created_by, printed_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)'
            );
            foreach ($rounds as $r) {
                $n++;
                $ri->execute([
                    $bid, $newId, $n, $r['status'],
                    'Movida desde la cuenta #' . $sessionId, $userId, $r['printed_at'],
                ]);
                $mirror[(int) $r['id']] = (int) $pdo->lastInsertId();
            }

            // Mover (completo) o partir (parcial) cada ítem.
            $moveAll  = $pdo->prepare('UPDATE table_round_items SET session_id = ?, round_id = ? WHERE id = ? AND business_id = ?');
            $reduce   = $pdo->prepare('UPDATE table_round_items SET qty = qty - ? WHERE id = ? AND business_id = ?');
            foreach ($want as $itemId => $qty) {
                $row      = $items[$itemId];
                $newRound = $mirror[(int) $row['round_id']];
                if ($qty === (int) $row['qty']) {
                    $moveAll->execute([$newId, $newRound, $itemId, $bid]);
                    continue;
                }
                $reduce->execute([$qty, $itemId, $bid]);
                $copy = $row;
                unset($copy['id']);
                $copy['session_id'] = $newId;
                $copy['round_id']   = $newRound;
                $copy['qty']        = $qty;
                $cols = array_keys($copy);
                $pdo->prepare(
                    'INSERT INTO table_round_items (`' . implode('`,`', $cols) . '`) VALUES ('
                    . implode(',', array_fill(0, count($cols), '?')) . ')'
                )->execute(array_values($copy));
            }

            // Rondas de origen que quedaron vacías y seguían en Cocina: sus
            // ítems ahora figuran en la ronda espejo, no deben quedar fantasmas.
            $left = $pdo->prepare("SELECT COUNT(*) FROM table_round_items WHERE round_id = ? AND status = 'ordered'");
            $done = $pdo->prepare(
                "UPDATE table_rounds SET status = 'served',
                        note = LEFT(CONCAT(COALESCE(note, ''), ' [movida a la cuenta #" . $newId . "]'), 255)
                  WHERE id = ? AND business_id = ?"
            );
            foreach ($rounds as $r) {
                $left->execute([(int) $r['id']]);
                if ((int) $left->fetchColumn() === 0
                    && in_array($r['status'], ['pending', 'preparing', 'ready'], true)) {
                    $done->execute([(int) $r['id'], $bid]);
                }
            }

            // Cuenta de origen vacía: se cierra como cobrada en $0, sin venta.
            $stmt = $pdo->prepare("SELECT COUNT(*) FROM table_round_items WHERE session_id = ? AND status = 'ordered'");
            $stmt->execute([$sessionId]);
            $sourceClosed = (int) $stmt->fetchColumn() === 0;
            if ($sourceClosed) {
                $pdo->prepare(
                    "UPDATE table_sessions
                        SET status = 'closed', closed_at = NOW(),
                            note = LEFT(CONCAT(COALESCE(note, ''), ' [vacía: productos movidos a #" . $newId . "]'), 255)
                      WHERE id = ? AND business_id = ?"
                )->execute([$sessionId, $bid]);
            }

            $pdo->commit();
            return ['new_session_id' => $newId, 'source_closed' => $sourceClosed];
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }
    }

    /** Nombre de la cuenta nueva: "Bis", "Bis 2"… sin colisionar con cuentas abiertas existentes. */
    private function bisLabel(\PDO $pdo, int $bid, ?string $sourceLabel, array $tableIds): string
    {
        $base = trim((string) preg_replace('/\s*·?\s*Bis(\s+\d+)?$/iu', '', trim((string) $sourceLabel)));
        $taken = [];
        if ($tableIds !== []) {
            $in   = implode(',', array_fill(0, count($tableIds), '?'));
            $stmt = $pdo->prepare(
                "SELECT DISTINCT s.label
                   FROM table_sessions s
                   JOIN session_tables st ON st.session_id = s.id
                  WHERE s.business_id = ? AND s.status IN ('open', 'bill_requested')
                    AND s.label IS NOT NULL AND st.table_id IN ($in)"
            );
            $stmt->execute([$bid, ...$tableIds]);
            foreach ($stmt->fetchAll(\PDO::FETCH_COLUMN) as $lbl) {
                $taken[strtolower(trim((string) $lbl))] = true;
            }
        } else {
            $stmt = $pdo->prepare(
                "SELECT DISTINCT s.label
                   FROM table_sessions s
                  WHERE s.business_id = ? AND s.status IN ('open', 'bill_requested')
                    AND s.label IS NOT NULL
                    AND NOT EXISTS (SELECT 1 FROM session_tables st WHERE st.session_id = s.id)"
            );
            $stmt->execute([$bid]);
            foreach ($stmt->fetchAll(\PDO::FETCH_COLUMN) as $lbl) {
                $taken[strtolower(trim((string) $lbl))] = true;
            }
        }

        $idx = 1;
        do {
            $suffix    = $idx === 1 ? 'Bis' : 'Bis ' . $idx;
            $raw       = $base !== '' ? $base . ' · ' . $suffix : $suffix;
            $candidate = preg_match('/^.{0,60}/us', $raw, $m) === 1 ? $m[0] : substr($raw, 0, 60);
            $idx++;
        } while (isset($taken[strtolower($candidate)]) && $idx < 100);

        return $candidate;
    }

    // --- Cierre -------------------------------------------------------

    /**
     * Ítems cobrables (no anulados) con el flag de stock del producto.
     * @return array<array{id:int, product_id:?int, name:string, qty:int,
     *                      unit_price:float, track_stock:bool}>
     */
    public function getOrderedItems(int $bid, int $sessionId): array
    {
        $stmt = Database::pdo()->prepare(
            'SELECT i.id, i.product_id, i.variant_id, i.name, i.qty, i.unit_price,
                    COALESCE(p.track_stock, 0) AS track_stock
               FROM table_round_items i
          LEFT JOIN products p ON p.id = i.product_id
              WHERE i.session_id = ? AND i.business_id = ? AND i.status = "ordered"
              ORDER BY i.id'
        );
        $stmt->execute([$sessionId, $bid]);
        return array_map(static function (array $i): array {
            return [
                'id'          => (int) $i['id'],
                'product_id'  => $i['product_id'] !== null ? (int) $i['product_id'] : null,
                'variant_id'  => $i['variant_id'] !== null ? (int) $i['variant_id'] : null,
                'name'        => $i['name'],
                'qty'         => (int) $i['qty'],
                'unit_price'  => (float) $i['unit_price'],
                'track_stock' => (bool) $i['track_stock'],
            ];
        }, $stmt->fetchAll());
    }

    public function markClosed(int $bid, int $sessionId): void
    {
        Database::pdo()->prepare(
            'UPDATE table_sessions SET status = "closed", closed_at = NOW()
              WHERE id = ? AND business_id = ?'
        )->execute([$sessionId, $bid]);
    }

    public function cancelSession(int $bid, int $sessionId): bool
    {
        $stmt = Database::pdo()->prepare(
            'UPDATE table_sessions SET status = "cancelled", closed_at = NOW()
              WHERE id = ? AND business_id = ? AND status IN ("open", "bill_requested")'
        );
        $stmt->execute([$sessionId, $bid]);
        return $stmt->rowCount() > 0;
    }
}
