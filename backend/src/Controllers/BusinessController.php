<?php

declare(strict_types=1);

namespace Pizzalog\Controllers;

use Pizzalog\Core\Database;
use Pizzalog\Core\Request;
use Pizzalog\Core\Response;
use Pizzalog\Repositories\BusinessRepository;

/**
 * Perfil del negocio y opciones operativas (como comandera digital KDS vs comandas en papel).
 */
final class BusinessController
{
    private const FIELDS = 'id, name, slug, phone, address, google_maps_url, description,
                            logo_url, theme, accepts_online_orders, use_digital_kds, transfer_alias, card_surcharge_pct,
                            pay_methods_pickup, pay_methods_delivery, receipt_config, pos_config';

    private const THEME_COLORS   = ['bg', 'accent', 'link', 'text'];
    private const THEME_PATTERNS = ['mosaico', 'liso', 'rayas', 'lunares'];
    private const PAY_METHODS    = ['cash', 'card', 'transfer', 'mp'];
    private const POS_CHANNELS   = ['salon', 'takeaway', 'delivery'];
    private const POS_DEFAULT_MODES = ['salon', 'takeaway', 'delivery', 'remember_last', 'ask_first'];
    private const POS_PAY_FLOWS  = ['pay_now', 'defer_to_account'];
    private const POS_HOME_ROUTES = ['/', '/venta', '/salon', '/cocina'];

    private static bool $ensured = false;
    private BusinessRepository $repo;

    public function __construct()
    {
        self::ensureSchema();
        $this->repo = new BusinessRepository();
    }

    public static function ensureSchema(): void
    {
        if (self::$ensured) {
            return;
        }
        try {
            $pdo = Database::pdo();
            $col = $pdo->query("SHOW COLUMNS FROM businesses LIKE 'use_digital_kds'")->fetch();
            if (!$col) {
                $pdo->exec("ALTER TABLE businesses ADD COLUMN use_digital_kds TINYINT(1) NOT NULL DEFAULT 1 AFTER accepts_online_orders");
            }
            $colReceipt = $pdo->query("SHOW COLUMNS FROM businesses LIKE 'receipt_config'")->fetch();
            if (!$colReceipt) {
                $pdo->exec("ALTER TABLE businesses ADD COLUMN receipt_config TEXT NULL AFTER pay_methods_delivery");
            }
            $colPos = $pdo->query("SHOW COLUMNS FROM businesses LIKE 'pos_config'")->fetch();
            if (!$colPos) {
                $pdo->exec("ALTER TABLE businesses ADD COLUMN pos_config TEXT NULL AFTER receipt_config");
            }
            self::$ensured = true;
        } catch (\Throwable) {
            // Ignorar si no tiene permisos DDL
        }
    }

    /** GET /business — el perfil del negocio del usuario. */
    public function show(Request $req): void
    {
        $bid  = (int) $req->auth['business_id'];
        $stmt = Database::pdo()->prepare(
            'SELECT ' . self::FIELDS . ' FROM businesses WHERE id = ? LIMIT 1'
        );
        $stmt->execute([$bid]);
        $b = $stmt->fetch();

        if (!$b) {
            Response::error('Negocio no encontrado', 404);
        }

        Response::ok(['business' => $this->cast($b)]);
    }

