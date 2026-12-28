<?php
namespace Pizzalog\Services;

use Pizzalog\Core\Config;
use Pizzalog\Core\Database;
use Pizzalog\Repositories\CustomerRepository;

/**
 * Servicio de clientes unificados, analítica de pedidos recurrentes
 * y conciliación/formateo inteligente conectado a DeepSeek.
 */
class CustomerReconcilerService
{
    private CustomerRepository $repo;

    public function __construct()
    {
        $this->repo = new CustomerRepository();
    }

    /**
     * Construye la vista unificada de todos los clientes del negocio:
     * combina registros de `customers` + clientes que solo aparecen en `orders`,
     * detecta duplicados por teléfono normalizado o nombre/email exacto, y reúne
     * todas sus direcciones distintas y métricas básicas.
     */
    public function buildUnifiedView(int $bid, ?string $q = null, string $sort = 'name_asc'): array
    {
        $rawCustomers = $this->repo->listAll($bid);
        $orderAgg     = $this->aggregateOrdersByCustomerKey($bid);

        // Agrupar clientes de `customers` por clave estable (teléfono 10 dígitos, sino nombre normalizado)
        $groups = [];
        foreach ($rawCustomers as $c) {
            $phoneKey = CustomerRepository::normalizePhoneKey($c['phone'] ?? null);
            $nameKey  = self::normalizeNameKey((string) ($c['name'] ?? ''));
            $key      = $phoneKey !== '' ? ('p:' . $phoneKey) : ('n:' . ($nameKey !== '' ? $nameKey : 'id:' . $c['id']));

            if (!isset($groups[$key])) {
                $groups[$key] = [
                    'key'                 => $key,
                    'primary_customer_id' => (int) $c['id'],
                    'source_customer_ids' => [(int) $c['id']],
                    'in_crm'              => true,
                    'name'                => (string) $c['name'],
                    'phone'               => $c['phone'],
                    'email'               => $c['email'],
                    'notes'               => $c['notes'],
                    'addresses'           => [],
                    'address_keys'        => [],
                    'created_at'          => (string) $c['created_at'],
                    'last_activity_at'    => (string) $c['created_at'],
                    'orders_count'        => 0,
                    'total_spent'         => 0.0,
                    'last_order_at'       => null,
                    'source_records'      => [$c],
                ];
            } else {
                $g = &$groups[$key];
                $g['source_customer_ids'][] = (int) $c['id'];
                $g['source_records'][]      = $c;
                // Preferir un nombre real antes que "Cliente 351..."
                if (self::isGenericName($g['name']) && !self::isGenericName((string) $c['name'])) {
                    $g['name'] = (string) $c['name'];
                }
                if (empty($g['phone']) && !empty($c['phone'])) {
                    $g['phone'] = $c['phone'];
                }
                if (empty($g['email']) && !empty($c['email'])) {
                    $g['email'] = $c['email'];
                }
                if (!empty($c['notes'])) {
                    $g['notes'] = self::mergeNotes($g['notes'], (string) $c['notes']);
                }
                if ((string) $c['created_at'] < $g['created_at']) {
                    $g['created_at'] = (string) $c['created_at'];
                }
                if ((string) $c['created_at'] > $g['last_activity_at']) {
                    $g['last_activity_at'] = (string) $c['created_at'];
                }
                unset($g);
            }

            foreach (($c['addresses'] ?? []) as $addr) {
                $this->pushUniqueAddress($groups[$key], (string) $addr['address'], $addr['label'] ?? null, $addr['notes'] ?? null, !empty($addr['is_primary']), $addr['id'] ?? null);
            }
        }

        // Cruzar con pedidos históricos (enriquece estadísticas, agrega direcciones nuevas y descubre clientes solo en `orders`)
        foreach ($orderAgg as $okey => $oa) {
            $targetKey = null;
            if (isset($groups[$okey])) {
                $targetKey = $okey;
            } elseif ($oa['phone_key'] !== '' && isset($groups['p:' . $oa['phone_key']])) {
                $targetKey = 'p:' . $oa['phone_key'];
            } elseif ($oa['name_key'] !== '' && isset($groups['n:' . $oa['name_key']])) {
                $targetKey = 'n:' . $oa['name_key'];
            }

            if ($targetKey !== null) {
                $g = &$groups[$targetKey];
                $g['orders_count'] += $oa['orders_count'];
                $g['total_spent']   = round($g['total_spent'] + $oa['total_spent'], 2);
                if ($oa['last_order_at'] !== null && ($g['last_order_at'] === null || $oa['last_order_at'] > $g['last_order_at'])) {
                    $g['last_order_at'] = $oa['last_order_at'];
                }
                if ($oa['last_order_at'] !== null && $oa['last_order_at'] > $g['last_activity_at']) {
                    $g['last_activity_at'] = $oa['last_order_at'];
                }
                if ($oa['first_order_at'] !== null && $oa['first_order_at'] < $g['created_at']) {
                    $g['created_at'] = $oa['first_order_at'];
                }
                if (self::isGenericName($g['name']) && !self::isGenericName($oa['name'])) {
                    $g['name'] = $oa['name'];
                }
                foreach ($oa['addresses'] as $oaAddr) {
                    $this->pushUniqueAddress($g, $oaAddr, 'De pedidos', null, false, null);
                }
                unset($g);
            } else {
                $groups[$okey] = [
                    'key'                 => $okey,
                    'primary_customer_id' => null,
                    'source_customer_ids' => [],
                    'in_crm'              => false,
                    'name'                => $oa['name'],
                    'phone'               => $oa['phone'],
                    'email'               => null,
                    'notes'               => null,
                    'addresses'           => [],
                    'address_keys'        => [],
                    'created_at'          => $oa['first_order_at'] ?? date('Y-m-d H:i:s'),
                    'last_activity_at'    => $oa['last_order_at'] ?? ($oa['first_order_at'] ?? date('Y-m-d H:i:s')),
                    'orders_count'        => $oa['orders_count'],
                    'total_spent'         => round($oa['total_spent'], 2),
                    'last_order_at'       => $oa['last_order_at'],
                    'source_records'      => [],
                ];
                foreach ($oa['addresses'] as $idx => $oaAddr) {
                    $this->pushUniqueAddress($groups[$okey], $oaAddr, $idx === 0 ? 'Principal' : 'Dirección ' . ($idx + 1), null, $idx === 0, null);
                }
            }
        }

        // Limpiar campos internos y aplicar filtro de búsqueda
        $qNorm = $q !== null ? self::normalizeSearch($q) : '';
        $result = [];
        $stats  = [
            'total_unified'       => 0,
            'total_raw_crm'       => count($rawCustomers),
            'duplicate_groups'    => 0,
            'orders_only_count'   => 0,
            'multi_address_count' => 0,
        ];

        foreach ($groups as $g) {
            $dupCount = count($g['source_customer_ids']);
            $stats['total_unified']++;
            if ($dupCount > 1) {
                $stats['duplicate_groups']++;
            }
            if (!$g['in_crm']) {
                $stats['orders_only_count']++;
            }
            if (count($g['addresses']) > 1) {
                $stats['multi_address_count']++;
            }

            if ($qNorm !== '') {
                $haystack = self::normalizeSearch(
                    $g['name'] . ' ' . ($g['phone'] ?? '') . ' ' . ($g['email'] ?? '') . ' '
                    . implode(' ', array_map(static fn($a) => $a['address'], $g['addresses']))
                );
                if (!str_contains($haystack, $qNorm)) {
                    continue;
                }
            }

            $result[] = [
                'key'                 => $g['key'],
                'primary_customer_id' => $g['primary_customer_id'],
                'source_customer_ids' => $g['source_customer_ids'],
                'duplicate_count'     => $dupCount,
                'in_crm'              => $g['in_crm'],
                'name'                => $g['name'],
                'phone'               => $g['phone'],
                'email'               => $g['email'],
                'notes'               => $g['notes'],
                'address'             => $g['addresses'][0]['address'] ?? null,
                'addresses'           => $g['addresses'],
                'orders_count'        => $g['orders_count'],
                'total_spent'         => $g['total_spent'],
                'avg_ticket'          => $g['orders_count'] > 0 ? round($g['total_spent'] / $g['orders_count'], 2) : 0.0,
                'created_at'          => $g['created_at'],
                'last_order_at'       => $g['last_order_at'],
                'last_activity_at'    => $g['last_activity_at'],
            ];
        }

        usort($result, static function (array $a, array $b) use ($sort): int {
            return match ($sort) {
                'name_desc' => strcasecmp($b['name'], $a['name']),
                'date_desc' => strcmp($b['last_activity_at'], $a['last_activity_at']),
                'date_asc'  => strcmp($a['created_at'], $b['created_at']),
                default     => strcasecmp($a['name'], $b['name']),
            };
        });

        return [
            'customers' => $result,
            'stats'     => $stats,
        ];
    }

