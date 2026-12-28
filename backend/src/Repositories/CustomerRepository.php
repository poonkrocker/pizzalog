<?php
namespace Pizzalog\Repositories;

use Pizzalog\Core\Database;

class CustomerRepository
{
    private static bool $ensured = false;
    private static bool $hasAddressesTable = false;

    public function __construct()
    {
        self::ensureSchema();
    }

    public static function ensureSchema(): void
    {
        if (self::$ensured) {
            return;
        }
        try {
            $pdo = Database::pdo();
            $pdo->exec("
                CREATE TABLE IF NOT EXISTS customers (
                    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
                    business_id INT UNSIGNED NOT NULL,
                    name VARCHAR(120) NOT NULL,
                    phone VARCHAR(40) NULL,
                    email VARCHAR(120) NULL,
                    address VARCHAR(255) NULL,
                    notes TEXT NULL,
                    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    INDEX idx_customers_business (business_id),
                    INDEX idx_customers_phone (business_id, phone)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            ");
            $pdo->exec("
                CREATE TABLE IF NOT EXISTS customer_addresses (
                    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
                    business_id INT UNSIGNED NOT NULL,
                    customer_id INT UNSIGNED NOT NULL,
                    label VARCHAR(60) NULL DEFAULT NULL,
                    address VARCHAR(255) NOT NULL,
                    notes VARCHAR(255) NULL DEFAULT NULL,
                    is_primary TINYINT(1) NOT NULL DEFAULT 0,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    INDEX idx_ca_customer (business_id, customer_id),
                    INDEX idx_ca_biz (business_id)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            ");
            self::$hasAddressesTable = (bool) $pdo->query("SHOW TABLES LIKE 'customer_addresses'")->fetch();
            self::$ensured = true;
        } catch (\Throwable $e) {
            try {
                self::$hasAddressesTable = (bool) Database::pdo()->query("SHOW TABLES LIKE 'customer_addresses'")->fetch();
            } catch (\Throwable) {
                self::$hasAddressesTable = false;
            }
        }
    }

    /**
     * Normaliza un número telefónico dejando solo dígitos significativos para comparación
     * (últimos 10 dígitos en números de Argentina con prefijo 54/549/0/15, o todos los dígitos si tiene menos de 10).
     */
    public static function normalizePhoneKey(?string $raw): string
    {
        if ($raw === null) {
            return '';
        }
        $digits = preg_replace('/\D+/', '', $raw) ?? '';
        if ($digits === '' || strlen($digits) < 6) {
            return '';
        }
        if (str_starts_with($digits, '549') && strlen($digits) >= 12) {
            $digits = substr($digits, 3);
        } elseif (str_starts_with($digits, '54') && strlen($digits) >= 11) {
            $digits = substr($digits, 2);
        }
        if (str_starts_with($digits, '0')) {
            $digits = substr($digits, 1);
        }
        if (strlen($digits) === 12 && preg_match('/^(\d{2,4})15(\d{6,8})$/', $digits, $m)) {
            $digits = $m[1] . $m[2];
        }
        if (strlen($digits) > 10) {
            $digits = substr($digits, -10);
        }
        return $digits;
    }

    /** Normaliza texto de dirección para deduplicar variantes triviales. */
    public static function normalizeAddressKey(?string $raw): string
    {
        if ($raw === null) {
            return '';
        }
        $s = mb_strtolower(trim($raw));
        $s = strtr($s, ['á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ü' => 'u', 'ñ' => 'n']);
        $s = preg_replace('/[^a-z0-9\s]/u', ' ', $s) ?? $s;
        $s = preg_replace('/\s+/', ' ', $s) ?? $s;
        return trim($s);
    }

    /**
     * Guarda automáticamente al cliente en la planilla de clientes si su número de teléfono
     * no existe previamente en el negocio (compara EXCLUSIVAMENTE por teléfono, nunca por nombre).
     * Si el cliente ya existe y el pedido trae una dirección nueva, la suma a customer_addresses.
     */
    public function upsertByPhone(int $bid, ?string $name, ?string $phone, ?string $address = null, ?string $notes = null): ?int
    {
        $cleanPhone = trim((string) $phone);
        $phoneKey   = self::normalizePhoneKey($cleanPhone);
        if ($phoneKey === '') {
            return null;
        }

        $pdo  = Database::pdo();
        $stmt = $pdo->prepare(
            'SELECT id, phone, address FROM customers WHERE business_id = ? AND phone IS NOT NULL AND phone != ""'
        );
        $stmt->execute([$bid]);

        foreach ($stmt->fetchAll() as $row) {
            $existingKey = self::normalizePhoneKey((string) $row['phone']);
            if ($existingKey !== '' && $existingKey === $phoneKey) {
                $existingId = (int) $row['id'];
                $cleanAddr  = trim((string) $address);
                if ($cleanAddr !== '') {
                    if (empty(trim((string) ($row['address'] ?? '')))) {
                        $pdo->prepare('UPDATE customers SET address = ? WHERE id = ? AND business_id = ?')
                            ->execute([mb_substr($cleanAddr, 0, 255), $existingId, $bid]);
                    }
                    $this->addAddressIfMissing($bid, $existingId, $cleanAddr);
                }
                return $existingId;
            }
        }

        $cleanName = trim((string) $name);
        if ($cleanName === '') {
            $cleanName = 'Cliente ' . $cleanPhone;
        }
        $cleanAddr  = trim((string) $address) ?: null;
        $cleanNotes = trim((string) $notes) ?: null;

        return $this->create($bid, [
            'name'    => mb_substr($cleanName, 0, 120),
            'phone'   => mb_substr($cleanPhone, 0, 40),
            'email'   => null,
            'address' => $cleanAddr ? mb_substr($cleanAddr, 0, 255) : null,
            'notes'   => $cleanNotes,
        ]);
    }

    /** Lista clientes originales; soporta búsqueda y orden por nombre o fecha. */
    public function list(int $bid, ?string $q = null, int $limit = 500, string $sort = 'name_asc'): array
    {
        $limit  = min(max($limit, 1), 1000);
        $params = [$bid];
        $sql    = 'SELECT id, name, phone, email, address, notes, created_at
                     FROM customers WHERE business_id = ?';
        if ($q !== null && $q !== '') {
            $sql     .= ' AND (name LIKE ? OR phone LIKE ? OR address LIKE ? OR email LIKE ?)';
            $like     = '%' . $q . '%';
            $params[] = $like;
            $params[] = $like;
            $params[] = $like;
            $params[] = $like;
        }

        $orderBy = match ($sort) {
            'name_desc' => 'name DESC, id DESC',
            'date_desc' => 'created_at DESC, id DESC',
            'date_asc'  => 'created_at ASC, id ASC',
            default     => 'name ASC, id ASC',
        };
        $sql .= ' ORDER BY ' . $orderBy . ' LIMIT ' . $limit;

        $stmt = Database::pdo()->prepare($sql);
        $stmt->execute($params);
        $rows = array_map([$this, 'cast'], $stmt->fetchAll());
        return $this->attachAddresses($bid, $rows);
    }

    /** Lista TODOS los clientes del negocio (sin límite chico) con sus direcciones. */
    public function listAll(int $bid): array
    {
        $stmt = Database::pdo()->prepare(
            'SELECT id, name, phone, email, address, notes, created_at
               FROM customers
              WHERE business_id = ?
              ORDER BY id ASC'
        );
        $stmt->execute([$bid]);
        $rows = array_map([$this, 'cast'], $stmt->fetchAll());
        return $this->attachAddresses($bid, $rows);
    }

    public function get(int $bid, int $id): ?array
    {
        $stmt = Database::pdo()->prepare(
            'SELECT id, name, phone, email, address, notes, created_at
               FROM customers WHERE id = ? AND business_id = ? LIMIT 1'
        );
        $stmt->execute([$id, $bid]);
        $row = $stmt->fetch();
        if (!$row) {
            return null;
        }
        $list = $this->attachAddresses($bid, [$this->cast($row)]);
        return $list[0] ?? null;
    }

    public function create(int $bid, array $d): int
    {
        $addresses      = $this->normalizeAddressesPayload($d['addresses'] ?? null, $d['address'] ?? null);
        $primaryAddress = $this->extractPrimaryAddress($addresses, $d['address'] ?? null);

        $pdo = Database::pdo();
        $pdo->prepare(
            'INSERT INTO customers (business_id, name, phone, email, address, notes)
             VALUES (?, ?, ?, ?, ?, ?)'
        )->execute([$bid, $d['name'], $d['phone'], $d['email'], $primaryAddress, $d['notes']]);
        $id = (int) $pdo->lastInsertId();

        if ($addresses !== []) {
            $this->replaceAddresses($bid, $id, $addresses);
        }

        return $id;
    }

    public function update(int $bid, int $id, array $d): void
    {
        $hasAddressesInput = array_key_exists('addresses', $d) && is_array($d['addresses']);
        $addresses         = $hasAddressesInput
            ? $this->normalizeAddressesPayload($d['addresses'], $d['address'] ?? null)
            : [];
        $primaryAddress    = $hasAddressesInput
            ? $this->extractPrimaryAddress($addresses, null)
            : ($d['address'] ?? null);

        Database::pdo()->prepare(
            'UPDATE customers
                SET name = ?, phone = ?, email = ?, address = ?, notes = ?
              WHERE id = ? AND business_id = ?'
        )->execute([$d['name'], $d['phone'], $d['email'], $primaryAddress, $d['notes'], $id, $bid]);

        if ($hasAddressesInput) {
            $this->replaceAddresses($bid, $id, $addresses);
        } elseif (!empty($primaryAddress)) {
            $this->addAddressIfMissing($bid, $id, (string) $primaryAddress, 'Principal', true);
        }
    }

    public function delete(int $bid, int $id): void
    {
        $pdo = Database::pdo();
        if (self::$hasAddressesTable) {
            $pdo->prepare('DELETE FROM customer_addresses WHERE customer_id = ? AND business_id = ?')
                ->execute([$id, $bid]);
        }
        $pdo->prepare('DELETE FROM customers WHERE id = ? AND business_id = ?')
            ->execute([$id, $bid]);
    }

    /** Reemplaza la lista completa de direcciones de un cliente y sincroniza customers.address. */
    public function replaceAddresses(int $bid, int $customerId, array $addresses): void
    {
        if (!self::$hasAddressesTable) {
            return;
        }
        $clean = $this->normalizeAddressesPayload($addresses, null);
        $pdo   = Database::pdo();
        $pdo->prepare('DELETE FROM customer_addresses WHERE business_id = ? AND customer_id = ?')
            ->execute([$bid, $customerId]);

        $stmt = $pdo->prepare(
            'INSERT INTO customer_addresses (business_id, customer_id, label, address, notes, is_primary)
             VALUES (?, ?, ?, ?, ?, ?)'
        );
        foreach ($clean as $a) {
            $stmt->execute([
                $bid,
                $customerId,
                $a['label'],
                mb_substr($a['address'], 0, 255),
                $a['notes'],
                $a['is_primary'] ? 1 : 0,
            ]);
        }

        $primaryAddress = $this->extractPrimaryAddress($clean, null);
        $pdo->prepare('UPDATE customers SET address = ? WHERE id = ? AND business_id = ?')
            ->execute([$primaryAddress, $customerId, $bid]);
    }

    /** Agrega una dirección a customer_addresses si aún no existe una equivalente para ese cliente. */
    public function addAddressIfMissing(
        int $bid,
        int $customerId,
        string $address,
        ?string $label = null,
        bool $makePrimaryIfFirst = false
    ): void {
        if (!self::$hasAddressesTable) {
            return;
        }
        $cleanAddr = trim($address);
        $normKey   = self::normalizeAddressKey($cleanAddr);
        if ($normKey === '') {
            return;
        }

        $pdo  = Database::pdo();
        $stmt = $pdo->prepare(
            'SELECT id, address, is_primary FROM customer_addresses WHERE business_id = ? AND customer_id = ?'
        );
        $stmt->execute([$bid, $customerId]);
        $existing = $stmt->fetchAll();

        foreach ($existing as $row) {
            if (self::normalizeAddressKey((string) $row['address']) === $normKey) {
                return;
            }
        }

        $isFirst = count($existing) === 0;
        $isPrimary = ($isFirst || $makePrimaryIfFirst) ? 1 : 0;
        if ($isPrimary === 1 && !$isFirst) {
            $pdo->prepare('UPDATE customer_addresses SET is_primary = 0 WHERE business_id = ? AND customer_id = ?')
                ->execute([$bid, $customerId]);
        }
        $finalLabel = $label ?? ($isFirst ? 'Principal' : 'Dirección ' . (count($existing) + 1));

        $pdo->prepare(
            'INSERT INTO customer_addresses (business_id, customer_id, label, address, notes, is_primary)
             VALUES (?, ?, ?, ?, NULL, ?)'
        )->execute([$bid, $customerId, mb_substr($finalLabel, 0, 60), mb_substr($cleanAddr, 0, 255), $isPrimary]);
    }

    /**
     * Adjunta el array `addresses` a cada cliente. Si no tiene registros en `customer_addresses`
     * pero tiene `customers.address`, devuelve esa dirección como dirección principal sintetizada.
     */
    private function attachAddresses(int $bid, array $customers): array
    {
        if ($customers === []) {
            return [];
        }

        $byCustomer = [];
        if (self::$hasAddressesTable) {
            $ids = array_map(static fn($c) => (int) $c['id'], $customers);
            $in  = implode(',', array_fill(0, count($ids), '?'));
            $stmt = Database::pdo()->prepare(
                "SELECT id, customer_id, label, address, notes, is_primary
                   FROM customer_addresses
                  WHERE business_id = ? AND customer_id IN ($in)
                  ORDER BY is_primary DESC, id ASC"
            );
            $stmt->execute(array_merge([$bid], $ids));
            foreach ($stmt->fetchAll() as $r) {
                $cid = (int) $r['customer_id'];
                $byCustomer[$cid][] = [
                    'id'         => (int) $r['id'],
                    'label'      => $r['label'] !== null ? (string) $r['label'] : null,
                    'address'    => (string) $r['address'],
                    'notes'      => $r['notes'] !== null ? (string) $r['notes'] : null,
                    'is_primary' => (int) $r['is_primary'] === 1,
                ];
            }
        }

        foreach ($customers as &$c) {
            $cid  = (int) $c['id'];
            $list = $byCustomer[$cid] ?? [];
            $legacyAddr = trim((string) ($c['address'] ?? ''));

            if ($legacyAddr !== '') {
                $legacyKey = self::normalizeAddressKey($legacyAddr);
                $exists = false;
                foreach ($list as $a) {
                    if (self::normalizeAddressKey($a['address']) === $legacyKey) {
                        $exists = true;
                        break;
                    }
                }
                if (!$exists) {
                    array_unshift($list, [
                        'id'         => null,
                        'label'      => $list === [] ? 'Principal' : 'Guardada',
                        'address'    => $legacyAddr,
                        'notes'      => null,
                        'is_primary' => $list === [],
                    ]);
                }
            }

            $c['addresses'] = $list;
            if ($c['address'] === null && $list !== []) {
                $c['address'] = $list[0]['address'];
            }
        }
        unset($c);

        return $customers;
    }

    /**
     * @return array<int, array{label:?string, address:string, notes:?string, is_primary:bool}>
     */
    private function normalizeAddressesPayload(mixed $rawAddresses, ?string $fallbackAddress): array
    {
        $out  = [];
        $seen = [];

        if (is_array($rawAddresses)) {
            foreach ($rawAddresses as $item) {
                if (is_string($item)) {
                    $addr = trim($item);
                    $lbl  = null;
                    $note = null;
                    $prim = false;
                } elseif (is_array($item)) {
                    $addr = trim((string) ($item['address'] ?? ''));
                    $lbl  = trim((string) ($item['label'] ?? '')) ?: null;
                    $note = trim((string) ($item['notes'] ?? '')) ?: null;
                    $prim = !empty($item['is_primary']);
                } else {
                    continue;
                }
                $key = self::normalizeAddressKey($addr);
                if ($key === '' || isset($seen[$key])) {
                    continue;
                }
                $seen[$key] = true;
                $out[] = [
                    'label'      => $lbl ? mb_substr($lbl, 0, 60) : null,
                    'address'    => mb_substr($addr, 0, 255),
                    'notes'      => $note ? mb_substr($note, 0, 255) : null,
                    'is_primary' => $prim,
                ];
            }
        }

        if ($out === [] && $fallbackAddress !== null && trim($fallbackAddress) !== '') {
            $out[] = [
                'label'      => 'Principal',
                'address'    => mb_substr(trim($fallbackAddress), 0, 255),
                'notes'      => null,
                'is_primary' => true,
            ];
        }

        if ($out !== []) {
            $hasPrimary = false;
            foreach ($out as $a) {
                if ($a['is_primary']) {
                    $hasPrimary = true;
                    break;
                }
            }
            if (!$hasPrimary) {
                $out[0]['is_primary'] = true;
            }
            // Garantizar una sola dirección marcada como principal
            $found = false;
            foreach ($out as $i => $a) {
                if ($a['is_primary']) {
                    if ($found) {
                        $out[$i]['is_primary'] = false;
                    }
                    $found = true;
                }
                if ($out[$i]['label'] === null) {
                    $out[$i]['label'] = $out[$i]['is_primary'] ? 'Principal' : ('Dirección ' . ($i + 1));
                }
            }
        }

        return $out;
    }

    private function extractPrimaryAddress(array $addresses, ?string $fallback): ?string
    {
        foreach ($addresses as $a) {
            if (!empty($a['is_primary']) && !empty($a['address'])) {
                return $a['address'];
            }
        }
        if (isset($addresses[0]['address'])) {
            return $addresses[0]['address'];
        }
        $clean = trim((string) ($fallback ?? ''));
        return $clean !== '' ? mb_substr($clean, 0, 255) : null;
    }

    private function cast(array $r): array
    {
        $r['id'] = (int) $r['id'];
        return $r;
    }
}