    /** PUT /business — actualizar el perfil (solo admin). */
    public function update(Request $req): void
    {
        $bid = (int) $req->auth['business_id'];

        $name = trim((string) $req->input('name', ''));
        if ($name === '') {
            Response::error('El nombre es obligatorio', 422);
        }

        $slug = strtolower(trim((string) $req->input('slug', '')));
        if (!preg_match('/^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])?$/', $slug)) {
            Response::error(
                'La dirección debe tener entre 2 y 50 caracteres: minúsculas, números y guiones (sin empezar ni terminar con guion)',
                422
            );
        }
        $dup = Database::pdo()->prepare('SELECT id FROM businesses WHERE slug = ? AND id != ? LIMIT 1');
        $dup->execute([$slug, $bid]);
        if ($dup->fetch()) {
            Response::error('Esa dirección ya está en uso por otro local', 422);
        }

        $curStmt = Database::pdo()->prepare('SELECT ' . self::FIELDS . ' FROM businesses WHERE id = ? LIMIT 1');
        $curStmt->execute([$bid]);
        $current = $curStmt->fetch();
        if (!$current) {
            Response::error('Negocio no encontrado', 404);
        }

        $has = static fn(string $k): bool => array_key_exists($k, $req->body);

        $maps = $current['google_maps_url'];
        if ($has('google_maps_url')) {
            $mapsRaw = trim((string) ($req->input('google_maps_url', '') ?? ''));
            if ($mapsRaw !== '') {
                if (!filter_var($mapsRaw, FILTER_VALIDATE_URL) || !preg_match('#^https?://#i', $mapsRaw)) {
                    Response::error('El link de Google Maps no parece una URL válida', 422);
                }
                if (mb_strlen($mapsRaw) > 255) {
                    Response::error('El link de Google Maps es demasiado largo', 422);
                }
                $maps = $mapsRaw;
            } else {
                $maps = null;
            }
        }

        $theme = $current['theme'];
        if ($has('theme')) {
            $theme    = null;
            $rawTheme = $req->input('theme');
            if (is_array($rawTheme) && $rawTheme !== []) {
                $clean = [];
                foreach (self::THEME_COLORS as $k) {
                    if (isset($rawTheme[$k]) && $rawTheme[$k] !== '') {
                        $c = strtolower(trim((string) $rawTheme[$k]));
                        if (!preg_match('/^#[0-9a-f]{6}$/', $c)) {
                            Response::error('Color inválido en el tema (usá formato #rrggbb)', 422);
                        }
                        $clean[$k] = $c;
                    }
                }
                if (isset($rawTheme['pattern']) && $rawTheme['pattern'] !== '') {
                    $pat = (string) $rawTheme['pattern'];
                    if (!in_array($pat, self::THEME_PATTERNS, true)) {
                        Response::error('Patrón de fondo inválido', 422);
                    }
                    $clean['pattern'] = $pat;
                }
                if ($clean !== []) {
                    $theme = json_encode($clean, JSON_UNESCAPED_UNICODE);
                }
            }
        }

        $transferAlias = $current['transfer_alias'];
        if ($has('transfer_alias')) {
            $ta = trim((string) ($req->input('transfer_alias', '') ?? ''));
            if (mb_strlen($ta) > 255) {
                Response::error('El texto de transferencia es demasiado largo (máx. 255)', 422);
            }
            $transferAlias = $ta !== '' ? $ta : null;
        }

        $surcharge = (float) ($current['card_surcharge_pct'] ?? 0.0);
        if ($has('card_surcharge_pct')) {
            $s = $req->input('card_surcharge_pct');
            $surcharge = ($s === null || $s === '') ? 0.0 : (float) $s;
            if ($surcharge < 0 || $surcharge > 100) {
                Response::error('El recargo por tarjeta debe estar entre 0 y 100', 422);
            }
        }

        $pickupEncoded = $current['pay_methods_pickup'];
        if ($has('pay_methods_pickup')) {
            $pickup = $this->cleanMethods($req->input('pay_methods_pickup'));
            if ($pickup === []) {
                Response::error('Elegí al menos una forma de pago para retiro en local', 422);
            }
            $pickupEncoded = $this->encodeMethods($pickup);
        }

        $deliveryEncoded = $current['pay_methods_delivery'];
        if ($has('pay_methods_delivery')) {
            $delivery = $this->cleanMethods($req->input('pay_methods_delivery'));
            if ($delivery === []) {
                Response::error('Elegí al menos una forma de pago para envío a domicilio', 422);
            }
            $deliveryEncoded = $this->encodeMethods($delivery);
        }

        $opt = static function (string $k) use ($req, $has, $current): ?string {
            if (!$has($k)) {
                return $current[$k] !== null ? (string) $current[$k] : null;
            }
            $v = trim((string) ($req->input($k, '') ?? ''));
            return $v === '' ? null : $v;
        };

        $acceptsOnlineBit = $has('accepts_online_orders')
            ? (int) (bool) $req->input('accepts_online_orders')
            : (int) ($current['accepts_online_orders'] ?? 1);

        $useDigitalKdsBit = $has('use_digital_kds')
            ? (int) (bool) $req->input('use_digital_kds')
            : (int) ($current['use_digital_kds'] ?? 1);

        $receiptConfig = $current['receipt_config'];
        if ($has('receipt_config')) {
            $receiptConfig = null;
            $rawRc = $req->input('receipt_config');
            if (is_array($rawRc) && $rawRc !== []) {
                $cleanRc = [
                    'show_logo'          => (bool) ($rawRc['show_logo'] ?? true),
                    'header_text'        => isset($rawRc['header_text']) ? mb_substr(trim((string) $rawRc['header_text']), 0, 500) : null,
                    'footer_text'        => isset($rawRc['footer_text']) ? mb_substr(trim((string) $rawRc['footer_text']), 0, 500) : null,
                    'show_customer_info' => (bool) ($rawRc['show_customer_info'] ?? false),
                    'show_comments'      => (bool) ($rawRc['show_comments'] ?? false),
                    'language'           => isset($rawRc['language']) ? trim((string) $rawRc['language']) : 'es',
                ];
                $receiptConfig = json_encode($cleanRc, JSON_UNESCAPED_UNICODE);
            }
        }

        $posConfig = $current['pos_config'] ?? null;
        if ($has('pos_config')) {
            $posConfig = null;
            $rawPc = $req->input('pos_config');
            if (is_array($rawPc) && $rawPc !== []) {
                $defCh = (string) ($rawPc['default_channel'] ?? 'takeaway');
                if (!in_array($defCh, self::POS_DEFAULT_MODES, true)) {
                    $defCh = 'takeaway';
                }
                $enabledRaw = is_array($rawPc['enabled_channels'] ?? null) ? $rawPc['enabled_channels'] : self::POS_CHANNELS;
                $enabled = array_values(array_intersect(self::POS_CHANNELS, array_map('strval', $enabledRaw)));
                if ($enabled === []) {
                    $enabled = self::POS_CHANNELS;
                }
                $payFlow = (string) ($rawPc['default_payment_flow'] ?? 'pay_now');
                if (!in_array($payFlow, self::POS_PAY_FLOWS, true)) {
                    $payFlow = 'pay_now';
                }
                $homeRoute = (string) ($rawPc['default_home_route'] ?? '/');
                if (!in_array($homeRoute, self::POS_HOME_ROUTES, true)) {
                    $homeRoute = '/';
                }
                $quickNotes = [];
                if (is_array($rawPc['quick_notes'] ?? null)) {
                    foreach ($rawPc['quick_notes'] as $qn) {
                        $t = mb_substr(trim((string) $qn), 0, 40);
                        if ($t !== '' && !in_array($t, $quickNotes, true)) {
                            $quickNotes[] = $t;
                        }
                        if (count($quickNotes) >= 20) break;
                    }
                }
                $cleanPc = [
                    'default_channel'      => $defCh,
                    'enabled_channels'     => $enabled,
                    'default_payment_flow' => $payFlow,
                    'default_home_route'   => $homeRoute,
                    'waiter_can_checkout'  => (bool) ($rawPc['waiter_can_checkout'] ?? false),
                    'apply_card_surcharge' => (bool) ($rawPc['apply_card_surcharge'] ?? false),
                    'quick_notes'          => $quickNotes,
                ];
                $posConfig = json_encode($cleanPc, JSON_UNESCAPED_UNICODE);
            }
        }

        Database::pdo()->prepare(
            'UPDATE businesses
                SET name = ?, slug = ?, phone = ?, address = ?, google_maps_url = ?,
                    description = ?, logo_url = ?, theme = ?, accepts_online_orders = ?, use_digital_kds = ?,
                    transfer_alias = ?, card_surcharge_pct = ?,
                    pay_methods_pickup = ?, pay_methods_delivery = ?, receipt_config = ?, pos_config = ?
              WHERE id = ?'
        )->execute([
            $name, $slug, $opt('phone'), $opt('address'), $maps,
            $opt('description'), $opt('logo_url'), $theme,
            $acceptsOnlineBit,
            $useDigitalKdsBit,
            $transferAlias, $surcharge,
            $pickupEncoded, $deliveryEncoded,
            $receiptConfig, $posConfig,
            $bid,
        ]);

        $this->show($req);
    }