    /**
     * Panel 3: Analítica de pedidos recurrentes, frecuencia, gasto, ticket promedio,
     * productos favoritos, canal/medio de pago preferido y direcciones usadas.
     */
    public function buildInsights(
        int $bid,
        int $minOrders = 1,
        ?string $segment = null,
        ?string $q = null,
        string $sort = 'orders_desc'
    ): array {
        $pdo = Database::pdo();

        // Mapear clientes CRM por teléfono normalizado para enlazar customer_id y direcciones guardadas
        $crmAll = $this->repo->listAll($bid);
        $crmByPhone = [];
        $crmByName  = [];
        foreach ($crmAll as $c) {
            $pk = CustomerRepository::normalizePhoneKey($c['phone'] ?? null);
            if ($pk !== '' && !isset($crmByPhone[$pk])) {
                $crmByPhone[$pk] = $c;
            }
            $nk = self::normalizeNameKey((string) $c['name']);
            if ($nk !== '' && !isset($crmByName[$nk])) {
                $crmByName[$nk] = $c;
            }
        }

        $stmt = $pdo->prepare(
            'SELECT id, order_number, channel, status, customer_name, customer_phone,
                    address, total, payment_method, created_at
               FROM orders
              WHERE business_id = ? AND status != "cancelled"
              ORDER BY created_at ASC'
        );
        $stmt->execute([$bid]);
        $orders = $stmt->fetchAll();

        // Cargar ítems de esos pedidos para calcular productos favoritos por cliente
        $itemsByOrder = [];
        if ($orders !== []) {
            $orderIds = array_map(static fn($o) => (int) $o['id'], $orders);
            $in = implode(',', array_fill(0, count($orderIds), '?'));
            $iStmt = $pdo->prepare(
                "SELECT order_id, product_name, quantity
                   FROM order_items
                  WHERE order_id IN ($in)
                    AND LOWER(product_name) NOT LIKE 'envío%'
                    AND LOWER(product_name) NOT LIKE 'envio%'
                    AND LOWER(product_name) NOT LIKE 'recargo%'"
            );
            $iStmt->execute($orderIds);
            foreach ($iStmt->fetchAll() as $it) {
                $itemsByOrder[(int) $it['order_id']][] = $it;
            }
        }

        $nowTs = time();
        $profiles = [];

        foreach ($orders as $o) {
            $rawName  = trim((string) ($o['customer_name'] ?? ''));
            $rawPhone = trim((string) ($o['customer_phone'] ?? ''));
            $phoneKey = CustomerRepository::normalizePhoneKey($rawPhone);
            $nameKey  = self::normalizeNameKey($rawName);

            if ($phoneKey === '' && ($nameKey === '' || $nameKey === 'cliente carta web')) {
                continue;
            }

            $key = $phoneKey !== '' ? ('p:' . $phoneKey) : ('n:' . $nameKey);
            if (!isset($profiles[$key])) {
                $crm = ($phoneKey !== '' && isset($crmByPhone[$phoneKey]))
                    ? $crmByPhone[$phoneKey]
                    : ($nameKey !== '' && isset($crmByName[$nameKey]) ? $crmByName[$nameKey] : null);

                $profiles[$key] = [
                    'key'             => $key,
                    'customer_id'     => $crm ? (int) $crm['id'] : null,
                    'name'            => $crm && !self::isGenericName((string) $crm['name'])
                        ? (string) $crm['name']
                        : ($rawName !== '' ? $rawName : ('Cliente ' . $rawPhone)),
                    'phone'           => $crm && !empty($crm['phone']) ? (string) $crm['phone'] : ($rawPhone !== '' ? $rawPhone : null),
                    'addresses'       => [],
                    'address_keys'    => [],
                    'orders_count'    => 0,
                    'total_spent'     => 0.0,
                    'first_order_at'  => (string) $o['created_at'],
                    'last_order_at'   => (string) $o['created_at'],
                    'order_dates'     => [],
                    'channels'        => [],
                    'payment_methods' => [],
                    'products'        => [],
                ];

                if ($crm && !empty($crm['addresses'])) {
                    foreach ($crm['addresses'] as $ca) {
                        $ak = CustomerRepository::normalizeAddressKey($ca['address']);
                        if ($ak !== '' && !isset($profiles[$key]['address_keys'][$ak])) {
                            $profiles[$key]['address_keys'][$ak] = true;
                            $profiles[$key]['addresses'][] = $ca['address'];
                        }
                    }
                }
            }

            $p = &$profiles[$key];
            if (self::isGenericName($p['name']) && $rawName !== '' && !self::isGenericName($rawName)) {
                $p['name'] = $rawName;
            }
            $p['orders_count']++;
            $p['total_spent'] = round($p['total_spent'] + (float) $o['total'], 2);
            $dt = (string) $o['created_at'];
            if ($dt < $p['first_order_at']) {
                $p['first_order_at'] = $dt;
            }
            if ($dt > $p['last_order_at']) {
                $p['last_order_at'] = $dt;
            }
            $ts = strtotime($dt);
            if ($ts !== false) {
                $p['order_dates'][] = $ts;
            }

            $addr = trim((string) ($o['address'] ?? ''));
            $ak   = CustomerRepository::normalizeAddressKey($addr);
            if ($ak !== '' && !isset($p['address_keys'][$ak])) {
                $p['address_keys'][$ak] = true;
                $p['addresses'][] = $addr;
            }

            $ch = (string) ($o['channel'] ?? 'web');
            $p['channels'][$ch] = ($p['channels'][$ch] ?? 0) + 1;

            if (!empty($o['payment_method'])) {
                $pm = (string) $o['payment_method'];
                $p['payment_methods'][$pm] = ($p['payment_methods'][$pm] ?? 0) + 1;
            }

            foreach (($itemsByOrder[(int) $o['id']] ?? []) as $it) {
                $pname = trim((string) $it['product_name']);
                if ($pname === '') {
                    continue;
                }
                $qty = max(1, (int) round((float) $it['quantity']));
                $p['products'][$pname] = ($p['products'][$pname] ?? 0) + $qty;
            }
            unset($p);
        }

        // Resumen global KPIs (calculado sobre todos los clientes que pidieron, antes de filtros visuales)
        $totalOrdering  = count($profiles);
        $recurrentCount = 0;
        $vipCount       = 0;
        $atRiskCount    = 0;
        $multiAddrCount = 0;
        $sumOrders      = 0;
        $sumRevenue     = 0.0;

        $qNorm = $q !== null ? self::normalizeSearch($q) : '';
        $rows  = [];

        foreach ($profiles as $p) {
            $count = $p['orders_count'];
            $sumOrders  += $count;
            $sumRevenue += $p['total_spent'];

            $lastTs = strtotime($p['last_order_at']) ?: $nowTs;
            $daysSinceLast = max(0, (int) floor(($nowTs - $lastTs) / 86400));

            $avgDaysBetween = null;
            if (count($p['order_dates']) >= 2) {
                sort($p['order_dates']);
                $spanDays = ($p['order_dates'][count($p['order_dates']) - 1] - $p['order_dates'][0]) / 86400;
                $avgDaysBetween = round($spanDays / (count($p['order_dates']) - 1), 1);
            }

            if ($count >= 2 && $daysSinceLast >= 30) {
                $seg = 'at_risk';
                $atRiskCount++;
                $recurrentCount++;
            } elseif ($count >= 5) {
                $seg = 'vip';
                $vipCount++;
                $recurrentCount++;
            } elseif ($count >= 2) {
                $seg = 'recurrent';
                $recurrentCount++;
            } else {
                $seg = 'new';
            }

            if (count($p['addresses']) > 1) {
                $multiAddrCount++;
            }

            arsort($p['products']);
            $topProducts = [];
            foreach (array_slice($p['products'], 0, 3, true) as $pname => $qty) {
                $topProducts[] = ['name' => $pname, 'qty' => (int) $qty];
            }

            arsort($p['channels']);
            $favChannel = array_key_first($p['channels']) ?: null;

            arsort($p['payment_methods']);
            $favPayment = array_key_first($p['payment_methods']) ?: null;

            if ($count < $minOrders) {
                continue;
            }
            if ($segment !== null && $segment !== '' && $segment !== 'all') {
                if ($segment === 'recurrent_all' && $count < 2) {
                    continue;
                } elseif ($segment !== 'recurrent_all' && $seg !== $segment) {
                    continue;
                }
            }
            if ($qNorm !== '') {
                $haystack = self::normalizeSearch(
                    $p['name'] . ' ' . ($p['phone'] ?? '') . ' ' . implode(' ', $p['addresses'])
                );
                if (!str_contains($haystack, $qNorm)) {
                    continue;
                }
            }

            $rows[] = [
                'key'                     => $p['key'],
                'customer_id'             => $p['customer_id'],
                'name'                    => $p['name'],
                'phone'                   => $p['phone'],
                'addresses'               => $p['addresses'],
                'orders_count'            => $count,
                'total_spent'             => $p['total_spent'],
                'avg_ticket'              => $count > 0 ? round($p['total_spent'] / $count, 2) : 0.0,
                'first_order_at'          => $p['first_order_at'],
                'last_order_at'           => $p['last_order_at'],
                'days_since_last_order'   => $daysSinceLast,
                'avg_days_between_orders' => $avgDaysBetween,
                'favorite_products'       => $topProducts,
                'favorite_channel'        => $favChannel,
                'favorite_payment_method' => $favPayment,
                'segment'                 => $seg,
            ];
        }

        usort($rows, static function (array $a, array $b) use ($sort): int {
            return match ($sort) {
                'spent_desc'  => $b['total_spent'] <=> $a['total_spent'],
                'recent_desc' => strcmp($b['last_order_at'], $a['last_order_at']),
                'ticket_desc' => $b['avg_ticket'] <=> $a['avg_ticket'],
                default       => ($b['orders_count'] <=> $a['orders_count']) ?: ($b['total_spent'] <=> $a['total_spent']),
            };
        });

        return [
            'summary' => [
                'total_ordering_customers' => $totalOrdering,
                'recurrent_customers'      => $recurrentCount,
                'vip_customers'            => $vipCount,
                'at_risk_customers'        => $atRiskCount,
                'repeat_rate_pct'          => $totalOrdering > 0 ? round(($recurrentCount / $totalOrdering) * 100, 1) : 0.0,
                'avg_orders_per_customer'  => $totalOrdering > 0 ? round($sumOrders / $totalOrdering, 2) : 0.0,
                'total_orders'             => $sumOrders,
                'total_revenue'            => round($sumRevenue, 2),
                'avg_ticket'               => $sumOrders > 0 ? round($sumRevenue / $sumOrders, 2) : 0.0,
                'multi_address_customers'  => $multiAddrCount,
            ],
            'customers' => $rows,
        ];
    }

