<?php
namespace Pizzalog\Controllers;

use Pizzalog\Core\Config;
use Pizzalog\Core\Database;
use Pizzalog\Core\Request;
use Pizzalog\Core\Response;
use Pizzalog\Services\Mailer;

class BillingWebhookController
{
    private static bool $tablesReady = false;

    public function __construct()
    {
        self::ensureTables();
    }

    public static function ensureTables(?\PDO $pdo = null): void
    {
        $isDefaultPdo = ($pdo === null);
        if ($isDefaultPdo && self::$tablesReady) {
            return;
        }
        $pdo = $pdo ?? Database::pdo();
        $driver = (string) $pdo->getAttribute(\PDO::ATTR_DRIVER_NAME);

        if ($driver === 'sqlite') {
            $pdo->exec("CREATE TABLE IF NOT EXISTS tools_subscriptions (
                id                       INTEGER PRIMARY KEY AUTOINCREMENT,
                tools_account_id         INTEGER NOT NULL,
                provider                  TEXT NOT NULL,
                provider_customer_id     TEXT NULL,
                provider_subscription_id TEXT NULL,
                plan                     TEXT NOT NULL,
                status                   TEXT NOT NULL DEFAULT 'active',
                current_period_end       TEXT NULL,
                raw_last_event           TEXT NULL,
                created_at               TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at               TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE (provider, provider_subscription_id)
            )");

            $pdo->exec("CREATE TABLE IF NOT EXISTS billing_webhook_events (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                provider     TEXT NOT NULL,
                event_id     TEXT NOT NULL,
                event_type   TEXT NOT NULL,
                payload      TEXT NULL,
                processed_at TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE (provider, event_id)
            )");

            $pdo->exec("CREATE TABLE IF NOT EXISTS tools_billing_settings (
                setting_key   TEXT PRIMARY KEY,
                setting_value TEXT NULL,
                updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
            )");
        } else {
            $pdo->exec("CREATE TABLE IF NOT EXISTS tools_subscriptions (
                id                       BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
                tools_account_id         BIGINT UNSIGNED NOT NULL,
                provider                 VARCHAR(32) NOT NULL,
                provider_customer_id     VARCHAR(128) NULL,
                provider_subscription_id VARCHAR(128) NULL,
                plan                     VARCHAR(32) NOT NULL,
                status                   VARCHAR(32) NOT NULL DEFAULT 'active',
                current_period_end       DATETIME NULL,
                raw_last_event           MEDIUMTEXT NULL,
                created_at               TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at               TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                UNIQUE KEY uq_provider_sub (provider, provider_subscription_id),
                KEY idx_ts_account (tools_account_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

            $pdo->exec("CREATE TABLE IF NOT EXISTS billing_webhook_events (
                id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
                provider     VARCHAR(32) NOT NULL,
                event_id     VARCHAR(128) NOT NULL,
                event_type   VARCHAR(64) NOT NULL,
                payload      MEDIUMTEXT NULL,
                processed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY uq_provider_event (provider, event_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

            $pdo->exec("CREATE TABLE IF NOT EXISTS tools_billing_settings (
                setting_key   VARCHAR(96) PRIMARY KEY,
                setting_value TEXT NULL,
                updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

            try {
                $cols = $pdo->query("SHOW COLUMNS FROM tools_accounts LIKE 'activation_token'")->fetchAll();
                if (empty($cols)) {
                    $pdo->exec("ALTER TABLE tools_accounts
                        ADD COLUMN activation_token VARCHAR(96) NULL AFTER password_hash,
                        ADD COLUMN activation_token_expires_at DATETIME NULL AFTER activation_token,
                        ADD KEY idx_ta_activation (activation_token)");
                }
            } catch (\Throwable $e) {
                // Ignorar si ya existe
            }
        }

        if ($isDefaultPdo) {
            self::$tablesReady = true;
        }
    }

    public static function extractMercadoPagoPlanId(string $urlOrId): string
    {
        $trimmed = trim($urlOrId);
        if ($trimmed === '') {
            return '';
        }
        if (preg_match('/[?&]preapproval_plan_id=([a-zA-Z0-9_-]+)/', $trimmed, $m)) {
            return $m[1];
        }
        if (!str_contains($trimmed, '://') && preg_match('/^[a-zA-Z0-9_-]{8,64}$/', $trimmed)) {
            return $trimmed;
        }
        return '';
    }

    public static function getBillingSettings(?\PDO $pdo = null): array
    {
        $pdo = $pdo ?? Database::pdo();
        self::ensureTables($pdo);

        $paddleCfg = (array) Config::get('paddle', []);
        $mpCfg = (array) Config::get('mercadopago', []);
        $lsCfg = (array) Config::get('lemonsqueezy', []);
        $toolsCfg = (array) Config::get('tools', []);

        $defaults = [
            'paddle_enabled' => '1',
            'paddle_environment' => (string) ($paddleCfg['environment'] ?? 'production'),
            'paddle_client_token' => (string) ($paddleCfg['client_token'] ?? ''),
            'paddle_monthly_price_id' => (string) ($paddleCfg['monthly_price_id'] ?? ''),
            'paddle_yearly_price_id' => (string) ($paddleCfg['yearly_price_id'] ?? ''),
            'paddle_monthly_checkout_url' => (string) ($paddleCfg['monthly_checkout_url'] ?? ''),
            'paddle_yearly_checkout_url' => (string) ($paddleCfg['yearly_checkout_url'] ?? ''),
            'paddle_webhook_secret' => (string) ($paddleCfg['webhook_secret'] ?? ''),
            'paddle_api_key' => (string) ($paddleCfg['api_key'] ?? ''),

            'mercadopago_enabled' => '1',
            'mercadopago_monthly_url' => (string) ($mpCfg['monthly_url'] ?? ''),
            'mercadopago_yearly_url' => (string) ($mpCfg['yearly_url'] ?? ''),
            'mercadopago_monthly_plan_id' => (string) ($mpCfg['monthly_plan_id'] ?? ''),
            'mercadopago_yearly_plan_id' => (string) ($mpCfg['yearly_plan_id'] ?? ''),
            'mercadopago_access_token' => (string) ($mpCfg['access_token'] ?? ''),
            'mercadopago_webhook_secret' => (string) ($mpCfg['webhook_secret'] ?? ''),

            'lemonsqueezy_webhook_secret' => (string) ($lsCfg['webhook_secret'] ?? ''),
            'tools_public_url' => trim((string) ($toolsCfg['url'] ?? 'https://tools.pizzalog.net'), '/'),
            'whatsapp_phone' => (string) ($toolsCfg['whatsapp_phone'] ?? '5491100000000'),
            'support_email' => (string) ($toolsCfg['support_email'] ?? 'soporte@pizzalog.net'),
        ];

        try {
            $rows = $pdo->query('SELECT setting_key, setting_value FROM tools_billing_settings')->fetchAll(\PDO::FETCH_ASSOC);
            foreach ($rows as $row) {
                $k = (string) ($row['setting_key'] ?? '');
                if ($k !== '' && array_key_exists($k, $defaults) && $row['setting_value'] !== null && $row['setting_value'] !== '') {
                    $defaults[$k] = (string) $row['setting_value'];
                } elseif ($k !== '' && in_array($k, ['paddle_enabled', 'mercadopago_enabled'], true) && $row['setting_value'] !== null) {
                    $defaults[$k] = (string) $row['setting_value'];
                }
            }
        } catch (\Throwable $e) {
            // Fallback seguro a valores de configuración estática
        }

        if ($defaults['mercadopago_monthly_plan_id'] === '' && $defaults['mercadopago_monthly_url'] !== '') {
            $defaults['mercadopago_monthly_plan_id'] = self::extractMercadoPagoPlanId($defaults['mercadopago_monthly_url']);
        }
        if ($defaults['mercadopago_yearly_plan_id'] === '' && $defaults['mercadopago_yearly_url'] !== '') {
            $defaults['mercadopago_yearly_plan_id'] = self::extractMercadoPagoPlanId($defaults['mercadopago_yearly_url']);
        }
        if ($defaults['mercadopago_monthly_url'] === '' && $defaults['mercadopago_monthly_plan_id'] !== '') {
            $defaults['mercadopago_monthly_url'] = 'https://www.mercadopago.com.ar/subscriptions/checkout?preapproval_plan_id=' . rawurlencode($defaults['mercadopago_monthly_plan_id']);
        }
        if ($defaults['mercadopago_yearly_url'] === '' && $defaults['mercadopago_yearly_plan_id'] !== '') {
            $defaults['mercadopago_yearly_url'] = 'https://www.mercadopago.com.ar/subscriptions/checkout?preapproval_plan_id=' . rawurlencode($defaults['mercadopago_yearly_plan_id']);
        }

        return $defaults;
    }

    /**
     * GET /billing/checkout-config
     * Expone únicamente la configuración pública de pasarelas para CommercialPlansModal (jamás secretos).
     */
    public function checkoutConfig(Request $req): void
    {
        $s = self::getBillingSettings();
        Response::ok([
            'paddle' => [
                'enabled' => $s['paddle_enabled'] !== '0',
                'environment' => $s['paddle_environment'] === 'sandbox' ? 'sandbox' : 'production',
                'client_token' => $s['paddle_client_token'],
                'monthly_price_id' => $s['paddle_monthly_price_id'],
                'yearly_price_id' => $s['paddle_yearly_price_id'],
                'monthly_checkout_url' => $s['paddle_monthly_checkout_url'],
                'yearly_checkout_url' => $s['paddle_yearly_checkout_url'],
            ],
            'mercadopago' => [
                'enabled' => $s['mercadopago_enabled'] !== '0',
                'monthly_url' => $s['mercadopago_monthly_url'],
                'yearly_url' => $s['mercadopago_yearly_url'],
                'monthly_plan_id' => $s['mercadopago_monthly_plan_id'],
                'yearly_plan_id' => $s['mercadopago_yearly_plan_id'],
            ],
            'support' => [
                'whatsapp_phone' => $s['whatsapp_phone'],
                'support_email' => $s['support_email'],
            ],
        ]);
    }

    /**
     * Valida la firma oficial de Paddle Billing v2: `Paddle-Signature: ts=1671552777;h1=eb4d0dc...`
     */
    public static function verifyPaddleSignature(
        string $rawBody,
        string $signatureHeader,
        string $secret,
        int $toleranceSec = 300
    ): bool {
        $secret = trim($secret);
        $signatureHeader = trim($signatureHeader);
        if ($secret === '' || $signatureHeader === '') {
            return false;
        }

        $ts = null;
        $hashes = [];
        foreach (explode(';', $signatureHeader) as $part) {
            $kv = explode('=', trim($part), 2);
            if (count($kv) !== 2) {
                continue;
            }
            if ($kv[0] === 'ts') {
                $ts = $kv[1];
            } elseif ($kv[0] === 'h1' && $kv[1] !== '') {
                $hashes[] = $kv[1];
            }
        }

        if ($ts === null || !ctype_digit($ts) || empty($hashes)) {
            return false;
        }

        if ($toleranceSec > 0 && abs(time() - (int) $ts) > $toleranceSec) {
            return false;
        }

        $computed = hash_hmac('sha256', "{$ts}:{$rawBody}", $secret);
        foreach ($hashes as $candidate) {
            if (hash_equals($computed, $candidate)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Valida la firma x-signature de Mercado Pago: `ts=...,v1=...` sobre `id:{dataId};request-id:{reqId};ts:{ts};`
     */
    public static function verifyMercadoPagoSignature(
        string $dataId,
        string $requestId,
        string $signatureHeader,
        string $secret
    ): bool {
        $secret = trim($secret);
        $signatureHeader = trim($signatureHeader);
        if ($secret === '' || $signatureHeader === '') {
            return false;
        }

        $ts = null;
        $v1 = null;
        foreach (explode(',', $signatureHeader) as $part) {
            $kv = explode('=', trim($part), 2);
            if (count($kv) !== 2) {
                continue;
            }
            if ($kv[0] === 'ts') {
                $ts = $kv[1];
            } elseif ($kv[0] === 'v1') {
                $v1 = $kv[1];
            }
        }

        if ($ts === null || $v1 === null || $v1 === '') {
            return false;
        }

        $manifest = '';
        if ($dataId !== '') {
            $manifest .= 'id:' . strtolower($dataId) . ';';
        }
        if ($requestId !== '') {
            $manifest .= 'request-id:' . $requestId . ';';
        }
        $manifest .= 'ts:' . $ts . ';';

        $computed = hash_hmac('sha256', $manifest, $secret);
        return hash_equals($computed, $v1);
    }

    /**
     * Interpreta un payload de Paddle Billing v2 vinculando price_id / custom_data con plan y comprador.
     *
     * @return array{
     *   event_id: string,
     *   event_type: string,
     *   email: string,
     *   name: string,
     *   sub_id: string,
     *   customer_id: string,
     *   plan: string,
     *   matched_by: string,
     *   status: string,
     *   period_end: string,
     *   action: string
     * }
     */
    public static function resolvePaddleEvent(array $payload, array $settings): array
    {
        $eventType = trim((string) ($payload['event_type'] ?? ''));
        $data = is_array($payload['data'] ?? null) ? $payload['data'] : [];
        $eventId = trim((string) ($payload['event_id'] ?? ($data['id'] ?? '')));

        $customData = is_array($data['custom_data'] ?? null) ? $data['custom_data'] : [];
        $email = strtolower(trim((string) (
            $customData['tools_email']
            ?? $customData['email']
            ?? $data['customer']['email']
            ?? $data['billing_details']['email']
            ?? $data['checkout']['customer_email']
            ?? ''
        )));
        $name = trim((string) (
            $customData['tools_name']
            ?? $data['customer']['name']
            ?? $data['billing_details']['name']
            ?? 'Cliente Pizzalog'
        ));

        $customerId = trim((string) ($data['customer_id'] ?? ($data['customer']['id'] ?? '')));
        $subId = trim((string) ($data['subscription_id'] ?? ''));
        if ($subId === '' && str_starts_with($eventType, 'subscription.')) {
            $subId = trim((string) ($data['id'] ?? ''));
        }
        if ($subId === '') {
            $subId = trim((string) ($data['id'] ?? ''));
        }

        $plan = 'monthly';
        $matchedBy = 'default_monthly';

        $customPlan = strtolower(trim((string) ($customData['plan'] ?? '')));
        if (in_array($customPlan, ['yearly', 'annual', 'anual'], true)) {
            $plan = 'yearly';
            $matchedBy = 'custom_data.plan';
        } elseif (in_array($customPlan, ['monthly', 'mensual'], true)) {
            $plan = 'monthly';
            $matchedBy = 'custom_data.plan';
        } else {
            $items = is_array($data['items'] ?? null) ? $data['items'] : [];
            $yearlyPriceId = trim((string) ($settings['paddle_yearly_price_id'] ?? ''));
            $monthlyPriceId = trim((string) ($settings['paddle_monthly_price_id'] ?? ''));

            foreach ($items as $item) {
                if (!is_array($item)) {
                    continue;
                }
                $priceObj = is_array($item['price'] ?? null) ? $item['price'] : [];
                $priceId = trim((string) ($priceObj['id'] ?? ($item['price_id'] ?? '')));
                if ($yearlyPriceId !== '' && $priceId === $yearlyPriceId) {
                    $plan = 'yearly';
                    $matchedBy = 'paddle_yearly_price_id';
                    break;
                }
                if ($monthlyPriceId !== '' && $priceId === $monthlyPriceId) {
                    $plan = 'monthly';
                    $matchedBy = 'paddle_monthly_price_id';
                    break;
                }
                $interval = strtolower((string) ($priceObj['billing_cycle']['interval'] ?? ''));
                if ($interval === 'year') {
                    $plan = 'yearly';
                    $matchedBy = 'billing_cycle.interval';
                    break;
                }
                if ($interval === 'month') {
                    $plan = 'monthly';
                    $matchedBy = 'billing_cycle.interval';
                    break;
                }
                $desc = strtolower((string) ($priceObj['name'] ?? ($priceObj['description'] ?? ($item['product']['name'] ?? ''))));
                if (str_contains($desc, 'anual') || str_contains($desc, 'annual') || str_contains($desc, 'year')) {
                    $plan = 'yearly';
                    $matchedBy = 'item_name';
                    break;
                }
            }
        }

        $statusRaw = strtolower((string) ($data['status'] ?? 'active'));
        $status = match ($statusRaw) {
            'active', 'trialing', 'completed', 'paid', 'billed' => 'active',
            'past_due' => 'past_due',
            'canceled', 'cancelled', 'paused' => 'cancelled',
            default => 'active',
        };

        $periodEndRaw = $data['current_billing_period']['ends_at']
            ?? $data['next_billed_at']
            ?? $data['billing_period']['ends_at']
            ?? null;
        $periodEnd = $periodEndRaw ? date('Y-m-d H:i:s', strtotime((string) $periodEndRaw)) : '';
        if ($periodEnd === '') {
            $periodEnd = $plan === 'yearly'
                ? date('Y-m-d H:i:s', strtotime('+1 year +3 days'))
                : date('Y-m-d H:i:s', strtotime('+1 month +3 days'));
        }

        $activateEvents = [
            'transaction.completed',
            'transaction.paid',
            'subscription.created',
            'subscription.activated',
            'subscription.resumed',
            'subscription.updated',
        ];
        $cancelEvents = ['subscription.canceled', 'subscription.paused'];

        $action = 'ignore';
        if (in_array($eventType, $cancelEvents, true) || $status === 'cancelled') {
            $action = 'cancel';
        } elseif ($eventType === 'subscription.past_due' || $status === 'past_due') {
            $action = 'past_due';
        } elseif (in_array($eventType, $activateEvents, true)) {
            $action = 'provision_or_renew';
        }

        return [
            'event_id' => $eventId,
            'event_type' => $eventType,
            'email' => $email,
            'name' => $name ?: 'Cliente Pizzalog',
            'sub_id' => $subId,
            'customer_id' => $customerId,
            'plan' => $plan,
            'matched_by' => $matchedBy,
            'status' => $status,
            'period_end' => $periodEnd,
            'action' => $action,
        ];
    }

    private function fetchPaddleCustomerEmail(string $customerId, array $settings): array
    {
        $apiKey = trim((string) ($settings['paddle_api_key'] ?? ''));
        if ($customerId === '' || $apiKey === '' || !function_exists('curl_init')) {
            return ['email' => '', 'name' => ''];
        }
        $base = ($settings['paddle_environment'] ?? 'production') === 'sandbox'
            ? 'https://sandbox-api.paddle.com'
            : 'https://api.paddle.com';
        $ch = curl_init("{$base}/customers/" . rawurlencode($customerId));
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER => [
                "Authorization: Bearer {$apiKey}",
                'Accept: application/json',
            ],
            CURLOPT_TIMEOUT => 12,
        ]);
        $raw = curl_exec($ch);
        $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if (!$raw || $code < 200 || $code >= 300) {
            return ['email' => '', 'name' => ''];
        }
        $decoded = json_decode((string) $raw, true);
        $cust = is_array($decoded['data'] ?? null) ? $decoded['data'] : [];
        return [
            'email' => strtolower(trim((string) ($cust['email'] ?? ''))),
            'name' => trim((string) ($cust['name'] ?? '')),
        ];
    }

    private function findEmailByProviderSubscription(\PDO $pdo, string $provider, string $subId, string $customerId): string
    {
        if ($subId !== '') {
            $stmt = $pdo->prepare(
                'SELECT a.email
                   FROM tools_subscriptions s
                   JOIN tools_accounts a ON a.id = s.tools_account_id
                  WHERE s.provider = ? AND s.provider_subscription_id = ?
                  LIMIT 1'
            );
            $stmt->execute([$provider, $subId]);
            $found = $stmt->fetchColumn();
            if (is_string($found) && $found !== '') {
                return strtolower(trim($found));
            }
        }
        if ($customerId !== '') {
            $stmt = $pdo->prepare(
                'SELECT a.email
                   FROM tools_subscriptions s
                   JOIN tools_accounts a ON a.id = s.tools_account_id
                  WHERE s.provider = ? AND s.provider_customer_id = ?
                  ORDER BY s.id DESC
                  LIMIT 1'
            );
            $stmt->execute([$provider, $customerId]);
            $found = $stmt->fetchColumn();
            if (is_string($found) && $found !== '') {
                return strtolower(trim($found));
            }
        }
        return '';
    }

    /**
     * POST /billing/webhook/paddle
     * Procesa altas, renovaciones y cancelaciones internacionales vía Paddle Billing v2.
     */
    public function paddle(Request $req): void
    {
        $rawBody = (string) file_get_contents('php://input');
        $settings = self::getBillingSettings();
        $secret = trim((string) ($settings['paddle_webhook_secret'] ?? ''));

        $signature = (string) ($_SERVER['HTTP_PADDLE_SIGNATURE'] ?? '');
        if ($secret !== '') {
            if (!self::verifyPaddleSignature($rawBody, $signature, $secret)) {
                error_log('[pizzalog-billing] Invalid Paddle-Signature rejected (401)');
                Response::error('Firma Paddle-Signature inválida', 401);
            }
        }

        $payload = json_decode($rawBody, true);
        if (!is_array($payload)) {
            Response::error('Cuerpo de webhook Paddle inválido', 400);
        }

        $resolved = self::resolvePaddleEvent($payload, $settings);
        $eventId = $resolved['event_id'] !== '' ? $resolved['event_id'] : ('pdl_' . md5($rawBody));

        if ($this->isEventAlreadyProcessed('paddle', $eventId)) {
            Response::ok(['status' => 'already_processed']);
        }

        $pdo = Database::pdo();
        $email = $resolved['email'];
        $name = $resolved['name'];

        if ($email === '' && $resolved['customer_id'] !== '') {
            $fetched = $this->fetchPaddleCustomerEmail($resolved['customer_id'], $settings);
            if ($fetched['email'] !== '') {
                $email = $fetched['email'];
            }
            if ($fetched['name'] !== '' && $name === 'Cliente Pizzalog') {
                $name = $fetched['name'];
            }
        }
        if ($email === '') {
            $email = $this->findEmailByProviderSubscription($pdo, 'paddle', $resolved['sub_id'], $resolved['customer_id']);
        }

        if ($resolved['action'] === 'provision_or_renew' && $email !== '') {
            self::provisionOrRenewToolsAccount([
                'provider' => 'paddle',
                'provider_subscription_id' => $resolved['sub_id'] ?: ('pdl_' . time()),
                'provider_customer_id' => $resolved['customer_id'] ?: null,
                'email' => $email,
                'name' => $name,
                'plan' => $resolved['plan'],
                'status' => $resolved['status'],
                'period_end' => $resolved['period_end'],
                'raw_event' => $rawBody,
            ], $pdo);
        } elseif ($resolved['action'] === 'cancel') {
            $this->updateSubscriptionStatus('paddle', $resolved['sub_id'], 'cancelled', $rawBody);
        } elseif ($resolved['action'] === 'past_due') {
            $this->updateSubscriptionStatus('paddle', $resolved['sub_id'], 'past_due', $rawBody);
        }

        $this->recordEvent('paddle', $eventId, $resolved['event_type'] ?: 'paddle.event', $rawBody);
        Response::ok([
            'status' => 'processed',
            'action' => $resolved['action'],
            'plan' => $resolved['plan'],
            'matched_by' => $resolved['matched_by'],
        ]);
    }

    /**
     * POST /billing/webhook/lemonsqueezy
     * Conservado por compatibilidad histórica con suscripciones anteriores.
     */
    public function lemonSqueezy(Request $req): void
    {
        $rawBody = (string) file_get_contents('php://input');
        $settings = self::getBillingSettings();
        $secret = trim((string) ($settings['lemonsqueezy_webhook_secret'] ?? ''));

        $signature = (string) ($_SERVER['HTTP_X_SIGNATURE'] ?? '');
        if ($secret !== '') {
            $computed = hash_hmac('sha256', $rawBody, $secret);
            if (!hash_equals($computed, $signature)) {
                error_log('[pizzalog-billing] Invalid LemonSqueezy signature rejected (401)');
                Response::error('Firma de webhook inválida', 401);
            }
        }

        $payload = json_decode($rawBody, true);
        if (!is_array($payload)) {
            Response::error('Cuerpo de webhook inválido', 400);
        }

        $eventName = (string) ($payload['meta']['event_name'] ?? '');
        $data = $payload['data'] ?? [];
        $eventId = (string) ($payload['meta']['custom_data']['event_id'] ?? ($data['id'] ?? md5($rawBody)));

        if ($this->isEventAlreadyProcessed('lemonsqueezy', $eventId)) {
            Response::ok(['status' => 'already_processed']);
        }

        $attributes = $data['attributes'] ?? [];
        $email = strtolower(trim((string) ($attributes['user_email'] ?? '')));
        $name = trim((string) ($attributes['user_name'] ?? 'Cliente Pizzalog'));
        $subId = (string) ($data['id'] ?? '');
        $customerId = (string) ($attributes['customer_id'] ?? '');
        $statusRaw = (string) ($attributes['status'] ?? 'active');

        $productName = strtolower((string) ($attributes['first_subscription_item']['product_name'] ?? ($attributes['order_item']['product_name'] ?? '')));
        $variantName = strtolower((string) ($attributes['first_subscription_item']['variant_name'] ?? ($attributes['order_item']['variant_name'] ?? '')));
        $plan = (str_contains($productName, 'anual') || str_contains($variantName, 'anual') || str_contains($variantName, 'year'))
            ? 'yearly'
            : 'monthly';

        $renewsAt = $attributes['renews_at'] ?? ($attributes['ends_at'] ?? null);
        $periodEnd = $renewsAt ? date('Y-m-d H:i:s', strtotime((string) $renewsAt)) : null;
        if (!$periodEnd) {
            $periodEnd = $plan === 'yearly'
                ? date('Y-m-d H:i:s', strtotime('+1 year +3 days'))
                : date('Y-m-d H:i:s', strtotime('+1 month +3 days'));
        }

        $status = match ($statusRaw) {
            'active', 'on_trial' => 'active',
            'past_due', 'unpaid' => 'past_due',
            'cancelled', 'expired' => 'cancelled',
            default => 'active',
        };

        if ($email !== '' && in_array($eventName, ['subscription_created', 'subscription_payment_success', 'order_created', 'subscription_updated'], true)) {
            self::provisionOrRenewToolsAccount([
                'provider' => 'lemonsqueezy',
                'provider_subscription_id' => $subId,
                'provider_customer_id' => $customerId,
                'email' => $email,
                'name' => $name,
                'plan' => $plan,
                'status' => $status,
                'period_end' => $periodEnd,
                'raw_event' => $rawBody,
            ]);
        } elseif ($email !== '' && in_array($eventName, ['subscription_cancelled', 'subscription_expired'], true)) {
            $this->updateSubscriptionStatus('lemonsqueezy', $subId, 'cancelled', $rawBody);
        }

        $this->recordEvent('lemonsqueezy', $eventId, $eventName, $rawBody);
        Response::ok(['status' => 'processed']);
    }

    /**
     * Resuelve el plan de Mercado Pago vinculando preapproval_plan_id / external_reference / razón.
     *
     * @return array{plan: string, matched_by: string, email_hint: string}
     */
    public static function resolveMercadoPagoPlan(array $data, array $settings): array
    {
        $yearlyPlanId = trim((string) ($settings['mercadopago_yearly_plan_id'] ?? ''));
        $monthlyPlanId = trim((string) ($settings['mercadopago_monthly_plan_id'] ?? ''));
        $incomingPlanId = trim((string) ($data['preapproval_plan_id'] ?? ''));

        $emailHint = '';
        $extRef = trim((string) ($data['external_reference'] ?? ''));
        if ($extRef !== '') {
            if (str_starts_with($extRef, '{')) {
                $extJson = json_decode($extRef, true);
                if (is_array($extJson)) {
                    $emailHint = strtolower(trim((string) ($extJson['tools_email'] ?? ($extJson['email'] ?? ''))));
                    $extPlan = strtolower(trim((string) ($extJson['plan'] ?? '')));
                    if (in_array($extPlan, ['yearly', 'annual', 'anual'], true)) {
                        return ['plan' => 'yearly', 'matched_by' => 'external_reference', 'email_hint' => $emailHint];
                    }
                    if (in_array($extPlan, ['monthly', 'mensual'], true)) {
                        return ['plan' => 'monthly', 'matched_by' => 'external_reference', 'email_hint' => $emailHint];
                    }
                }
            } elseif (preg_match('/^tools:(yearly|monthly):(.+)$/i', $extRef, $m)) {
                $emailHint = strtolower(trim($m[2]));
                return ['plan' => strtolower($m[1]) === 'yearly' ? 'yearly' : 'monthly', 'matched_by' => 'external_reference', 'email_hint' => $emailHint];
            } elseif (filter_var($extRef, FILTER_VALIDATE_EMAIL)) {
                $emailHint = strtolower($extRef);
            }
        }

        if ($yearlyPlanId !== '' && $incomingPlanId !== '' && $incomingPlanId === $yearlyPlanId) {
            return ['plan' => 'yearly', 'matched_by' => 'mercadopago_yearly_plan_id', 'email_hint' => $emailHint];
        }
        if ($monthlyPlanId !== '' && $incomingPlanId !== '' && $incomingPlanId === $monthlyPlanId) {
            return ['plan' => 'monthly', 'matched_by' => 'mercadopago_monthly_plan_id', 'email_hint' => $emailHint];
        }

        $explicitPlan = strtolower(trim((string) ($data['plan'] ?? '')));
        if (in_array($explicitPlan, ['yearly', 'annual', 'anual'], true)) {
            return ['plan' => 'yearly', 'matched_by' => 'payload.plan', 'email_hint' => $emailHint];
        }
        if (in_array($explicitPlan, ['monthly', 'mensual'], true)) {
            return ['plan' => 'monthly', 'matched_by' => 'payload.plan', 'email_hint' => $emailHint];
        }

        $reason = strtolower((string) ($data['reason'] ?? ($data['description'] ?? '')));
        if (str_contains($reason, 'anual') || str_contains($reason, 'annual') || str_contains($reason, 'year')) {
            return ['plan' => 'yearly', 'matched_by' => 'reason_text', 'email_hint' => $emailHint];
        }

        return ['plan' => 'monthly', 'matched_by' => 'default_monthly', 'email_hint' => $emailHint];
    }

    /**
     * POST /billing/webhook/mercadopago
     * Procesa altas, suscripciones (preapproval) y pagos de Mercado Pago para Argentina / Latam.
     */
    public function mercadoPago(Request $req): void
    {
        $rawBody = (string) file_get_contents('php://input');
        $payload = json_decode($rawBody, true) ?: [];
        $settings = self::getBillingSettings();

        $type = (string) ($payload['type'] ?? ($payload['topic'] ?? ($req->query['type'] ?? ($req->query['topic'] ?? ''))));
        $dataId = (string) ($payload['data']['id'] ?? ($req->query['data.id'] ?? ($req->query['id'] ?? '')));

        $mpSecret = trim((string) ($settings['mercadopago_webhook_secret'] ?? ''));
        $mpSig = (string) ($_SERVER['HTTP_X_SIGNATURE'] ?? '');
        $mpReqId = (string) ($_SERVER['HTTP_X_REQUEST_ID'] ?? '');
        if ($mpSecret !== '' && $mpSig !== '') {
            if (!self::verifyMercadoPagoSignature($dataId, $mpReqId, $mpSig, $mpSecret)) {
                error_log('[pizzalog-billing] Invalid Mercado Pago x-signature rejected (401)');
                Response::error('Firma x-signature de Mercado Pago inválida', 401);
            }
        }

        $actionName = (string) ($payload['action'] ?? '');
        $eventId = 'mp_' . ($dataId !== '' ? ($dataId . ($actionName !== '' ? "_{$actionName}" : '')) : md5($rawBody . microtime(true)));

        if ($dataId !== '' && $this->isEventAlreadyProcessed('mercadopago', $eventId)) {
            Response::ok(['status' => 'already_processed']);
        }

        $accessToken = trim((string) ($settings['mercadopago_access_token'] ?? ''));

        $email = '';
        $name = 'Cliente Pizzalog';
        $subId = $dataId;
        $customerId = null;
        $status = 'active';
        $planInfo = self::resolveMercadoPagoPlan($payload, $settings);
        $plan = $planInfo['plan'];
        $matchedBy = $planInfo['matched_by'];
        $periodEnd = $plan === 'yearly'
            ? date('Y-m-d H:i:s', strtotime('+1 year +3 days'))
            : date('Y-m-d H:i:s', strtotime('+1 month +3 days'));

        if (!empty($payload['payer_email']) || !empty($payload['payer']['email']) || $planInfo['email_hint'] !== '') {
            $email = strtolower(trim((string) ($payload['payer_email'] ?? ($payload['payer']['email'] ?? $planInfo['email_hint']))));
            $name = trim((string) ($payload['payer']['name'] ?? ($payload['payer_name'] ?? 'Cliente Pizzalog')));
            if (!empty($payload['status'])) {
                $rawStatus = strtolower((string) $payload['status']);
                if (in_array($rawStatus, ['cancelled', 'canceled', 'paused'], true)) {
                    $status = 'cancelled';
                } elseif (!in_array($rawStatus, ['authorized', 'approved', 'active'], true)) {
                    $status = 'past_due';
                }
            }
        } elseif ($accessToken !== '' && $dataId !== '' && function_exists('curl_init')) {
            $endpoint = ($type === 'subscription_preapproval' || $type === 'preapproval')
                ? "https://api.mercadopago.com/preapproval/" . rawurlencode($dataId)
                : "https://api.mercadopago.com/v1/payments/" . rawurlencode($dataId);

            $ch = curl_init($endpoint);
            curl_setopt_array($ch, [
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_HTTPHEADER => [
                    "Authorization: Bearer {$accessToken}",
                    "Content-Type: application/json",
                ],
                CURLOPT_TIMEOUT => 15,
            ]);
            $resRaw = curl_exec($ch);
            $httpCode = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
            curl_close($ch);

            if ($resRaw && $httpCode >= 200 && $httpCode < 300) {
                $mpData = json_decode((string) $resRaw, true);
                if (is_array($mpData)) {
                    $planInfo = self::resolveMercadoPagoPlan($mpData, $settings);
                    $plan = $planInfo['plan'];
                    $matchedBy = $planInfo['matched_by'];
                    $email = strtolower(trim((string) (
                        $planInfo['email_hint'] !== ''
                            ? $planInfo['email_hint']
                            : ($mpData['payer_email'] ?? ($mpData['payer']['email'] ?? ''))
                    )));
                    $name = trim((string) ($mpData['payer']['first_name'] ?? ($mpData['payer']['name'] ?? 'Cliente Pizzalog')));
                    $periodEnd = $plan === 'yearly'
                        ? date('Y-m-d H:i:s', strtotime('+1 year +3 days'))
                        : date('Y-m-d H:i:s', strtotime('+1 month +3 days'));

                    $mpStatus = strtolower((string) ($mpData['status'] ?? 'authorized'));
                    if (in_array($mpStatus, ['authorized', 'approved', 'active'], true)) {
                        $status = 'active';
                    } elseif (in_array($mpStatus, ['cancelled', 'canceled', 'paused'], true)) {
                        $status = 'cancelled';
                    } else {
                        $status = 'past_due';
                    }
                    if (!empty($mpData['next_payment_date'])) {
                        $periodEnd = date('Y-m-d H:i:s', strtotime((string) $mpData['next_payment_date'] . ' +3 days'));
                    }
                }
            }
        }

        if ($email !== '' && $status === 'active') {
            self::provisionOrRenewToolsAccount([
                'provider' => 'mercadopago',
                'provider_subscription_id' => $subId ?: ('mp_' . time()),
                'provider_customer_id' => $customerId,
                'email' => $email,
                'name' => $name,
                'plan' => $plan,
                'status' => $status,
                'period_end' => $periodEnd,
                'raw_event' => $rawBody,
            ]);
        } elseif ($subId !== '' && in_array($status, ['cancelled', 'past_due'], true)) {
            $this->updateSubscriptionStatus('mercadopago', $subId, $status, $rawBody);
        }

        $this->recordEvent('mercadopago', $eventId, $type ?: 'notification', $rawBody);
        Response::ok([
            'status' => 'processed',
            'plan' => $plan,
            'matched_by' => $matchedBy,
        ]);
    }

    /**
     * Crea o extiende una cuenta comercial de Pizzalog Tools y su suscripción asociada.
     *
     * @return array{account_id: int, is_new: bool, activation_link: ?string}
     */
    public static function provisionOrRenewToolsAccount(array $d, ?\PDO $pdo = null, bool $sendEmail = true): array
    {
        $pdo = $pdo ?? Database::pdo();
        self::ensureTables($pdo);
        $driver = (string) $pdo->getAttribute(\PDO::ATTR_DRIVER_NAME);

        $email = strtolower(trim((string) $d['email']));
        $name = trim((string) ($d['name'] ?? '')) ?: 'Usuario Pizzalog';
        $environment = (string) ($d['environment'] ?? 'production');
        $periodEnd = (string) $d['period_end'];

        $check = $pdo->prepare('SELECT id, is_active, password_hash, expires_at FROM tools_accounts WHERE email = ? AND environment = ? LIMIT 1');
        $check->execute([$email, $environment]);
        $existing = $check->fetch(\PDO::FETCH_ASSOC);

        $isNew = false;
        $accountId = 0;
        $activationToken = null;

        if (!$existing) {
            $isNew = true;
            $activationToken = bin2hex(random_bytes(32));
            $tokenExpiresAt = date('Y-m-d H:i:s', strtotime('+7 days'));

            $insert = $pdo->prepare(
                'INSERT INTO tools_accounts (email, environment, name, password_hash, activation_token, activation_token_expires_at, is_active, expires_at)
                 VALUES (?, ?, ?, NULL, ?, ?, 1, ?)'
            );
            $insert->execute([$email, $environment, $name, $activationToken, $tokenExpiresAt, $periodEnd]);
            $accountId = (int) $pdo->lastInsertId();
        } else {
            $accountId = (int) $existing['id'];
            $pdo->prepare('UPDATE tools_accounts SET is_active = 1, expires_at = ? WHERE id = ?')->execute([$periodEnd, $accountId]);

            if (empty($existing['password_hash'])) {
                $activationToken = bin2hex(random_bytes(32));
                $tokenExpiresAt = date('Y-m-d H:i:s', strtotime('+7 days'));
                $pdo->prepare('UPDATE tools_accounts SET activation_token = ?, activation_token_expires_at = ? WHERE id = ?')
                    ->execute([$activationToken, $tokenExpiresAt, $accountId]);
            }
        }

        if ($driver === 'sqlite') {
            $subStmt = $pdo->prepare(
                "INSERT INTO tools_subscriptions
                    (tools_account_id, provider, provider_customer_id, provider_subscription_id, plan, status, current_period_end, raw_last_event)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(provider, provider_subscription_id) DO UPDATE SET
                    plan = excluded.plan,
                    status = excluded.status,
                    current_period_end = excluded.current_period_end,
                    raw_last_event = excluded.raw_last_event,
                    updated_at = datetime('now')"
            );
        } else {
            $subStmt = $pdo->prepare(
                'INSERT INTO tools_subscriptions
                    (tools_account_id, provider, provider_customer_id, provider_subscription_id, plan, status, current_period_end, raw_last_event)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE
                    plan = VALUES(plan),
                    status = VALUES(status),
                    current_period_end = VALUES(current_period_end),
                    raw_last_event = VALUES(raw_last_event)'
            );
        }
        $subStmt->execute([
            $accountId,
            $d['provider'],
            $d['provider_customer_id'] ?? null,
            $d['provider_subscription_id'],
            $d['plan'],
            $d['status'],
            $periodEnd,
            $d['raw_event'] ?? '',
        ]);

        $activationLink = null;
        if ($activationToken !== null) {
            $settings = self::getBillingSettings($pdo);
            $toolsBaseUrl = trim((string) ($settings['tools_public_url'] ?? 'https://tools.pizzalog.net'), '/');
            $activationLink = "{$toolsBaseUrl}/?activate={$activationToken}";
            if ($sendEmail) {
                $planLabel = $d['plan'] === 'yearly' ? 'Anual' : 'Mensual';
                Mailer::sendToolsActivation($email, $name, $activationLink, $planLabel);
            }
        }

        return [
            'account_id' => $accountId,
            'is_new' => $isNew,
            'activation_link' => $activationLink,
        ];
    }

    private function updateSubscriptionStatus(string $provider, string $subId, string $status, string $rawEvent): void
    {
        if ($subId === '') return;
        $pdo = Database::pdo();
        $pdo->prepare(
            'UPDATE tools_subscriptions
                SET status = ?, raw_last_event = ?
              WHERE provider = ? AND provider_subscription_id = ?'
        )->execute([$status, $rawEvent, $provider, $subId]);
    }

    private function isEventAlreadyProcessed(string $provider, string $eventId): bool
    {
        $pdo = Database::pdo();
        $stmt = $pdo->prepare('SELECT id FROM billing_webhook_events WHERE provider = ? AND event_id = ? LIMIT 1');
        $stmt->execute([$provider, $eventId]);
        return (bool) $stmt->fetchColumn();
    }

    private function recordEvent(string $provider, string $eventId, string $eventType, string $payload): void
    {
        $pdo = Database::pdo();
        $driver = (string) $pdo->getAttribute(\PDO::ATTR_DRIVER_NAME);
        $sql = $driver === 'sqlite'
            ? 'INSERT OR IGNORE INTO billing_webhook_events (provider, event_id, event_type, payload) VALUES (?, ?, ?, ?)'
            : 'INSERT IGNORE INTO billing_webhook_events (provider, event_id, event_type, payload) VALUES (?, ?, ?, ?)';
        $pdo->prepare($sql)->execute([$provider, $eventId, $eventType, $payload]);
    }
}