    /** GET /business/hours */
    public function hours(Request $req): void
    {
        $bid = (int) $req->auth['business_id'];
        Response::ok([
            'hours'                 => $this->repo->hours($bid),
            'accepts_online_orders' => $this->acceptsOnlineOrders($bid),
            'is_open_for_orders'    => $this->repo->isOpenForOrders(
                ['id' => $bid, 'accepts_online_orders' => $this->acceptsOnlineOrders($bid)]
            ),
        ]);
    }

    /** PUT /business/hours */
    public function updateHours(Request $req): void
    {
        $bid = (int) $req->auth['business_id'];

        $raw = $req->input('hours');
        if (!is_array($raw)) {
            Response::error('Mandá el listado completo de franjas horarias', 422);
        }

        $slots = [];
        foreach ($raw as $h) {
            $dow    = (int) ($h['day_of_week'] ?? -1);
            $opens  = $this->time($h['opens_at']  ?? null);
            $closes = $this->time($h['closes_at'] ?? null);

            if ($dow < 0 || $dow > 6) {
                Response::error('Día inválido en los horarios (0 = domingo, 6 = sábado)', 422);
            }
            if ($opens === null || $closes === null) {
                Response::error('Cada franja necesita hora de apertura y de cierre (HH:MM)', 422);
            }
            if ($opens === $closes) {
                Response::error('Una franja no puede abrir y cerrar a la misma hora', 422);
            }
            $slots[] = ['day_of_week' => $dow, 'opens_at' => $opens, 'closes_at' => $closes];
        }

        $this->repo->syncHours($bid, $slots);
        $this->hours($req);
    }