    /**
     * Genera una vista previa de conciliación y formateo conectando a DeepSeek
     * (con fallback determinístico local si no hay API key o falla la red).
     */
    public function previewReconcile(int $bid, ?string $overrideApiKey = null): array
    {
        $rawCustomers = $this->repo->listAll($bid);
        $unified      = $this->buildUnifiedView($bid, null, 'name_asc');

        $dsCfg   = Config::get('deepseek', []);
        $apiKey  = trim((string) ($overrideApiKey ?: ($dsCfg['api_key'] ?? '')));
        $baseUrl = (string) ($dsCfg['base_url'] ?? 'https://api.deepseek.com/chat/completions');
        $model   = (string) ($dsCfg['model'] ?? 'deepseek-chat');

        // 1) Preparar acciones base (determinísticas): fusiones por teléfono + formateo local + clientes solo en pedidos
        $actions = [];

        // Mapa de IDs ya absorbidos en una fusión determinística
        $handledIds = [];

        foreach ($unified['customers'] as $u) {
            if (!$u['in_crm']) {
                // Cliente que solo existe en `orders` → proponer importación al CRM
                $formattedName  = self::formatPersonName($u['name']);
                $formattedPhone = self::formatArPhone($u['phone']);
                $formattedAddrs = $this->formatAddressList($u['addresses']);
                $actions[] = [
                    'action_id'            => 'imp_' . substr(md5($u['key']), 0, 10),
                    'type'                 => 'import_from_orders',
                    'primary_customer_id'  => null,
                    'merge_customer_ids'   => [],
                    'reason'               => sprintf('Aparece en %d pedido(s) pero aún no está en la agenda de clientes', $u['orders_count']),
                    'before'               => [
                        'name'      => $u['name'],
                        'phone'     => $u['phone'],
                        'email'     => null,
                        'addresses' => array_map(static fn($a) => $a['address'], $u['addresses']),
                    ],
                    'after'                => [
                        'name'      => $formattedName,
                        'phone'     => $formattedPhone,
                        'email'     => null,
                        'notes'     => null,
                        'addresses' => $formattedAddrs,
                    ],
                    'source'               => 'orders',
                ];
                continue;
            }

            if ($u['duplicate_count'] > 1) {
                $primaryId = (int) $u['primary_customer_id'];
                $mergeIds  = array_values(array_filter(
                    $u['source_customer_ids'],
                    static fn($id) => (int) $id !== $primaryId
                ));
                foreach ($u['source_customer_ids'] as $sid) {
                    $handledIds[(int) $sid] = true;
                }
                $actions[] = [
                    'action_id'            => 'mrg_' . $primaryId,
                    'type'                 => 'merge',
                    'primary_customer_id'  => $primaryId,
                    'merge_customer_ids'   => $mergeIds,
                    'reason'               => sprintf('Unifica %d registros duplicados conservando %d dirección(es)', $u['duplicate_count'], count($u['addresses'])),
                    'before'               => [
                        'name'      => $u['name'],
                        'phone'     => $u['phone'],
                        'email'     => $u['email'],
                        'addresses' => array_map(static fn($a) => $a['address'], $u['addresses']),
                    ],
                    'after'                => [
                        'name'      => self::formatPersonName($u['name']),
                        'phone'     => self::formatArPhone($u['phone']),
                        'email'     => $u['email'] ? mb_strtolower(trim($u['email'])) : null,
                        'notes'     => $u['notes'],
                        'addresses' => $this->formatAddressList($u['addresses']),
                    ],
                    'source'               => 'local',
                ];
            }
        }

        // 2) Enriquecer / refinar con DeepSeek sobre los clientes del CRM (en lotes de hasta 40)
        $aiUsed  = false;
        $aiNote  = null;
        $aiMap   = []; // primary_id => proposal

        if ($apiKey !== '' && $rawCustomers !== []) {
            $chunks = array_chunk($rawCustomers, 40);
            $aiFailures = 0;
            foreach ($chunks as $chunk) {
                $res = $this->callDeepSeekForChunk($apiKey, $baseUrl, $model, $chunk);
                if ($res === null) {
                    $aiFailures++;
                    continue;
                }
                $aiUsed = true;
                foreach ($res as $item) {
                    $pid = isset($item['primary_id']) ? (int) $item['primary_id'] : 0;
                    if ($pid <= 0) {
                        continue;
                    }
                    $aiMap[$pid] = $item;
                }
            }
            if (!$aiUsed && $aiFailures > 0) {
                $aiNote = 'DeepSeek no respondió a tiempo o devolvió un error; se generó la vista previa con normalización local.';
            } elseif ($aiUsed) {
                $aiNote = 'Análisis completado con DeepSeek (' . $model . '). Revisá los cambios antes de aplicar.';
            }
        } else {
            $aiNote = 'Sin clave de DeepSeek configurada en el servidor; se aplicó normalización local. Podés ingresar una API Key de DeepSeek arriba para conciliación con IA.';
        }

        // Indexar clientes CRM por ID
        $byId = [];
        foreach ($rawCustomers as $c) {
            $byId[(int) $c['id']] = $c;
        }

        // Aplicar propuestas de DeepSeek (fusiones adicionales + mejoras de nombre/teléfono/direcciones)
        $consumedByAiMerge = [];
        foreach ($aiMap as $pid => $prop) {
            if (!isset($byId[$pid])) {
                continue;
            }
            $aiMergeIds = [];
            if (!empty($prop['merge_ids']) && is_array($prop['merge_ids'])) {
                foreach ($prop['merge_ids'] as $mid) {
                    $midInt = (int) $mid;
                    if ($midInt > 0 && $midInt !== $pid && isset($byId[$midInt]) && !isset($handledIds[$midInt])) {
                        $aiMergeIds[] = $midInt;
                        $consumedByAiMerge[$midInt] = true;
                    }
                }
            }

            // Si ya existía una acción merge para este primary_id, enriquecerla con el formateo de DeepSeek
            $updatedExisting = false;
            foreach ($actions as &$act) {
                if ($act['primary_customer_id'] === $pid) {
                    $act['merge_customer_ids'] = array_values(array_unique(array_merge($act['merge_customer_ids'], $aiMergeIds)));
                    if (!empty($prop['name'])) {
                        $act['after']['name'] = trim((string) $prop['name']);
                    }
                    if (!empty($prop['phone'])) {
                        $act['after']['phone'] = trim((string) $prop['phone']);
                    }
                    if (!empty($prop['addresses']) && is_array($prop['addresses'])) {
                        $act['after']['addresses'] = $this->formatAddressList($prop['addresses']);
                    }
                    if (!empty($prop['reason'])) {
                        $act['reason'] = (string) $prop['reason'];
                    }
                    $act['source'] = 'deepseek';
                    $updatedExisting = true;
                    break;
                }
            }
            unset($act);
            if ($updatedExisting) {
                continue;
            }

            $orig = $byId[$pid];
            $allAddrs = $orig['addresses'] ?? [];
            foreach ($aiMergeIds as $mid) {
                foreach (($byId[$mid]['addresses'] ?? []) as $ma) {
                    $allAddrs[] = $ma;
                }
            }

            $newName  = !empty($prop['name']) ? trim((string) $prop['name']) : self::formatPersonName((string) $orig['name']);
            $newPhone = array_key_exists('phone', $prop) && $prop['phone'] !== null && trim((string) $prop['phone']) !== ''
                ? trim((string) $prop['phone'])
                : self::formatArPhone($orig['phone']);
            $newAddrs = (!empty($prop['addresses']) && is_array($prop['addresses']))
                ? $this->formatAddressList($prop['addresses'])
                : $this->formatAddressList($allAddrs);

            $origAddrStrings = array_map(static fn($a) => $a['address'], $orig['addresses'] ?? []);
            $newAddrStrings  = array_map(static fn($a) => $a['address'], $newAddrs);

            $changed = $aiMergeIds !== []
                || $newName !== (string) $orig['name']
                || ($newPhone ?? '') !== (string) ($orig['phone'] ?? '')
                || $newAddrStrings !== $origAddrStrings;

            if ($changed) {
                $handledIds[$pid] = true;
                $actions[] = [
                    'action_id'           => ($aiMergeIds !== [] ? 'aimrg_' : 'aifmt_') . $pid,
                    'type'                => $aiMergeIds !== [] ? 'merge' : 'format',
                    'primary_customer_id' => $pid,
                    'merge_customer_ids'  => $aiMergeIds,
                    'reason'              => !empty($prop['reason'])
                        ? (string) $prop['reason']
                        : ($aiMergeIds !== [] ? 'Duplicado detectado por DeepSeek' : 'Estandarización de nombre, teléfono y direcciones'),
                    'before'              => [
                        'name'      => $orig['name'],
                        'phone'     => $orig['phone'],
                        'email'     => $orig['email'],
                        'addresses' => $origAddrStrings,
                    ],
                    'after'               => [
                        'name'      => $newName,
                        'phone'     => $newPhone,
                        'email'     => $orig['email'] ? mb_strtolower(trim((string) $orig['email'])) : null,
                        'notes'     => $orig['notes'],
                        'addresses' => $newAddrs,
                    ],
                    'source'              => 'deepseek',
                ];
            }
        }

        // 3) Para cualquier cliente restante no tocado por DeepSeek, sugerir formateo local si mejora datos
        foreach ($rawCustomers as $c) {
            $cid = (int) $c['id'];
            if (isset($handledIds[$cid]) || isset($consumedByAiMerge[$cid])) {
                continue;
            }
            $origAddrs = $c['addresses'] ?? [];
            $fmtName   = self::formatPersonName((string) $c['name']);
            $fmtPhone  = self::formatArPhone($c['phone']);
            $fmtEmail  = $c['email'] ? mb_strtolower(trim((string) $c['email'])) : null;
            $fmtAddrs  = $this->formatAddressList($origAddrs);

            $origAddrStr = array_map(static fn($a) => $a['address'], $origAddrs);
            $fmtAddrStr  = array_map(static fn($a) => $a['address'], $fmtAddrs);

            if (
                $fmtName !== (string) $c['name']
                || ($fmtPhone ?? '') !== (string) ($c['phone'] ?? '')
                || ($fmtEmail ?? '') !== (string) ($c['email'] ?? '')
                || $fmtAddrStr !== $origAddrStr
            ) {
                $actions[] = [
                    'action_id'           => 'fmt_' . $cid,
                    'type'                => 'format',
                    'primary_customer_id' => $cid,
                    'merge_customer_ids'  => [],
                    'reason'              => 'Normalización de mayúsculas, formato de teléfono AR y direcciones',
                    'before'              => [
                        'name'      => $c['name'],
                        'phone'     => $c['phone'],
                        'email'     => $c['email'],
                        'addresses' => $origAddrStr,
                    ],
                    'after'               => [
                        'name'      => $fmtName,
                        'phone'     => $fmtPhone,
                        'email'     => $fmtEmail,
                        'notes'     => $c['notes'],
                        'addresses' => $fmtAddrs,
                    ],
                    'source'              => 'local',
                ];
            }
        }

        // Ordenar: primero merges, luego imports, luego formats
        $prio = ['merge' => 0, 'import_from_orders' => 1, 'format' => 2];
        usort($actions, static fn($a, $b) => ($prio[$a['type']] ?? 9) <=> ($prio[$b['type']] ?? 9));

        return [
            'ai_used'          => $aiUsed,
            'ai_model'         => $aiUsed ? $model : null,
            'ai_note'          => $aiNote,
            'has_server_key'   => trim((string) ($dsCfg['api_key'] ?? '')) !== '',
            'total_actions'    => count($actions),
            'actions'          => $actions,
        ];
    }

    /**
     * Aplica las acciones de conciliación aprobadas por el usuario dentro de una transacción.
     */
    public function applyReconcile(int $bid, array $actions): array
    {
        $pdo = Database::pdo();
        $appliedFormats = 0;
        $mergedRecords  = 0;
        $importedCount  = 0;
        $addressesSaved = 0;

        $pdo->beginTransaction();
        try {
            foreach ($actions as $act) {
                if (!is_array($act)) {
                    continue;
                }
                $type  = (string) ($act['type'] ?? '');
                $after = is_array($act['after'] ?? null) ? $act['after'] : [];
                $name  = trim((string) ($after['name'] ?? ''));
                if ($name === '') {
                    continue;
                }
                $phone     = trim((string) ($after['phone'] ?? '')) ?: null;
                $email     = trim((string) ($after['email'] ?? '')) ?: null;
                $notes     = trim((string) ($after['notes'] ?? '')) ?: null;
                $addresses = is_array($after['addresses'] ?? null) ? $after['addresses'] : [];

                if ($type === 'import_from_orders') {
                    $newId = $this->repo->create($bid, [
                        'name'      => mb_substr($name, 0, 120),
                        'phone'     => $phone ? mb_substr($phone, 0, 40) : null,
                        'email'     => $email ? mb_substr($email, 0, 120) : null,
                        'address'   => null,
                        'addresses' => $addresses,
                        'notes'     => $notes,
                    ]);
                    if ($newId > 0) {
                        $importedCount++;
                        $addressesSaved += count($addresses);
                    }
                    continue;
                }

                $primaryId = (int) ($act['primary_customer_id'] ?? 0);
                if ($primaryId <= 0) {
                    continue;
                }
                $existingPrimary = $this->repo->get($bid, $primaryId);
                if (!$existingPrimary) {
                    continue;
                }

                // Recolectar direcciones y notas de todos los duplicados a fusionar para no perder nada
                $combinedNotes = $notes ?? $existingPrimary['notes'];
                $combinedAddrs = $addresses;
                foreach (($existingPrimary['addresses'] ?? []) as $ea) {
                    $combinedAddrs[] = $ea;
                }

                $mergeIds = is_array($act['merge_customer_ids'] ?? null)
                    ? array_values(array_unique(array_filter(array_map('intval', $act['merge_customer_ids']), static fn($id) => $id > 0 && $id !== $primaryId)))
                    : [];

                foreach ($mergeIds as $mid) {
                    $dup = $this->repo->get($bid, $mid);
                    if (!$dup) {
                        continue;
                    }
                    if (!empty($dup['notes'])) {
                        $combinedNotes = self::mergeNotes($combinedNotes, (string) $dup['notes']);
                    }
                    if ($email === null && !empty($dup['email'])) {
                        $email = (string) $dup['email'];
                    }
                    foreach (($dup['addresses'] ?? []) as $da) {
                        $combinedAddrs[] = $da;
                    }
                    $this->repo->delete($bid, $mid);
                    $mergedRecords++;
                }

                $this->repo->update($bid, $primaryId, [
                    'name'      => mb_substr($name, 0, 120),
                    'phone'     => $phone ? mb_substr($phone, 0, 40) : null,
                    'email'     => $email ? mb_substr($email, 0, 120) : null,
                    'address'   => null,
                    'addresses' => $combinedAddrs,
                    'notes'     => $combinedNotes,
                ]);
                $appliedFormats++;
                $addressesSaved += count($combinedAddrs);
            }

            $pdo->commit();
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }

        return [
            'applied_formats'      => $appliedFormats,
            'merged_records'       => $mergedRecords,
            'imported_from_orders' => $importedCount,
            'addresses_saved'      => $addressesSaved,
        ];
    }