    /** GET /business/social-links */
    public function socialLinks(Request $req): void
    {
        Response::ok(['social_links' => $this->repo->socialLinks((int) $req->auth['business_id'])]);
    }

    /** PUT /business/social-links */
    public function updateSocialLinks(Request $req): void
    {
        $bid = (int) $req->auth['business_id'];

        $raw = $req->input('social_links');
        if (!is_array($raw)) {
            Response::error('Mandá el listado completo de redes', 422);
        }

        $links = [];
        foreach ($raw as $l) {
            $platform = strtolower(trim((string) ($l['platform'] ?? '')));
            $url      = trim((string) ($l['url'] ?? ''));

            if ($platform === '' || $url === '') {
                Response::error('Cada red necesita plataforma y link', 422);
            }
            if (!preg_match('/^[a-z0-9._-]{2,30}$/', $platform)) {
                Response::error('Nombre de red inválido (solo letras, números, punto y guion)', 422);
            }
            if (!preg_match('#^(https?://|mailto:|tel:)#i', $url)) {
                Response::error(
                    sprintf('El link de "%s" tiene que empezar con https://, mailto: o tel:', $platform),
                    422
                );
            }
            if (mb_strlen($url) > 255) {
                Response::error(sprintf('El link de "%s" es demasiado largo', $platform), 422);
            }
            $links[] = ['platform' => $platform, 'url' => $url];
        }

        $this->repo->syncSocialLinks($bid, $links);
        $this->socialLinks($req);
    }

    private function acceptsOnlineOrders(int $bid): int
    {
        $stmt = Database::pdo()->prepare('SELECT accepts_online_orders FROM businesses WHERE id = ?');
        $stmt->execute([$bid]);
        return (int) $stmt->fetchColumn();
    }

    private function time(mixed $v): ?string
    {
        $v = trim((string) ($v ?? ''));
        if (!preg_match('/^([01]\d|2[0-3]):([0-5]\d)(:[0-5]\d)?$/', $v)) {
            return null;
        }
        return substr($v, 0, 5);
    }

    private function cleanMethods(mixed $raw): array
    {
        if (!is_array($raw)) {
            return self::PAY_METHODS;
        }
        return array_values(array_intersect(self::PAY_METHODS, array_map('strval', $raw)));
    }

    private function encodeMethods(array $methods): ?string
    {
        sort($methods);
        $all = self::PAY_METHODS;
        sort($all);
        if ($methods === $all) {
            return null;
        }
        return json_encode(array_values(array_intersect(self::PAY_METHODS, $methods)));
    }

    private function decodeMethods(mixed $raw): array
    {
        if ($raw === null || $raw === '') {
            return self::PAY_METHODS;
        }
        $arr = is_array($raw) ? $raw : json_decode((string) $raw, true);
        if (!is_array($arr) || $arr === []) {
            return self::PAY_METHODS;
        }
        return array_values(array_intersect(self::PAY_METHODS, array_map('strval', $arr)));
    }

    private function cast(array $b): array
    {
        return [
            'id'                    => (int) $b['id'],
            'name'                  => $b['name'],
            'slug'                  => $b['slug'],
            'phone'                 => $b['phone'],
            'address'               => $b['address'],
            'google_maps_url'       => $b['google_maps_url'],
            'description'           => $b['description'],
            'logo_url'              => $b['logo_url'],
            'accepts_online_orders' => (int) $b['accepts_online_orders'],
            'use_digital_kds'       => isset($b['use_digital_kds']) ? (int) $b['use_digital_kds'] : 1,
            'transfer_alias'        => $b['transfer_alias'],
            'card_surcharge_pct'    => (float) $b['card_surcharge_pct'],
            'pay_methods_pickup'    => $this->decodeMethods($b['pay_methods_pickup']),
            'pay_methods_delivery'  => $this->decodeMethods($b['pay_methods_delivery']),
            'theme'                 => $b['theme'] !== null ? json_decode((string) $b['theme'], true) : null,
            'receipt_config'        => !empty($b['receipt_config']) ? json_decode((string) $b['receipt_config'], true) : null,
            'pos_config'            => !empty($b['pos_config']) ? json_decode((string) $b['pos_config'], true) : null,
        ];
    }
}