    // -----------------------------------------------------------------

    /**
     * Invoca a DeepSeek para analizar un lote de clientes, detectar duplicados sutiles
     * y devolver nombres, teléfonos AR y múltiples direcciones formateadas en JSON estricto.
     */
    private function callDeepSeekForChunk(string $apiKey, string $baseUrl, string $model, array $chunk): ?array
    {
        $compact = array_map(static fn(array $c): array => [
            'id'        => (int) $c['id'],
            'name'      => $c['name'],
            'phone'     => $c['phone'],
            'email'     => $c['email'],
            'addresses' => array_values(array_map(static fn($a) => $a['address'], $c['addresses'] ?? [])),
        ], $chunk);

        $systemPrompt = 'Sos un asistente de limpieza y conciliación de base de datos CRM de clientes para una pizzería en Argentina. '
            . 'Recibís un array JSON de clientes con id, name, phone, email y addresses (un cliente puede tener VARIAS direcciones). '
            . 'Tu tarea: '
            . '1) Formatear nombres propios correctamente (Title Case, sin basura ni espacios extra). '
            . '2) Formatear teléfonos argentinos prolijamente (ej. +54 9 351 123-4567 o 351 123-4567 si son 10 dígitos locales; nunca inventes números). '
            . '3) Formatear y deduplicar direcciones (ej. "Av. Colón 1250", "B° Nueva Córdoba"), CONSERVANDO todas las direcciones distintas de un mismo cliente y poniendo una etiqueta corta útil (ej. "Principal", "Trabajo", "Dirección 2"). '
            . '4) Si dos o más registros son claramente la misma persona (mismo teléfono con otro formato, o mismo nombre + dirección muy parecida), unificalos usando primary_id (el menor o más completo) y merge_ids (los demás IDs), combinando TODAS sus direcciones distintas. '
            . 'Respondé EXCLUSIVAMENTE un objeto JSON válido con la forma: '
            . '{"proposals":[{"primary_id":123,"merge_ids":[],"name":"Nombre Formateado","phone":"+54 9 351 ...","addresses":[{"label":"Principal","address":"Calle 123","is_primary":true}],"reason":"breve explicación"}]}. '
            . 'Incluí solo clientes que tengan algún cambio de formato o fusión.';

        $payload = [
            'model'           => $model,
            'temperature'     => 0.0,
            'response_format' => ['type' => 'json_object'],
            'messages'        => [
                ['role' => 'system', 'content' => $systemPrompt],
                ['role' => 'user', 'content' => json_encode($compact, JSON_UNESCAPED_UNICODE)],
            ],
        ];

        $ch = curl_init($baseUrl);
        if (!$ch) {
            return null;
        }
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST           => true,
            CURLOPT_TIMEOUT        => 30,
            CURLOPT_CONNECTTIMEOUT => 8,
            CURLOPT_HTTPHEADER     => [
                'Content-Type: application/json',
                'Authorization: Bearer ' . $apiKey,
            ],
            CURLOPT_POSTFIELDS     => json_encode($payload, JSON_UNESCAPED_UNICODE),
        ]);

        $raw    = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);

        if (!is_string($raw) || $raw === '' || $status >= 400) {
            error_log('[pizzalog-customers] DeepSeek error HTTP ' . $status);
            return null;
        }

        $decoded = json_decode($raw, true);
        $content = $decoded['choices'][0]['message']['content'] ?? '';
        if (!is_string($content) || trim($content) === '') {
            return null;
        }

        $clean = trim(preg_replace('/```(?:json)?|```/', '', $content) ?? $content);
        $json  = json_decode($clean, true);
        $props = $json['proposals'] ?? null;
        return is_array($props) ? $props : null;
    }

    /** Agrega pedidos históricos no cancelados por clave de cliente (teléfono o nombre). */
    private function aggregateOrdersByCustomerKey(int $bid): array
    {
        $stmt = Database::pdo()->prepare(
            'SELECT customer_name, customer_phone, address, total, created_at
               FROM orders
              WHERE business_id = ? AND status != "cancelled"
              ORDER BY created_at ASC'
        );
        $stmt->execute([$bid]);

        $map = [];
        foreach ($stmt->fetchAll() as $o) {
            $name  = trim((string) ($o['customer_name'] ?? ''));
            $phone = trim((string) ($o['customer_phone'] ?? ''));
            $pk    = CustomerRepository::normalizePhoneKey($phone);
            $nk    = self::normalizeNameKey($name);

            if ($pk === '' && ($nk === '' || $nk === 'cliente carta web')) {
                continue;
            }
            $key = $pk !== '' ? ('p:' . $pk) : ('n:' . $nk);
            if (!isset($map[$key])) {
                $map[$key] = [
                    'phone_key'      => $pk,
                    'name_key'       => $nk,
                    'name'           => $name !== '' ? $name : ('Cliente ' . $phone),
                    'phone'          => $phone !== '' ? $phone : null,
                    'addresses'      => [],
                    'address_keys'   => [],
                    'orders_count'   => 0,
                    'total_spent'    => 0.0,
                    'first_order_at' => (string) $o['created_at'],
                    'last_order_at'  => (string) $o['created_at'],
                ];
            }
            $m = &$map[$key];
            if (self::isGenericName($m['name']) && $name !== '' && !self::isGenericName($name)) {
                $m['name'] = $name;
            }
            $m['orders_count']++;
            $m['total_spent'] = round($m['total_spent'] + (float) $o['total'], 2);
            $dt = (string) $o['created_at'];
            if ($dt < $m['first_order_at']) {
                $m['first_order_at'] = $dt;
            }
            if ($dt > $m['last_order_at']) {
                $m['last_order_at'] = $dt;
            }
            $addr = trim((string) ($o['address'] ?? ''));
            $ak   = CustomerRepository::normalizeAddressKey($addr);
            if ($ak !== '' && !isset($m['address_keys'][$ak])) {
                $m['address_keys'][$ak] = true;
                $m['addresses'][] = $addr;
            }
            unset($m);
        }

        return $map;
    }

    private function pushUniqueAddress(
        array &$group,
        string $address,
        ?string $label,
        ?string $notes,
        bool $isPrimary,
        ?int $id
    ): void {
        $clean = trim($address);
        $key   = CustomerRepository::normalizeAddressKey($clean);
        if ($key === '' || isset($group['address_keys'][$key])) {
            return;
        }
        $group['address_keys'][$key] = true;
        $isFirst = count($group['addresses']) === 0;
        $group['addresses'][] = [
            'id'         => $id,
            'label'      => $label ?: ($isFirst ? 'Principal' : ('Dirección ' . (count($group['addresses']) + 1))),
            'address'    => $clean,
            'notes'      => $notes,
            'is_primary' => $isFirst ? true : $isPrimary,
        ];
    }

    private function formatAddressList(array $rawList): array
    {
        $out  = [];
        $seen = [];
        foreach ($rawList as $item) {
            if (is_string($item)) {
                $addr = $item;
                $lbl  = null;
                $note = null;
                $prim = false;
            } elseif (is_array($item)) {
                $addr = (string) ($item['address'] ?? '');
                $lbl  = isset($item['label']) && trim((string) $item['label']) !== '' ? trim((string) $item['label']) : null;
                $note = isset($item['notes']) && trim((string) $item['notes']) !== '' ? trim((string) $item['notes']) : null;
                $prim = !empty($item['is_primary']);
            } else {
                continue;
            }
            $formatted = self::formatAddressText($addr);
            $key = CustomerRepository::normalizeAddressKey($formatted);
            if ($key === '' || isset($seen[$key])) {
                continue;
            }
            $seen[$key] = true;
            $idx = count($out);
            $out[] = [
                'label'      => $lbl ?: ($idx === 0 ? 'Principal' : ('Dirección ' . ($idx + 1))),
                'address'    => $formatted,
                'notes'      => $note,
                'is_primary' => $idx === 0 ? true : $prim,
            ];
        }
        return $out;
    }

    public static function formatPersonName(string $raw): string
    {
        $clean = preg_replace('/\s+/', ' ', trim($raw)) ?? trim($raw);
        if ($clean === '') {
            return $clean;
        }
        $lower = mb_strtolower($clean, 'UTF-8');
        $words = explode(' ', $lower);
        $minor = ['de', 'del', 'la', 'las', 'los', 'y', 'e'];
        foreach ($words as $i => $w) {
            if ($w === '') {
                continue;
            }
            if ($i > 0 && in_array($w, $minor, true)) {
                $words[$i] = $w;
            } else {
                $words[$i] = mb_strtoupper(mb_substr($w, 0, 1, 'UTF-8'), 'UTF-8') . mb_substr($w, 1, null, 'UTF-8');
            }
        }
        return implode(' ', $words);
    }

    public static function formatArPhone(?string $raw): ?string
    {
        if ($raw === null || trim($raw) === '') {
            return null;
        }
        $key = CustomerRepository::normalizePhoneKey($raw);
        if (strlen($key) === 10) {
            // Formato limpio AR: +54 9 351 123-4567 (código 3 dígitos) o +54 9 11 1234-5678
            if (str_starts_with($key, '11')) {
                return '+54 9 11 ' . substr($key, 2, 4) . '-' . substr($key, 6, 4);
            }
            return '+54 9 ' . substr($key, 0, 3) . ' ' . substr($key, 3, 3) . '-' . substr($key, 6, 4);
        }
        return trim($raw);
    }

    public static function formatAddressText(string $raw): string
    {
        $clean = preg_replace('/\s+/', ' ', trim($raw)) ?? trim($raw);
        if ($clean === '') {
            return '';
        }
        $clean = preg_replace('/\bAv\.?\s+/iu', 'Av. ', $clean) ?? $clean;
        $clean = preg_replace('/\bBv\.?\s+/iu', 'Bv. ', $clean) ?? $clean;
        // Normalizar palabras de calle que vinieron todo en minúsculas o todo en mayúsculas (ej: "AV colon 1250" -> "Av. Colon 1250")
        $body = preg_replace('/^(?:Av\.|Bv\.)\s+/u', '', $clean) ?? $clean;
        if ($body === mb_strtoupper($body, 'UTF-8') || $body === mb_strtolower($body, 'UTF-8')) {
            $clean = self::formatPersonName($clean);
            $clean = preg_replace('/\bAv\.?\s+/iu', 'Av. ', $clean) ?? $clean;
            $clean = preg_replace('/\bBv\.?\s+/iu', 'Bv. ', $clean) ?? $clean;
        }
        return trim($clean);
    }

    private static function normalizeNameKey(string $name): string
    {
        $s = mb_strtolower(trim($name));
        $s = strtr($s, ['á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ü' => 'u', 'ñ' => 'n']);
        $s = preg_replace('/[^a-z0-9\s]/u', ' ', $s) ?? $s;
        $s = preg_replace('/\s+/', ' ', $s) ?? $s;
        return trim($s);
    }

    private static function normalizeSearch(string $s): string
    {
        $s = mb_strtolower(trim($s));
        return strtr($s, ['á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ü' => 'u', 'ñ' => 'n']);
    }

    private static function isGenericName(string $name): bool
    {
        $n = mb_strtolower(trim($name));
        return $n === '' || str_starts_with($n, 'cliente ') || $n === 'cliente carta web' || $n === 'sin nombre';
    }

    private static function mergeNotes(?string $a, string $b): string
    {
        $a = trim((string) ($a ?? ''));
        $b = trim($b);
        if ($a === '') {
            return $b;
        }
        if ($b === '' || str_contains($a, $b)) {
            return $a;
        }
        return $a . ' | ' . $b;
    }
}
