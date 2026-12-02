<?php
namespace Pizzalog\Controllers;

use Pizzalog\Core\Config;
use Pizzalog\Core\Database;
use Pizzalog\Core\Request;
use Pizzalog\Core\Response;
use Pizzalog\Services\Mailer;

class BillingWebhookController
{
    public const DEFAULT_MONTHLY_PRICE_USD = '18.99';
    public const PAST_DUE_GRACE_DAYS = 3;
    public const SIGNATURE_TOLERANCE_SEC = 300;
    private const MODE_STORAGE_ENV = 'production';
    private const MODE_STORAGE_KEY = '__active_billing_mode';

    /**
     * Cifra un secreto con AES-256-GCM usando una clave derivada del JWT secret del servidor.
     * Jamás almacena secretos en texto plano en la base de datos.
     */
    public static function encryptSecret(string $plainText): string
    {
        $trimmed = trim($plainText);
        if ($trimmed === '') {
            return '';
        }
        $key = self::deriveVaultKey();
        $iv = random_bytes(12);
        $tag = '';
        $cipher = openssl_encrypt($trimmed, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag, '', 16);
        if ($cipher === false || strlen($tag) !== 16) {
            throw new \RuntimeException('No se pudo cifrar el secreto de facturación');
        }
        return 'enc:v1:' . base64_encode($iv . $tag . $cipher);
    }

    public static function decryptSecret(string $stored): string
    {
        $trimmed = trim($stored);
        if ($trimmed === '') {
            return '';
        }
        if (!str_starts_with($trimmed, 'enc:v1:')) {
            return '';
        }
        $raw = base64_decode(substr($trimmed, 7), true);
        if ($raw === false || strlen($raw) < 29) {
            return '';
        }
        $iv = substr($raw, 0, 12);
        $tag = substr($raw, 12, 16);
        $cipher = substr($raw, 28);
        $plain = openssl_decrypt($cipher, 'aes-256-gcm', self::deriveVaultKey(), OPENSSL_RAW_DATA, $iv, $tag);
        return is_string($plain) ? $plain : '';
    }

    public static function maskSecretPreview(string $secret): string
    {
        $s = trim($secret);
        if ($s === '') {
            return '';
        }
        if (strlen($s) <= 10) {
            return '••••••••';
        }
        return substr($s, 0, 5) . '••••••••' . substr($s, -4);
    }

    private static function deriveVaultKey(): string
    {
        $jwtCfg = (array) Config::get('jwt', []);
        $rawSecret = (string) (getenv('PIZZALOG_JWT_SECRET') ?: ($jwtCfg['secret'] ?? 'pizzalog-default-test-vault-key-only'));
        return hash('sha256', $rawSecret . '|pizzalog-tools-billing-vault-v1', true);
    }

    /**
     * Inspecciona sin modificar nada si las tablas y columnas requeridas por la Migración 037 están presentes.
     *
     * @return array{ready: bool, missing: string[]}
     */
    public static function inspectSchemaStatus(\PDO $pdo): array
    {
        $driver = (string) $pdo->getAttribute(\PDO::ATTR_DRIVER_NAME);
        $required = [
            'tools_accounts' => ['id', 'email', 'environment', 'password_hash', 'is_active', 'expires_at', 'activation_token', 'activation_token_expires_at', 'subscription_status', 'subscription_plan'],
            'tools_billing_settings' => ['environment', 'setting_key', 'setting_value'],
            'tools_checkout_sessions' => ['session_id', 'environment', 'provider', 'expected_email', 'price_or_plan_id', 'status', 'expires_at'],
            'tools_subscriptions' => ['id', 'tools_account_id', 'environment', 'provider', 'provider_subscription_id', 'provider_price_or_plan_id', 'plan', 'status', 'current_period_end', 'grace_until', 'last_event_occurred_at', 'last_event_id', 'summary_json'],
            'billing_webhook_events' => ['id', 'environment', 'provider', 'event_id', 'event_type', 'occurred_at', 'processing_status', 'status_reason', 'minimal_meta_json', 'received_at', 'processed_at'],
        ];

        $missing = [];
        foreach ($required as $table => $neededCols) {
            try {
                if ($driver === 'sqlite') {
                    $rows = $pdo->query("PRAGMA table_info({$table})")->fetchAll(\PDO::FETCH_ASSOC);
                    $actualCols = array_map(static fn(array $r): string => (string) $r['name'], $rows);
                } else {
                    $rows = $pdo->query("SHOW COLUMNS FROM `{$table}`")->fetchAll(\PDO::FETCH_ASSOC);
                    $actualCols = array_map(static fn(array $r): string => (string) $r['Field'], $rows);
                }
            } catch (\Throwable $e) {
                $actualCols = [];
            }

            if (empty($actualCols)) {
                $missing[] = "tabla:{$table}";
                continue;
            }
            foreach ($neededCols as $col) {
                if (!in_array($col, $actualCols, true)) {
                    $missing[] = "{$table}.{$col}";
                }
            }
        }

        if ($driver !== 'sqlite' && !in_array('tabla:tools_billing_settings', $missing, true)) {
            try {
                $pkRows = $pdo->query("SHOW INDEX FROM `tools_billing_settings` WHERE Key_name = 'PRIMARY'")->fetchAll(\PDO::FETCH_ASSOC);
                if (count($pkRows) < 2) {
                    $missing[] = 'tools_billing_settings.PRIMARY(environment,setting_key)';
                }
            } catch (\Throwable $e) {
                $missing[] = 'tools_billing_settings.PRIMARY';
            }
        }

        return [
            'ready' => empty($missing),
            'missing' => $missing,
        ];
    }

    /**
     * Migración explícita e idempotente compatible con MySQL 8.0+, MariaDB 10.x y SQLite.
     * Solo se invoca desde acción explícita de administrador (POST /tools/admin/billing/migrate), CLI o suites de prueba.
     *
     * @return array{applied: string[], status: array{ready: bool, missing: string[]}}
     */
    public static function migrateSchema(\PDO $pdo): array
    {
        $driver = (string) $pdo->getAttribute(\PDO::ATTR_DRIVER_NAME);
        $applied = [];

        if ($driver === 'sqlite') {
            $pdo->exec("CREATE TABLE IF NOT EXISTS tools_billing_settings (
                environment   TEXT NOT NULL DEFAULT 'production',
                setting_key   TEXT NOT NULL,
                setting_value TEXT NULL,
                updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
                PRIMARY KEY (environment, setting_key)
            )");

            $pdo->exec("CREATE TABLE IF NOT EXISTS tools_checkout_sessions (
                session_id              TEXT NOT NULL PRIMARY KEY,
                environment             TEXT NOT NULL,
                provider                TEXT NOT NULL,
                expected_email          TEXT NOT NULL,
                price_or_plan_id        TEXT NOT NULL,
                status                  TEXT NOT NULL DEFAULT 'created',
                provider_transaction_id TEXT NULL,
                verified_email          TEXT NULL,
                expires_at              TEXT NOT NULL,
                created_at              TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at              TEXT NOT NULL DEFAULT (datetime('now'))
            )");

            $pdo->exec("CREATE TABLE IF NOT EXISTS tools_subscriptions (
                id                        INTEGER PRIMARY KEY AUTOINCREMENT,
                tools_account_id          INTEGER NOT NULL,
                environment               TEXT NOT NULL DEFAULT 'production',
                provider                  TEXT NOT NULL,
                provider_customer_id      TEXT NULL,
                provider_subscription_id  TEXT NOT NULL,
                provider_price_or_plan_id TEXT NULL,
                plan                      TEXT NOT NULL DEFAULT 'monthly',
                status                    TEXT NOT NULL DEFAULT 'active',
                current_period_end        TEXT NULL,
                grace_until               TEXT NULL,
                last_event_occurred_at    TEXT NULL,
                last_event_id             TEXT NULL,
                summary_json              TEXT NULL,
                created_at                TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at                TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE (environment, provider, provider_subscription_id)
            )");

            $pdo->exec("CREATE TABLE IF NOT EXISTS billing_webhook_events (
                id                INTEGER PRIMARY KEY AUTOINCREMENT,
                environment       TEXT NOT NULL DEFAULT 'production',
                provider          TEXT NOT NULL,
                event_id          TEXT NOT NULL,
                event_type        TEXT NOT NULL,
                occurred_at       TEXT NULL,
                processing_status TEXT NOT NULL DEFAULT 'received',
                status_reason     TEXT NULL,
                minimal_meta_json TEXT NULL,
                received_at       TEXT NOT NULL DEFAULT (datetime('now')),
                processed_at      TEXT NULL,
                UNIQUE (environment, provider, event_id)
            )");
            $applied[] = 'sqlite_schema';
            return ['applied' => $applied, 'status' => self::inspectSchemaStatus($pdo)];
        }

        $pdo->exec("CREATE TABLE IF NOT EXISTS tools_accounts (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            email VARCHAR(190) NOT NULL,
            environment ENUM('production', 'staging') NOT NULL DEFAULT 'production',
            name VARCHAR(120) NOT NULL DEFAULT 'Usuario Tools',
            password_hash VARCHAR(255) NULL,
            app_user_id BIGINT UNSIGNED NULL,
            business_id BIGINT UNSIGNED NULL,
            is_active TINYINT(1) NOT NULL DEFAULT 1,
            expires_at DATETIME NULL,
            last_login_at DATETIME NULL,
            activation_token VARCHAR(128) NULL,
            activation_token_expires_at DATETIME NULL,
            subscription_status VARCHAR(32) NOT NULL DEFAULT 'none',
            subscription_plan VARCHAR(64) NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            UNIQUE KEY uq_tools_accounts_email_env (email, environment)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

        $pdo->exec("CREATE TABLE IF NOT EXISTS tools_workspaces (
            account_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
            workspace_json LONGTEXT NOT NULL,
            schema_version INT UNSIGNED NOT NULL DEFAULT 1,
            version INT UNSIGNED NOT NULL DEFAULT 1,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

        $pdo->exec("CREATE TABLE IF NOT EXISTS tools_workspace_backups (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            account_id BIGINT UNSIGNED NOT NULL,
            version INT UNSIGNED NOT NULL DEFAULT 1,
            workspace_json LONGTEXT NOT NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_tools_ws_backups_account (account_id, id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

        $pdo->exec("CREATE TABLE IF NOT EXISTS tools_login_attempts (
            email_hash CHAR(64) NOT NULL,
            ip_hash CHAR(64) NOT NULL,
            attempts INT UNSIGNED NOT NULL DEFAULT 1,
            window_started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (email_hash, ip_hash)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

        $pdo->exec("CREATE TABLE IF NOT EXISTS tools_billing_settings (
            environment   ENUM('production', 'staging') NOT NULL DEFAULT 'production',
            setting_key   VARCHAR(96) NOT NULL,
            setting_value TEXT NULL,
            updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (environment, setting_key)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

        $pdo->exec("CREATE TABLE IF NOT EXISTS tools_checkout_sessions (
            session_id              VARCHAR(64) NOT NULL PRIMARY KEY,
            environment             ENUM('production', 'staging') NOT NULL,
            provider                VARCHAR(32) NOT NULL,
            expected_email          VARCHAR(190) NOT NULL,
            price_or_plan_id        VARCHAR(128) NOT NULL,
            status                  VARCHAR(32) NOT NULL DEFAULT 'created',
            provider_transaction_id VARCHAR(128) NULL,
            verified_email          VARCHAR(190) NULL,
            expires_at              DATETIME NOT NULL,
            created_at              TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at              TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            KEY idx_tcs_env_email (environment, expected_email),
            KEY idx_tcs_expires (expires_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

        $pdo->exec("CREATE TABLE IF NOT EXISTS tools_subscriptions (
            id                        BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
            tools_account_id          BIGINT UNSIGNED NOT NULL,
            environment               ENUM('production', 'staging') NOT NULL DEFAULT 'production',
            provider                  VARCHAR(32) NOT NULL,
            provider_customer_id      VARCHAR(128) NULL,
            provider_subscription_id  VARCHAR(128) NOT NULL,
            provider_price_or_plan_id VARCHAR(128) NULL,
            plan                      VARCHAR(32) NOT NULL DEFAULT 'monthly',
            status                    VARCHAR(32) NOT NULL DEFAULT 'active',
            current_period_end        DATETIME NULL,
            grace_until               DATETIME NULL,
            last_event_occurred_at    DATETIME NULL,
            last_event_id             VARCHAR(128) NULL,
            summary_json              TEXT NULL,
            created_at                TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at                TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            UNIQUE KEY uq_env_provider_sub (environment, provider, provider_subscription_id),
            KEY idx_ts_account (tools_account_id),
            KEY idx_ts_env_status (environment, provider, status)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

        $pdo->exec("CREATE TABLE IF NOT EXISTS billing_webhook_events (
            id                BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
            environment       ENUM('production', 'staging') NOT NULL DEFAULT 'production',
            provider          VARCHAR(32) NOT NULL,
            event_id          VARCHAR(128) NOT NULL,
            event_type        VARCHAR(64) NOT NULL,
            occurred_at       DATETIME NULL,
            processing_status VARCHAR(32) NOT NULL DEFAULT 'received',
            status_reason     VARCHAR(255) NULL,
            minimal_meta_json TEXT NULL,
            received_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            processed_at      DATETIME NULL,
            UNIQUE KEY uq_env_provider_event (environment, provider, event_id),
            KEY idx_bwe_env_status (environment, processing_status, received_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

        $getCols = static function (string $table) use ($pdo): array {
            $rows = $pdo->query("SHOW COLUMNS FROM `{$table}`")->fetchAll(\PDO::FETCH_ASSOC);
            $map = [];
            foreach ($rows as $r) {
                $map[(string) $r['Field']] = $r;
            }
            return $map;
        };
        $getIndexes = static function (string $table) use ($pdo): array {
            $rows = $pdo->query("SHOW INDEX FROM `{$table}`")->fetchAll(\PDO::FETCH_ASSOC);
            $byKey = [];
            foreach ($rows as $r) {
                $byKey[(string) $r['Key_name']][] = (string) $r['Column_name'];
            }
            return $byKey;
        };

        $accCols = $getCols('tools_accounts');
        if (isset($accCols['password_hash']) && strtoupper((string) ($accCols['password_hash']['Null'] ?? 'YES')) === 'NO') {
            $pdo->exec('ALTER TABLE `tools_accounts` MODIFY COLUMN `password_hash` VARCHAR(255) NULL');
            $applied[] = 'tools_accounts.password_hash_nullable';
        }
        foreach ([
            'environment' => "ALTER TABLE `tools_accounts` ADD COLUMN `environment` ENUM('production', 'staging') NOT NULL DEFAULT 'production' AFTER `email`",
            'app_user_id' => 'ALTER TABLE `tools_accounts` ADD COLUMN `app_user_id` BIGINT UNSIGNED NULL',
            'business_id' => 'ALTER TABLE `tools_accounts` ADD COLUMN `business_id` BIGINT UNSIGNED NULL',
            'activation_token' => 'ALTER TABLE `tools_accounts` ADD COLUMN `activation_token` VARCHAR(128) NULL',
            'activation_token_expires_at' => 'ALTER TABLE `tools_accounts` ADD COLUMN `activation_token_expires_at` DATETIME NULL',
            'subscription_status' => "ALTER TABLE `tools_accounts` ADD COLUMN `subscription_status` VARCHAR(32) NOT NULL DEFAULT 'none'",
            'subscription_plan' => 'ALTER TABLE `tools_accounts` ADD COLUMN `subscription_plan` VARCHAR(64) NULL',
        ] as $colName => $sql) {
            if (!isset($accCols[$colName])) {
                $pdo->exec($sql);
                $applied[] = "tools_accounts.{$colName}";
            }
        }
        $accIdx = $getIndexes('tools_accounts');
        if (isset($accIdx['uq_tools_accounts_email'])) {
            $pdo->exec('ALTER TABLE `tools_accounts` DROP INDEX `uq_tools_accounts_email`');
            $applied[] = 'drop_uq_tools_accounts_email';
        }
        if (!isset($accIdx['uq_tools_accounts_email_env']) && !isset($accIdx['uq_tools_accounts_email_environment'])) {
            $pdo->exec('ALTER TABLE `tools_accounts` ADD UNIQUE KEY `uq_tools_accounts_email_env` (`email`, `environment`)');
            $applied[] = 'add_uq_tools_accounts_email_env';
        }

        $bsCols = $getCols('tools_billing_settings');
        if (!isset($bsCols['environment'])) {
            $pdo->exec("ALTER TABLE `tools_billing_settings` ADD COLUMN `environment` ENUM('production', 'staging') NOT NULL DEFAULT 'production' FIRST");
            $applied[] = 'tools_billing_settings.environment';
        }
        $bsIdx = $getIndexes('tools_billing_settings');
        if (!isset($bsIdx['PRIMARY']) || count($bsIdx['PRIMARY']) < 2) {
            $pdo->exec('ALTER TABLE `tools_billing_settings` DROP PRIMARY KEY, ADD PRIMARY KEY (`environment`, `setting_key`)');
            $applied[] = 'tools_billing_settings.PRIMARY(environment,setting_key)';
        }

        $subCols = $getCols('tools_subscriptions');
        foreach ([
            'environment' => "ALTER TABLE `tools_subscriptions` ADD COLUMN `environment` ENUM('production', 'staging') NOT NULL DEFAULT 'production' AFTER `tools_account_id`",
            'provider_price_or_plan_id' => 'ALTER TABLE `tools_subscriptions` ADD COLUMN `provider_price_or_plan_id` VARCHAR(128) NULL AFTER `provider_subscription_id`',
            'grace_until' => 'ALTER TABLE `tools_subscriptions` ADD COLUMN `grace_until` DATETIME NULL AFTER `current_period_end`',
            'last_event_occurred_at' => 'ALTER TABLE `tools_subscriptions` ADD COLUMN `last_event_occurred_at` DATETIME NULL AFTER `grace_until`',
            'last_event_id' => 'ALTER TABLE `tools_subscriptions` ADD COLUMN `last_event_id` VARCHAR(128) NULL AFTER `last_event_occurred_at`',
            'summary_json' => 'ALTER TABLE `tools_subscriptions` ADD COLUMN `summary_json` TEXT NULL AFTER `last_event_id`',
        ] as $colName => $sql) {
            if (!isset($subCols[$colName])) {
                $pdo->exec($sql);
                $applied[] = "tools_subscriptions.{$colName}";
            }
        }
        $subIdx = $getIndexes('tools_subscriptions');
        if (!isset($subIdx['uq_env_provider_sub'])) {
            $pdo->exec('ALTER TABLE `tools_subscriptions` ADD UNIQUE KEY `uq_env_provider_sub` (`environment`, `provider`, `provider_subscription_id`)');
            $applied[] = 'tools_subscriptions.uq_env_provider_sub';
        }
        if (isset($subIdx['uq_provider_sub'])) {
            $pdo->exec('ALTER TABLE `tools_subscriptions` DROP INDEX `uq_provider_sub`');
            $applied[] = 'drop_uq_provider_sub';
        }

        $evCols = $getCols('billing_webhook_events');
        foreach ([
            'environment' => "ALTER TABLE `billing_webhook_events` ADD COLUMN `environment` ENUM('production', 'staging') NOT NULL DEFAULT 'production' AFTER `id`",
            'occurred_at' => 'ALTER TABLE `billing_webhook_events` ADD COLUMN `occurred_at` DATETIME NULL AFTER `event_type`',
            'processing_status' => "ALTER TABLE `billing_webhook_events` ADD COLUMN `processing_status` VARCHAR(32) NOT NULL DEFAULT 'received' AFTER `occurred_at`",
            'status_reason' => 'ALTER TABLE `billing_webhook_events` ADD COLUMN `status_reason` VARCHAR(255) NULL AFTER `processing_status`',
            'minimal_meta_json' => 'ALTER TABLE `billing_webhook_events` ADD COLUMN `minimal_meta_json` TEXT NULL AFTER `status_reason`',
            'received_at' => 'ALTER TABLE `billing_webhook_events` ADD COLUMN `received_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP AFTER `minimal_meta_json`',
        ] as $colName => $sql) {
            if (!isset($evCols[$colName])) {
                $pdo->exec($sql);
                $applied[] = "billing_webhook_events.{$colName}";
            }
        }
        $pdo->exec('ALTER TABLE `billing_webhook_events` MODIFY COLUMN `processed_at` DATETIME NULL');

        $evIdx = $getIndexes('billing_webhook_events');
        if (!isset($evIdx['uq_env_provider_event'])) {
            $pdo->exec('ALTER TABLE `billing_webhook_events` ADD UNIQUE KEY `uq_env_provider_event` (`environment`, `provider`, `event_id`)');
            $applied[] = 'billing_webhook_events.uq_env_provider_event';
        }
        if (isset($evIdx['uq_provider_event'])) {
            $pdo->exec('ALTER TABLE `billing_webhook_events` DROP INDEX `uq_provider_event`');
            $applied[] = 'drop_uq_provider_event';
        }

        return [
            'applied' => $applied,
            'status' => self::inspectSchemaStatus($pdo),
        ];
    }

    /**
     * Resuelve el entorno físico del host ('staging' | 'production') o el modo operativo elegido por el administrador en el panel.
     * Un host físico de staging/localhost jamás puede operar en 'production'.
     * En el servidor principal, el administrador puede alternar entre 'staging' (Modo Pruebas / Sandbox aislado) y 'production' (Cobros Reales).
     */
    public static function resolveServerEnvironment(?array $serverVars = null, ?\PDO $pdo = null): string
    {
        $srv = $serverVars ?? $_SERVER;
        $toolsCfg = (array) Config::get('tools', []);
        $configuredEnv = strtolower(trim((string) (getenv('PIZZALOG_TOOLS_ENV') ?: ($toolsCfg['env'] ?? ''))));

        $host = strtolower(trim((string) ($srv['HTTP_HOST'] ?? ($srv['SERVER_NAME'] ?? ''))));
        $host = preg_replace('/:\d+$/', '', $host) ?? $host;

        if (
            $configuredEnv === 'staging'
            || ($host !== '' && (
                str_contains($host, 'staging')
                || $host === 'localhost'
                || $host === '127.0.0.1'
                || str_ends_with($host, '.test')
                || str_ends_with($host, '.local')
            ))
        ) {
            return 'staging';
        }

        // Consultar si el administrador activó explícitamente el Modo Pruebas (Sandbox) desde el panel
        if ($pdo !== null) {
            try {
                $stmt = $pdo->prepare('SELECT setting_value FROM tools_billing_settings WHERE environment = ? AND setting_key = ? LIMIT 1');
                $stmt->execute([self::MODE_STORAGE_ENV, self::MODE_STORAGE_KEY]);
                $savedMode = strtolower(trim((string) ($stmt->fetchColumn() ?: '')));
                if (in_array($savedMode, ['staging', 'production'], true)) {
                    return $savedMode;
                }
            } catch (\Throwable $e) {
                // Ignorar si aún no existe la tabla
            }
        }

        return 'production';
    }

    public static function setActiveBillingMode(\PDO $pdo, string $mode): string
    {
        $normalized = ($mode === 'staging') ? 'staging' : 'production';
        $driver = (string) $pdo->getAttribute(\PDO::ATTR_DRIVER_NAME);
        if ($driver === 'sqlite') {
            $pdo->prepare(
                "INSERT INTO tools_billing_settings (environment, setting_key, setting_value, updated_at)
                 VALUES (?, ?, ?, datetime('now'))
                 ON CONFLICT(environment, setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')"
            )->execute([self::MODE_STORAGE_ENV, self::MODE_STORAGE_KEY, $normalized]);
        } else {
            $pdo->prepare(
                'INSERT INTO tools_billing_settings (environment, setting_key, setting_value)
                 VALUES (?, ?, ?)
                 ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)'
            )->execute([self::MODE_STORAGE_ENV, self::MODE_STORAGE_KEY, $normalized]);
        }
        return self::resolveServerEnvironment(null, $pdo);
    }

    /**
     * Obtiene los secretos del entorno indicado combinando bóveda cifrada del panel (AES-256-GCM)
     * con fallback a variables privadas del servidor, validando siempre coherencia Sandbox vs Live.
     */
    public static function getPrivateSecrets(string $env, ?\PDO $pdo = null): array
    {
        $paddleCfg = (array) Config::get('paddle', []);
        $mpCfg = (array) Config::get('mercadopago', []);
        $lsCfg = (array) Config::get('lemonsqueezy', []);

        $paddleApiKey = trim((string) (getenv('PADDLE_API_KEY') ?: ($paddleCfg['api_key'] ?? '')));
        $paddleWebhookSecret = trim((string) (getenv('PADDLE_WEBHOOK_SECRET') ?: ($paddleCfg['webhook_secret'] ?? '')));
        $mpAccessToken = trim((string) (getenv('MP_ACCESS_TOKEN') ?: ($mpCfg['access_token'] ?? '')));
        $mpWebhookSecret = trim((string) (getenv('MP_WEBHOOK_SECRET') ?: ($mpCfg['webhook_secret'] ?? '')));
        $lsSecret = trim((string) (getenv('LEMONSQUEEZY_WEBHOOK_SECRET') ?: ($lsCfg['webhook_secret'] ?? '')));

        $sources = [
            'paddle_api_key' => $paddleApiKey !== '' ? 'server_env' : 'none',
            'paddle_webhook_secret' => $paddleWebhookSecret !== '' ? 'server_env' : 'none',
            'mercadopago_access_token' => $mpAccessToken !== '' ? 'server_env' : 'none',
            'mercadopago_webhook_secret' => $mpWebhookSecret !== '' ? 'server_env' : 'none',
        ];

        if ($pdo !== null) {
            try {
                $stmt = $pdo->prepare(
                    "SELECT setting_key, setting_value
                       FROM tools_billing_settings
                      WHERE environment = ?
                        AND setting_key IN ('enc_paddle_api_key','enc_paddle_webhook_secret','enc_mp_access_token','enc_mp_webhook_secret')"
                );
                $stmt->execute([$env]);
                foreach ($stmt->fetchAll(\PDO::FETCH_ASSOC) as $row) {
                    $dec = self::decryptSecret((string) ($row['setting_value'] ?? ''));
                    if ($dec === '') {
                        continue;
                    }
                    switch ((string) $row['setting_key']) {
                        case 'enc_paddle_api_key':
                            $paddleApiKey = $dec;
                            $sources['paddle_api_key'] = 'panel_encrypted';
                            break;
                        case 'enc_paddle_webhook_secret':
                            $paddleWebhookSecret = $dec;
                            $sources['paddle_webhook_secret'] = 'panel_encrypted';
                            break;
                        case 'enc_mp_access_token':
                            $mpAccessToken = $dec;
                            $sources['mercadopago_access_token'] = 'panel_encrypted';
                            break;
                        case 'enc_mp_webhook_secret':
                            $mpWebhookSecret = $dec;
                            $sources['mercadopago_webhook_secret'] = 'panel_encrypted';
                            break;
                    }
                }
            } catch (\Throwable $e) {
                // Ignorar si la tabla aún no fue migrada
            }
        }

        $paddleEnvValid = true;
        $paddleEnvError = null;
        if ($paddleApiKey !== '') {
            if ($env === 'production' && (str_starts_with($paddleApiKey, 'pdl_sdbx_') || str_starts_with($paddleApiKey, 'test_'))) {
                $paddleEnvValid = false;
                $paddleEnvError = 'Paddle API Key de Sandbox detectada mientras el modo activo es PRODUCCIÓN';
            } elseif ($env === 'staging' && (str_starts_with($paddleApiKey, 'pdl_live_') || str_starts_with($paddleApiKey, 'live_'))) {
                $paddleEnvValid = false;
                $paddleEnvError = 'Paddle API Key Live detectada mientras el modo activo es PRUEBAS (SANDBOX)';
            }
        }

        $mpEnvValid = true;
        $mpEnvError = null;
        if ($mpAccessToken !== '') {
            if ($env === 'production' && str_starts_with($mpAccessToken, 'TEST-')) {
                $mpEnvValid = false;
                $mpEnvError = 'Access Token de prueba (TEST-) detectado mientras el modo activo es PRODUCCIÓN';
            }
        }

        return [
            'paddle_api_key' => $paddleApiKey,
            'paddle_webhook_secret' => $paddleWebhookSecret,
            'paddle_secret_env_valid' => $paddleEnvValid,
            'paddle_secret_env_error' => $paddleEnvError,
            'mercadopago_access_token' => $mpAccessToken,
            'mercadopago_webhook_secret' => $mpWebhookSecret,
            'mp_secret_env_valid' => $mpEnvValid,
            'mp_secret_env_error' => $mpEnvError,
            'lemonsqueezy_webhook_secret' => $lsSecret,
            'sources' => $sources,
        ];
    }

    public static function extractMercadoPagoPlanId(string $urlOrId): string
    {
        $trimmed = trim($urlOrId);
        if ($trimmed === '') {
            return '';
        }
        if (preg_match('/[?&]preapproval_plan_id=([a-zA-Z0-9_-]{8,64})/', $trimmed, $m)) {
            return $m[1];
        }
        if (!str_contains($trimmed, '://') && preg_match('/^[a-zA-Z0-9_-]{8,64}$/', $trimmed)) {
            return $trimmed;
        }
        return '';
    }

    /**
     * Lee toda la configuración pública del entorno indicado ('staging' | 'production').
     */
    public static function getBillingSettings(?\PDO $pdo = null, ?string $env = null): array
    {
        $pdo = $pdo ?? Database::pdo();
        $env = $env ?? self::resolveServerEnvironment(null, $pdo);
        $toolsCfg = (array) Config::get('tools', []);

        $defaultToolsUrl = $env === 'staging'
            ? trim((string) ($toolsCfg['staging_url'] ?? ($toolsCfg['url'] ?? 'https://tools.pizzalog.net')), '/')
            : trim((string) ($toolsCfg['url'] ?? 'https://tools.pizzalog.net'), '/');

        $defaults = [
            'paddle_enabled' => '0',
            'paddle_checkout_mode' => 'overlay', // 'overlay' | 'payment_link'
            'paddle_client_token' => '',
            'paddle_monthly_price_usd' => self::DEFAULT_MONTHLY_PRICE_USD,
            'paddle_monthly_price_id' => '',
            'paddle_monthly_checkout_url' => '',
            'paddle_yearly_price_usd' => '',
            'paddle_yearly_price_id' => '',
            'paddle_yearly_checkout_url' => '',
            'paddle_quarterly_price_usd' => '',
            'paddle_quarterly_price_id' => '',
            'paddle_quarterly_checkout_url' => '',
            'paddle_external_validated_at' => '',

            'mercadopago_enabled' => '0',
            'mercadopago_monthly_price_ars' => '',
            'mercadopago_monthly_url' => '',
            'mercadopago_monthly_plan_id' => '',
            'mercadopago_yearly_price_ars' => '',
            'mercadopago_yearly_url' => '',
            'mercadopago_yearly_plan_id' => '',
            'mercadopago_quarterly_price_ars' => '',
            'mercadopago_quarterly_url' => '',
            'mercadopago_quarterly_plan_id' => '',
            'mercadopago_external_validated_at' => '',

            'yearly_plan_enabled' => '0',
            'quarterly_promo_enabled' => '0',
            'quarterly_promo_label' => 'Promo Lanzamiento 3 Meses',
            'guarantee_days' => '7',

            'tools_public_url' => $defaultToolsUrl,
            'whatsapp_phone' => (string) ($toolsCfg['whatsapp_phone'] ?? '5491100000000'),
            'support_email' => (string) ($toolsCfg['support_email'] ?? 'soporte@pizzalog.net'),
        ];

        try {
            $stmt = $pdo->prepare('SELECT setting_key, setting_value FROM tools_billing_settings WHERE environment = ?');
            $stmt->execute([$env]);
            $rows = $stmt->fetchAll(\PDO::FETCH_ASSOC);
            foreach ($rows as $row) {
                $k = (string) ($row['setting_key'] ?? '');
                if ($k !== '' && array_key_exists($k, $defaults) && $row['setting_value'] !== null) {
                    $defaults[$k] = (string) $row['setting_value'];
                }
            }
        } catch (\Throwable $e) {
            // Si aún no se ejecutó la Migración 037, devolver defaults seguros sin lanzar HTTP 500
        }

        foreach (['monthly', 'yearly', 'quarterly'] as $cycle) {
            $idKey = "mercadopago_{$cycle}_plan_id";
            $urlKey = "mercadopago_{$cycle}_url";
            if ($defaults[$idKey] === '' && $defaults[$urlKey] !== '') {
                $defaults[$idKey] = self::extractMercadoPagoPlanId($defaults[$urlKey]);
            }
            if ($defaults[$urlKey] === '' && $defaults[$idKey] !== '') {
                $defaults[$urlKey] = 'https://www.mercadopago.com.ar/subscriptions/checkout?preapproval_plan_id='
                    . rawurlencode($defaults[$idKey]);
            }
        }

        return $defaults;
    }

    /**
     * Construye el mapa estricto de IDs de precio/plan permitidos en el entorno actual -> ciclo ('monthly' | 'yearly' | 'quarterly').
     *
     * @return array<string, string>
     */
    public static function getAllowedPriceMap(array $settings, string $provider): array
    {
        $map = [];
        if ($provider === 'paddle') {
            $m = trim((string) ($settings['paddle_monthly_price_id'] ?? ''));
            if ($m !== '') {
                $map[$m] = 'monthly';
            }
            if (($settings['yearly_plan_enabled'] ?? '0') === '1') {
                $y = trim((string) ($settings['paddle_yearly_price_id'] ?? ''));
                if ($y !== '') {
                    $map[$y] = 'yearly';
                }
            }
            if (($settings['quarterly_promo_enabled'] ?? '0') === '1') {
                $q = trim((string) ($settings['paddle_quarterly_price_id'] ?? ''));
                if ($q !== '') {
                    $map[$q] = 'quarterly';
                }
            }
            return $map;
        }

        $m = trim((string) ($settings['mercadopago_monthly_plan_id'] ?? ''));
        if ($m !== '') {
            $map[$m] = 'monthly';
        }
        if (($settings['yearly_plan_enabled'] ?? '0') === '1') {
            $y = trim((string) ($settings['mercadopago_yearly_plan_id'] ?? ''));
            if ($y !== '') {
                $map[$y] = 'yearly';
            }
        }
        if (($settings['quarterly_promo_enabled'] ?? '0') === '1') {
            $q = trim((string) ($settings['mercadopago_quarterly_plan_id'] ?? ''));
            if ($q !== '') {
                $map[$q] = 'quarterly';
            }
        }
        return $map;
    }

    public static function defaultPeriodEndForCycle(string $cycle): string
    {
        return match ($cycle) {
            'yearly' => date('Y-m-d H:i:s', strtotime('+1 year +2 days')),
            'quarterly' => date('Y-m-d H:i:s', strtotime('+3 months +2 days')),
            default => date('Y-m-d H:i:s', strtotime('+1 month +2 days')),
        };
    }

    public static function isPublicHttpsUrlValidForEnv(string $url, string $env): bool
    {
        $trimmed = trim($url);
        if ($trimmed === '' || !filter_var($trimmed, FILTER_VALIDATE_URL)) {
            return false;
        }
        $scheme = strtolower((string) parse_url($trimmed, PHP_URL_SCHEME));
        $host = strtolower((string) parse_url($trimmed, PHP_URL_HOST));
        if ($env === 'production') {
            if ($scheme !== 'https') {
                return false;
            }
            if (
                $host === 'localhost'
                || $host === '127.0.0.1'
                || str_contains($host, 'staging')
                || str_ends_with($host, '.test')
                || str_ends_with($host, '.local')
            ) {
                return false;
            }
            return true;
        }
        return $scheme === 'https' || ($scheme === 'http' && in_array($host, ['localhost', '127.0.0.1'], true));
    }

    /**
     * Calcula en servidor `checkout_ready` por proveedor y ciclo, diferenciando `config_loaded` vs `external_validated`.
     */
    public static function computeProviderReadiness(array $settings, array $secrets, string $env): array
    {
        $clientToken = trim((string) ($settings['paddle_client_token'] ?? ''));
        $priceId = trim((string) ($settings['paddle_monthly_price_id'] ?? ''));
        $directLink = trim((string) ($settings['paddle_monthly_checkout_url'] ?? ''));
        $checkoutMode = ($settings['paddle_checkout_mode'] ?? 'overlay') === 'payment_link' ? 'payment_link' : 'overlay';

        $paddleTokenValid = $env === 'production'
            ? (str_starts_with($clientToken, 'live_') && strlen($clientToken) >= 12)
            : (str_starts_with($clientToken, 'test_') && strlen($clientToken) >= 12);
        $paddleLinkValid = $directLink !== '' && self::isPublicHttpsUrlValidForEnv($directLink, $env);
        $paddlePriceValid = (bool) preg_match('/^pri_[a-z0-9]{8,}$/i', $priceId);
        $paddleEntryValid = $checkoutMode === 'payment_link' ? ($paddleLinkValid && $paddlePriceValid) : ($paddleTokenValid && $paddlePriceValid);

        $paddleSecretsOk = $secrets['paddle_webhook_secret'] !== ''
            && $secrets['paddle_api_key'] !== ''
            && $secrets['paddle_secret_env_valid'] === true;

        $paddleConfigLoaded = $paddleEntryValid && $paddleSecretsOk;
        $paddleCheckoutReady = ($settings['paddle_enabled'] === '1') && $paddleConfigLoaded;

        $mpUrl = trim((string) ($settings['mercadopago_monthly_url'] ?? ''));
        $mpPlanId = trim((string) ($settings['mercadopago_monthly_plan_id'] ?? ''));
        $mpPriceArs = is_numeric($settings['mercadopago_monthly_price_ars'] ?? null)
            ? (float) $settings['mercadopago_monthly_price_ars']
            : 0.0;

        $mpUrlHost = strtolower((string) parse_url($mpUrl, PHP_URL_HOST));
        $mpUrlValid = self::isPublicHttpsUrlValidForEnv($mpUrl, $env)
            && (str_contains($mpUrlHost, 'mercadopago.') || str_contains($mpUrlHost, 'mercadolibre.'))
            && (bool) preg_match('/^[a-zA-Z0-9_-]{8,64}$/', $mpPlanId);
        $mpSecretsOk = $secrets['mercadopago_access_token'] !== ''
            && $secrets['mercadopago_webhook_secret'] !== ''
            && $secrets['mp_secret_env_valid'] === true;

        $mpConfigLoaded = $mpUrlValid && ($mpPriceArs > 0) && $mpSecretsOk;
        $mpCheckoutReady = ($settings['mercadopago_enabled'] === '1') && $mpConfigLoaded;

        return [
            'paddle_token_valid' => $paddleModeTokenOk = ($checkoutMode === 'payment_link' ? $paddleLinkValid : $paddleTokenValid),
            'paddle_price_valid' => $paddlePriceValid,
            'paddle_secrets_configured' => $paddleSecretsOk,
            'paddle_config_loaded' => $paddleConfigLoaded,
            'paddle_external_validated' => trim((string) ($settings['paddle_external_validated_at'] ?? '')) !== '',
            'paddle_checkout_ready' => $paddleCheckoutReady,

            'mercadopago_url_valid' => $mpUrlValid,
            'mercadopago_price_valid' => $mpPriceArs > 0,
            'mercadopago_secrets_configured' => $mpSecretsOk,
            'mercadopago_config_loaded' => $mpConfigLoaded,
            'mercadopago_external_validated' => trim((string) ($settings['mercadopago_external_validated_at'] ?? '')) !== '',
            'mercadopago_checkout_ready' => $mpCheckoutReady,
        ];
    }

    /**
     * GET /billing/checkout-config
     * Expone únicamente `checkout_ready` calculado en servidor y los planes habilitados por el administrador (jamás secretos ni URLs de fallback).
     */
    public function checkoutConfig(Request $req): void
    {
        $pdo = Database::pdo();
        $env = self::resolveServerEnvironment(null, $pdo);
        $settings = self::getBillingSettings($pdo, $env);
        $secrets = self::getPrivateSecrets($env, $pdo);
        $readiness = self::computeProviderReadiness($settings, $secrets, $env);

        $monthlyUsd = is_numeric($settings['paddle_monthly_price_usd'] ?? null) && (float) $settings['paddle_monthly_price_usd'] > 0
            ? number_format((float) $settings['paddle_monthly_price_usd'], 2, '.', '')
            : self::DEFAULT_MONTHLY_PRICE_USD;
        $yearlyUsd = (($settings['yearly_plan_enabled'] ?? '0') === '1' && is_numeric($settings['paddle_yearly_price_usd'] ?? null) && (float) $settings['paddle_yearly_price_usd'] > 0 && trim($settings['paddle_yearly_price_id']) !== '')
            ? number_format((float) $settings['paddle_yearly_price_usd'], 2, '.', '')
            : null;
        $quarterlyUsd = (($settings['quarterly_promo_enabled'] ?? '0') === '1' && is_numeric($settings['paddle_quarterly_price_usd'] ?? null) && (float) $settings['paddle_quarterly_price_usd'] > 0 && trim($settings['paddle_quarterly_price_id']) !== '')
            ? number_format((float) $settings['paddle_quarterly_price_usd'], 2, '.', '')
            : null;

        $mpMonthlyArs = is_numeric($settings['mercadopago_monthly_price_ars'] ?? null) && (float) $settings['mercadopago_monthly_price_ars'] > 0
            ? round((float) $settings['mercadopago_monthly_price_ars'], 2)
            : null;
        $mpYearlyArs = (($settings['yearly_plan_enabled'] ?? '0') === '1' && is_numeric($settings['mercadopago_yearly_price_ars'] ?? null) && (float) $settings['mercadopago_yearly_price_ars'] > 0 && trim($settings['mercadopago_yearly_plan_id']) !== '')
            ? round((float) $settings['mercadopago_yearly_price_ars'], 2)
            : null;
        $mpQuarterlyArs = (($settings['quarterly_promo_enabled'] ?? '0') === '1' && is_numeric($settings['mercadopago_quarterly_price_ars'] ?? null) && (float) $settings['mercadopago_quarterly_price_ars'] > 0 && trim($settings['mercadopago_quarterly_plan_id']) !== '')
            ? round((float) $settings['mercadopago_quarterly_price_ars'], 2)
            : null;

        Response::ok([
            'environment' => $env,
            'is_sandbox_mode' => $env === 'staging',
            'product_name' => 'Pizzalog Tools Monthly',
            'yearly_enabled' => ($settings['yearly_plan_enabled'] ?? '0') === '1' && ($yearlyUsd !== null || $mpYearlyArs !== null),
            'quarterly_enabled' => ($settings['quarterly_promo_enabled'] ?? '0') === '1' && ($quarterlyUsd !== null || $mpQuarterlyArs !== null),
            'quarterly_label' => trim((string) ($settings['quarterly_promo_label'] ?? 'Promo 3 Meses')) ?: 'Promo 3 Meses',
            'guarantee_days' => max(0, (int) ($settings['guarantee_days'] ?? 7)),
            'paddle' => [
                'checkout_ready' => $readiness['paddle_checkout_ready'],
                'checkout_mode' => ($settings['paddle_checkout_mode'] ?? 'overlay') === 'payment_link' ? 'payment_link' : 'overlay',
                'paddle_environment' => $env === 'staging' ? 'sandbox' : 'production',
                'currency' => 'USD',
                'monthly_price' => $monthlyUsd,
                'yearly_price' => $yearlyUsd,
                'quarterly_price' => $quarterlyUsd,
            ],
            'mercadopago' => [
                'checkout_ready' => $readiness['mercadopago_checkout_ready'],
                'currency' => 'ARS',
                'monthly_price' => $mpMonthlyArs,
                'yearly_price' => $mpYearlyArs,
                'quarterly_price' => $mpQuarterlyArs,
            ],
            'support' => [
                'whatsapp_phone' => $settings['whatsapp_phone'],
                'support_email' => $settings['support_email'],
            ],
        ]);
    }

    /**
     * POST /billing/checkout-session
     * Valida email obligatorio y registra `checkout_session_id` interno antes de abrir Paddle o Mercado Pago.
     */
    public function createCheckoutSession(Request $req): void
    {
        $pdo = Database::pdo();
        $env = self::resolveServerEnvironment(null, $pdo);
        $provider = strtolower(trim((string) $req->input('provider', '')));
        $cycle = strtolower(trim((string) $req->input('cycle', 'monthly')));
        $email = strtolower(trim((string) $req->input('email', '')));

        if (!in_array($provider, ['paddle', 'mercadopago'], true)) {
            Response::error('Proveedor de pago inválido', 422);
        }
        if (!in_array($cycle, ['monthly', 'yearly', 'quarterly'], true)) {
            Response::error('Ciclo de facturación inválido', 422);
        }
        if ($email === '' || strlen($email) > 190 || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            Response::error('Ingresá un email válido antes de continuar al pago', 422);
        }

        $settings = self::getBillingSettings($pdo, $env);
        $secrets = self::getPrivateSecrets($env, $pdo);
        $readiness = self::computeProviderReadiness($settings, $secrets, $env);

        if ($cycle === 'yearly' && ($settings['yearly_plan_enabled'] ?? '0') !== '1') {
            Response::error('El plan anual no está habilitado actualmente', 422);
        }
        if ($cycle === 'quarterly' && ($settings['quarterly_promo_enabled'] ?? '0') !== '1') {
            Response::error('La promoción trimestral no está habilitada actualmente', 422);
        }

        if ($provider === 'paddle' && !$readiness['paddle_checkout_ready']) {
            Response::error('El checkout internacional no está disponible en este momento', 503);
        }
        if ($provider === 'mercadopago' && !$readiness['mercadopago_checkout_ready']) {
            Response::error('El checkout para Argentina no está disponible en este momento', 503);
        }

        $sessionId = 'chk_' . bin2hex(random_bytes(16));
        $expiresAt = date('Y-m-d H:i:s', time() + 7200);

        if ($provider === 'paddle') {
            $priceId = trim((string) ($settings["paddle_{$cycle}_price_id"] ?? ''));
            $directUrl = trim((string) ($settings["paddle_{$cycle}_checkout_url"] ?? ''));
            if ($priceId === '') {
                Response::error('El ciclo seleccionado no tiene Price ID configurado en Paddle', 503);
            }

            $pdo->prepare(
                'INSERT INTO tools_checkout_sessions
                    (session_id, environment, provider, expected_email, price_or_plan_id, status, expires_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)'
            )->execute([$sessionId, $env, 'paddle', $email, $priceId, 'created', $expiresAt]);

            $mode = ($settings['paddle_checkout_mode'] ?? 'overlay') === 'payment_link' && $directUrl !== ''
                ? 'payment_link'
                : 'overlay';

            if ($mode === 'payment_link') {
                $sep = str_contains($directUrl, '?') ? '&' : '?';
                $targetUrl = $directUrl . $sep . 'customer_email=' . rawurlencode($email);
                Response::ok([
                    'checkout_session_id' => $sessionId,
                    'environment' => $env,
                    'paddle_environment' => $env === 'staging' ? 'sandbox' : 'production',
                    'provider' => 'paddle',
                    'checkout_mode' => 'payment_link',
                    'checkout_url' => $targetUrl,
                    'expected_email' => $email,
                ]);
            }

            Response::ok([
                'checkout_session_id' => $sessionId,
                'environment' => $env,
                'paddle_environment' => $env === 'staging' ? 'sandbox' : 'production',
                'provider' => 'paddle',
                'checkout_mode' => 'overlay',
                'client_token' => trim($settings['paddle_client_token']),
                'price_id' => $priceId,
                'expected_email' => $email,
            ]);
        }

        $mpPlanId = trim((string) ($settings["mercadopago_{$cycle}_plan_id"] ?? ''));
        $baseMpUrl = trim((string) ($settings["mercadopago_{$cycle}_url"] ?? ''));
        if ($mpPlanId === '' || $baseMpUrl === '') {
            Response::error('El ciclo seleccionado no está configurado en Mercado Pago', 503);
        }

        $pdo->prepare(
            'INSERT INTO tools_checkout_sessions
                (session_id, environment, provider, expected_email, price_or_plan_id, status, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)'
        )->execute([$sessionId, $env, 'mercadopago', $email, $mpPlanId, 'created', $expiresAt]);

        $sep = str_contains($baseMpUrl, '?') ? '&' : '?';
        $mpCheckoutUrl = $baseMpUrl . $sep . 'external_reference=' . rawurlencode($sessionId);

        Response::ok([
            'checkout_session_id' => $sessionId,
            'environment' => $env,
            'provider' => 'mercadopago',
            'checkout_url' => $mpCheckoutUrl,
            'expected_email' => $email,
        ]);
    }

    public static function verifyPaddleSignature(
        string $rawBody,
        string $signatureHeader,
        string $secret,
        int $toleranceSec = self::SIGNATURE_TOLERANCE_SEC,
        ?int $nowTs = null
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

        $now = $nowTs ?? time();
        if ($toleranceSec > 0 && abs($now - (int) $ts) > $toleranceSec) {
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

    public static function verifyMercadoPagoSignature(
        string $dataId,
        string $requestId,
        string $signatureHeader,
        string $secret,
        int $toleranceSec = self::SIGNATURE_TOLERANCE_SEC,
        ?int $nowTs = null
    ): bool {
        $secret = trim($secret);
        $signatureHeader = trim($signatureHeader);
        $requestId = trim($requestId);
        if ($secret === '' || $signatureHeader === '' || $requestId === '') {
            return false;
        }

        $ts = null;
        $v1 = null;
        foreach (explode(',', $signatureHeader) as $part) {
            $kv = explode('=', trim($part), 2);
            if (count($kv) !== 2) {
                continue;
            }
            $key = trim($kv[0]);
            $val = trim($kv[1]);
            if ($key === 'ts') {
                $ts = $val;
            } elseif ($key === 'v1') {
                $v1 = $val;
            }
        }

        if ($ts === null || !ctype_digit($ts) || $v1 === null || $v1 === '') {
            return false;
        }

        $tsInt = (int) $ts;
        $tsSec = strlen($ts) >= 13 ? intdiv($tsInt, 1000) : $tsInt;
        $now = $nowTs ?? time();
        if ($toleranceSec > 0 && abs($now - $tsSec) > $toleranceSec) {
            return false;
        }

        $manifest = '';
        if ($dataId !== '') {
            $manifest .= 'id:' . strtolower($dataId) . ';';
        }
        $manifest .= 'request-id:' . $requestId . ';';
        $manifest .= 'ts:' . $ts . ';';

        $computed = hash_hmac('sha256', $manifest, $secret);
        return hash_equals($computed, $v1);
    }

    public static function claimWebhookEvent(
        \PDO $pdo,
        string $env,
        string $provider,
        string $eventId,
        string $eventType,
        ?string $occurredAt
    ): bool {
        try {
            $stmt = $pdo->prepare(
                "INSERT INTO billing_webhook_events
                    (environment, provider, event_id, event_type, occurred_at, processing_status)
                 VALUES (?, ?, ?, ?, ?, 'received')"
            );
            $stmt->execute([$env, $provider, $eventId, $eventType, $occurredAt]);
            return true;
        } catch (\PDOException $e) {
            return false;
        }
    }

    public static function finalizeWebhookEvent(
        \PDO $pdo,
        string $env,
        string $provider,
        string $eventId,
        string $processingStatus,
        ?string $reason,
        array $minimalMeta = []
    ): void {
        $driver = (string) $pdo->getAttribute(\PDO::ATTR_DRIVER_NAME);
        $nowExpr = $driver === 'sqlite' ? "datetime('now')" : 'NOW()';
        $metaJson = !empty($minimalMeta)
            ? (string) json_encode($minimalMeta, JSON_UNESCAPED_UNICODE)
            : null;
        $stmt = $pdo->prepare(
            "UPDATE billing_webhook_events
                SET processing_status = ?, status_reason = ?, minimal_meta_json = ?, processed_at = {$nowExpr}
              WHERE environment = ? AND provider = ? AND event_id = ?"
        );
        $stmt->execute([$processingStatus, $reason, $metaJson, $env, $provider, $eventId]);
    }

    public static function markExternalValidation(\PDO $pdo, string $env, string $provider): void
    {
        $key = $provider === 'paddle' ? 'paddle_external_validated_at' : 'mercadopago_external_validated_at';
        $val = date('Y-m-d H:i:s');
        $driver = (string) $pdo->getAttribute(\PDO::ATTR_DRIVER_NAME);
        if ($driver === 'sqlite') {
            $pdo->prepare(
                "INSERT INTO tools_billing_settings (environment, setting_key, setting_value, updated_at)
                 VALUES (?, ?, ?, datetime('now'))
                 ON CONFLICT(environment, setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')"
            )->execute([$env, $key, $val]);
        } else {
            $pdo->prepare(
                'INSERT INTO tools_billing_settings (environment, setting_key, setting_value)
                 VALUES (?, ?, ?)
                 ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)'
            )->execute([$env, $key, $val]);
        }
    }

    /**
     * @return string[]
     */
    public static function extractPaddlePriceIds(array $data): array
    {
        $items = is_array($data['items'] ?? null) ? $data['items'] : [];
        $ids = [];
        foreach ($items as $item) {
            if (!is_array($item)) {
                continue;
            }
            $priceObj = is_array($item['price'] ?? null) ? $item['price'] : [];
            $pid = trim((string) ($priceObj['id'] ?? ($item['price_id'] ?? '')));
            if ($pid !== '') {
                $ids[] = $pid;
            }
        }
        return array_values(array_unique($ids));
    }

    public static function fetchPaddleAuthoritativeCustomer(
        string $customerId,
        string $transactionId,
        string $env,
        string $apiKey
    ): array {
        $apiKey = trim($apiKey);
        if ($apiKey === '' || !function_exists('curl_init')) {
            return ['email' => '', 'name' => ''];
        }
        $base = $env === 'staging' ? 'https://sandbox-api.paddle.com' : 'https://api.paddle.com';

        if ($customerId !== '') {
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
            if ($raw && $code >= 200 && $code < 300) {
                $decoded = json_decode((string) $raw, true);
                $cust = is_array($decoded['data'] ?? null) ? $decoded['data'] : [];
                $email = strtolower(trim((string) ($cust['email'] ?? '')));
                if ($email !== '' && filter_var($email, FILTER_VALIDATE_EMAIL)) {
                    return [
                        'email' => $email,
                        'name' => trim((string) ($cust['name'] ?? '')),
                    ];
                }
            }
        }

        if ($transactionId !== '') {
            $ch = curl_init("{$base}/transactions/" . rawurlencode($transactionId) . '?include=customer');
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
            if ($raw && $code >= 200 && $code < 300) {
                $decoded = json_decode((string) $raw, true);
                $txData = is_array($decoded['data'] ?? null) ? $decoded['data'] : [];
                $cust = is_array($txData['customer'] ?? null) ? $txData['customer'] : [];
                $email = strtolower(trim((string) ($cust['email'] ?? '')));
                if ($email !== '' && filter_var($email, FILTER_VALIDATE_EMAIL)) {
                    return [
                        'email' => $email,
                        'name' => trim((string) ($cust['name'] ?? '')),
                    ];
                }
            }
        }

        return ['email' => '', 'name' => ''];
    }

    public static function fetchMercadoPagoAuthoritativeResource(
        string $type,
        string $dataId,
        string $accessToken
    ): ?array {
        $accessToken = trim($accessToken);
        $dataId = trim($dataId);
        if ($accessToken === '' || $dataId === '' || !function_exists('curl_init')) {
            return null;
        }

        $isPreapproval = in_array($type, ['subscription_preapproval', 'preapproval'], true);
        $isAuthPayment = ($type === 'subscription_authorized_payment');

        $url = $isPreapproval
            ? 'https://api.mercadopago.com/preapproval/' . rawurlencode($dataId)
            : ($isAuthPayment
                ? 'https://api.mercadopago.com/authorized_payments/' . rawurlencode($dataId)
                : 'https://api.mercadopago.com/v1/payments/' . rawurlencode($dataId));

        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER => [
                "Authorization: Bearer {$accessToken}",
                'Accept: application/json',
            ],
            CURLOPT_TIMEOUT => 15,
        ]);
        $raw = curl_exec($ch);
        $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);

        if (!$raw || $code < 200 || $code >= 300) {
            return null;
        }
        $decoded = json_decode((string) $raw, true);
        if (!is_array($decoded)) {
            return null;
        }

        if (!$isPreapproval && !empty($decoded['preapproval_id'])) {
            $parentSub = self::fetchMercadoPagoAuthoritativeResource('preapproval', (string) $decoded['preapproval_id'], $accessToken);
            if (is_array($parentSub)) {
                $decoded['_parent_preapproval'] = $parentSub;
            }
        }

        return $decoded;
    }

    public static function processVerifiedPaddleEvent(
        \PDO $pdo,
        string $env,
        array $payload,
        array $settings,
        array $secrets,
        ?callable $customerFetcher = null,
        bool $sendEmail = true
    ): array {
        $eventId = trim((string) ($payload['event_id'] ?? ''));
        $eventType = trim((string) ($payload['event_type'] ?? ''));
        $data = is_array($payload['data'] ?? null) ? $payload['data'] : [];

        if ($eventId === '' || $eventType === '') {
            return ['http_code' => 400, 'status' => 'invalid_event'];
        }

        $occurredRaw = trim((string) ($payload['occurred_at'] ?? ''));
        $occurredTs = $occurredRaw !== '' ? strtotime($occurredRaw) : false;
        $occurredAt = $occurredTs !== false ? date('Y-m-d H:i:s', $occurredTs) : date('Y-m-d H:i:s');

        if (!self::claimWebhookEvent($pdo, $env, 'paddle', $eventId, $eventType, $occurredAt)) {
            return ['http_code' => 200, 'status' => 'already_processed'];
        }

        $allowedMap = self::getAllowedPriceMap($settings, 'paddle');
        $extractedPriceIds = self::extractPaddlePriceIds($data);
        $customerId = trim((string) ($data['customer_id'] ?? ''));
        $txnId = str_starts_with($eventType, 'transaction.') ? trim((string) ($data['id'] ?? '')) : trim((string) ($data['transaction_id'] ?? ''));
        $subId = trim((string) ($data['subscription_id'] ?? ''));
        if ($subId === '' && str_starts_with($eventType, 'subscription.')) {
            $subId = trim((string) ($data['id'] ?? ''));
        }
        if ($subId === '') {
            $subId = $txnId;
        }

        $isRefundEvent = ($eventType === 'transaction.refunded')
            || (
                str_starts_with($eventType, 'adjustment.')
                && in_array(strtolower((string) ($data['action'] ?? '')), ['refund', 'chargeback'], true)
                && strtolower((string) ($data['status'] ?? '')) === 'approved'
            );

        $existingSub = null;
        if ($subId !== '') {
            $subStmt = $pdo->prepare(
                'SELECT * FROM tools_subscriptions WHERE environment = ? AND provider = ? AND provider_subscription_id = ? LIMIT 1'
            );
            $subStmt->execute([$env, 'paddle', $subId]);
            $existingSub = $subStmt->fetch(\PDO::FETCH_ASSOC) ?: null;
        }

        // P0.3: Aceptar exclusivamente exactamente 1 Price ID habilitado en el mapa del entorno actual (sin fallbacks por texto)
        $matchedPriceIds = array_values(array_intersect($extractedPriceIds, array_keys($allowedMap)));
        $hasUnrecognizedItems = count($extractedPriceIds) !== count($matchedPriceIds);
        $matchedPriceId = count($matchedPriceIds) === 1 ? $matchedPriceIds[0] : '';
        $matchedCycle = $matchedPriceId !== '' ? $allowedMap[$matchedPriceId] : 'monthly';

        if (!$isRefundEvent) {
            if ($matchedPriceId === '' || $hasUnrecognizedItems) {
                self::finalizeWebhookEvent($pdo, $env, 'paddle', $eventId, 'ignored_unrecognized_price', 'price_id_not_configured', [
                    'extracted_price_ids' => $extractedPriceIds,
                    'subscription_id' => $subId,
                ]);
                return ['http_code' => 200, 'status' => 'ignored_unrecognized_price'];
            }
        } elseif (!$existingSub && ($matchedPriceId === '' || $hasUnrecognizedItems)) {
            self::finalizeWebhookEvent($pdo, $env, 'paddle', $eventId, 'ignored_unrecognized_price', 'refund_for_untracked_subscription', [
                'subscription_id' => $subId,
            ]);
            return ['http_code' => 200, 'status' => 'ignored_unrecognized_price'];
        }

        if ($existingSub && !empty($existingSub['last_event_occurred_at'])) {
            if (strtotime($occurredAt) < strtotime((string) $existingSub['last_event_occurred_at'])) {
                self::finalizeWebhookEvent($pdo, $env, 'paddle', $eventId, 'ignored_stale_event', 'older_than_last_applied_event', [
                    'occurred_at' => $occurredAt,
                    'last_event_occurred_at' => $existingSub['last_event_occurred_at'],
                    'subscription_id' => $subId,
                ]);
                return ['http_code' => 200, 'status' => 'ignored_stale_event'];
            }
        }

        $statusRaw = strtolower((string) ($data['status'] ?? 'active'));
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
        if ($isRefundEvent) {
            $action = 'refund';
        } elseif (in_array($eventType, $cancelEvents, true) || in_array($statusRaw, ['canceled', 'cancelled', 'paused'], true)) {
            $action = 'cancel';
        } elseif ($eventType === 'subscription.past_due' || $statusRaw === 'past_due') {
            $action = 'past_due';
        } elseif (in_array($eventType, $activateEvents, true) && in_array($statusRaw, ['active', 'trialing', 'completed', 'paid', 'billed'], true)) {
            $action = 'provision_or_renew';
        }

        if ($action === 'ignore') {
            self::finalizeWebhookEvent($pdo, $env, 'paddle', $eventId, 'ignored', 'unhandled_event_type', [
                'subscription_id' => $subId,
            ]);
            return ['http_code' => 200, 'status' => 'ignored'];
        }

        $fetcher = $customerFetcher ?? [self::class, 'fetchPaddleAuthoritativeCustomer'];
        $verifiedCustomer = $fetcher($customerId, $txnId, $env, $secrets['paddle_api_key'] ?? '');
        $verifiedEmail = strtolower(trim((string) ($verifiedCustomer['email'] ?? '')));
        $verifiedName = trim((string) ($verifiedCustomer['name'] ?? '')) ?: 'Cliente Pizzalog';

        if ($action === 'provision_or_renew') {
            if ($verifiedEmail === '' || !filter_var($verifiedEmail, FILTER_VALIDATE_EMAIL)) {
                self::finalizeWebhookEvent($pdo, $env, 'paddle', $eventId, 'needs_review', 'unverified_buyer_identity', [
                    'customer_id' => $customerId,
                    'subscription_id' => $subId,
                ]);
                return ['http_code' => 200, 'status' => 'needs_review'];
            }

            $customData = is_array($data['custom_data'] ?? null) ? $data['custom_data'] : [];
            $checkoutSessionId = trim((string) ($customData['checkout_session_id'] ?? ''));
            if ($checkoutSessionId !== '') {
                $pdo->prepare(
                    'UPDATE tools_checkout_sessions
                        SET status = ?, provider_transaction_id = ?, verified_email = ?
                      WHERE session_id = ? AND environment = ?'
                )->execute(['completed', $txnId ?: $subId, $verifiedEmail, $checkoutSessionId, $env]);
            }

            $periodEndRaw = $data['current_billing_period']['ends_at']
                ?? $data['next_billed_at']
                ?? $data['billing_period']['ends_at']
                ?? null;
            $periodEnd = ($periodEndRaw && strtotime((string) $periodEndRaw) !== false)
                ? date('Y-m-d H:i:s', strtotime((string) $periodEndRaw))
                : self::defaultPeriodEndForCycle($matchedCycle);

            $prov = self::provisionOrRenewToolsAccount([
                'environment' => $env,
                'provider' => 'paddle',
                'provider_subscription_id' => $subId,
                'provider_customer_id' => $customerId ?: null,
                'provider_price_or_plan_id' => $matchedPriceId,
                'email' => $verifiedEmail,
                'name' => $verifiedName,
                'plan' => $matchedCycle,
                'status' => 'active',
                'period_end' => $periodEnd,
                'occurred_at' => $occurredAt,
                'event_id' => $eventId,
            ], $pdo, $sendEmail);

            self::markExternalValidation($pdo, $env, 'paddle');
            self::finalizeWebhookEvent($pdo, $env, 'paddle', $eventId, 'processed', 'provisioned_or_renewed', [
                'account_id' => $prov['account_id'],
                'subscription_id' => $subId,
                'price_id' => $matchedPriceId,
                'plan' => $matchedCycle,
                'period_end' => $periodEnd,
                'email_hash' => substr(hash('sha256', $verifiedEmail), 0, 12),
            ]);

            return [
                'http_code' => 200,
                'status' => 'processed',
                'action' => 'provision_or_renew',
                'plan' => $matchedCycle,
                'account_id' => $prov['account_id'],
                'is_new' => $prov['is_new'],
                'activation_sent' => $prov['activation_sent'],
            ];
        }

        if (!$existingSub) {
            self::finalizeWebhookEvent($pdo, $env, 'paddle', $eventId, 'needs_review', 'lifecycle_event_without_local_subscription', [
                'action' => $action,
                'subscription_id' => $subId,
            ]);
            return ['http_code' => 200, 'status' => 'needs_review'];
        }

        $periodEndRaw = $data['current_billing_period']['ends_at']
            ?? $data['scheduled_change']['effective_at']
            ?? $existingSub['current_period_end']
            ?? null;
        $effectiveEnd = ($periodEndRaw && strtotime((string) $periodEndRaw) !== false)
            ? date('Y-m-d H:i:s', strtotime((string) $periodEndRaw))
            : (string) ($existingSub['current_period_end'] ?? date('Y-m-d H:i:s'));

        self::applySubscriptionLifecycleTransition(
            $pdo,
            (int) $existingSub['id'],
            (int) $existingSub['tools_account_id'],
            $action,
            $effectiveEnd,
            $occurredAt,
            $eventId
        );

        self::finalizeWebhookEvent($pdo, $env, 'paddle', $eventId, 'processed', "lifecycle_{$action}", [
            'account_id' => (int) $existingSub['tools_account_id'],
            'subscription_id' => $subId,
            'action' => $action,
            'effective_end' => $effectiveEnd,
        ]);

        return ['http_code' => 200, 'status' => 'processed', 'action' => $action];
    }

    public static function processVerifiedMercadoPagoEvent(
        \PDO $pdo,
        string $env,
        array $payload,
        string $type,
        string $dataId,
        array $settings,
        array $secrets,
        ?callable $mpFetcher = null,
        bool $sendEmail = true
    ): array {
        if ($dataId === '') {
            return ['http_code' => 400, 'status' => 'missing_data_id'];
        }

        $actionSlug = trim((string) ($payload['action'] ?? ($type ?: 'notification')));
        $rawEventId = trim((string) ($payload['id'] ?? ''));
        $eventId = $rawEventId !== '' ? "mp_{$rawEventId}" : "mp_{$type}_{$dataId}_{$actionSlug}";

        $occurredRaw = trim((string) ($payload['date_created'] ?? ''));
        $occurredTs = $occurredRaw !== '' ? strtotime($occurredRaw) : false;
        $occurredAt = $occurredTs !== false ? date('Y-m-d H:i:s', $occurredTs) : date('Y-m-d H:i:s');

        if (!self::claimWebhookEvent($pdo, $env, 'mercadopago', $eventId, $type ?: 'notification', $occurredAt)) {
            return ['http_code' => 200, 'status' => 'already_processed'];
        }

        $fetcher = $mpFetcher ?? [self::class, 'fetchMercadoPagoAuthoritativeResource'];
        $mpResource = $fetcher($type ?: 'subscription_preapproval', $dataId, $secrets['mercadopago_access_token'] ?? '');
        if (!is_array($mpResource)) {
            self::finalizeWebhookEvent($pdo, $env, 'mercadopago', $eventId, 'needs_review', 'mp_api_lookup_failed', [
                'data_id' => $dataId,
                'type' => $type,
            ]);
            return ['http_code' => 200, 'status' => 'needs_review'];
        }

        $subObj = is_array($mpResource['_parent_preapproval'] ?? null) ? $mpResource['_parent_preapproval'] : $mpResource;
        $incomingPlanId = trim((string) ($subObj['preapproval_plan_id'] ?? ''));
        $allowedMpMap = self::getAllowedPriceMap($settings, 'mercadopago');
        $subId = trim((string) ($subObj['id'] ?? ($mpResource['preapproval_id'] ?? $dataId)));

        // P0.3: Aceptar únicamente un preapproval_plan_id habilitado en el entorno actual (sin fallbacks por reason, plan ni external_reference)
        if ($incomingPlanId === '' || !isset($allowedMpMap[$incomingPlanId])) {
            self::finalizeWebhookEvent($pdo, $env, 'mercadopago', $eventId, 'ignored_unrecognized_price', 'preapproval_plan_id_not_configured', [
                'incoming_plan_id' => $incomingPlanId,
                'subscription_id' => $subId,
            ]);
            return ['http_code' => 200, 'status' => 'ignored_unrecognized_price'];
        }
        $matchedCycle = $allowedMpMap[$incomingPlanId];

        $resUpdated = trim((string) ($mpResource['last_modified'] ?? ($mpResource['date_last_updated'] ?? '')));
        if ($occurredRaw === '' && $resUpdated !== '' && strtotime($resUpdated) !== false) {
            $occurredAt = date('Y-m-d H:i:s', strtotime($resUpdated));
        }

        $existingSub = null;
        if ($subId !== '') {
            $subStmt = $pdo->prepare(
                'SELECT * FROM tools_subscriptions WHERE environment = ? AND provider = ? AND provider_subscription_id = ? LIMIT 1'
            );
            $subStmt->execute([$env, 'mercadopago', $subId]);
            $existingSub = $subStmt->fetch(\PDO::FETCH_ASSOC) ?: null;
        }

        if ($existingSub && !empty($existingSub['last_event_occurred_at'])) {
            if (strtotime($occurredAt) < strtotime((string) $existingSub['last_event_occurred_at'])) {
                self::finalizeWebhookEvent($pdo, $env, 'mercadopago', $eventId, 'ignored_stale_event', 'older_than_last_applied_event', [
                    'occurred_at' => $occurredAt,
                    'last_event_occurred_at' => $existingSub['last_event_occurred_at'],
                    'subscription_id' => $subId,
                ]);
                return ['http_code' => 200, 'status' => 'ignored_stale_event'];
            }
        }

        $mpStatus = strtolower(trim((string) ($mpResource['status'] ?? ($subObj['status'] ?? ''))));
        $action = 'ignore';
        if (in_array($mpStatus, ['refunded', 'charged_back'], true)) {
            $action = 'refund';
        } elseif (in_array($mpStatus, ['cancelled', 'canceled', 'paused'], true)) {
            $action = 'cancel';
        } elseif (in_array($mpStatus, ['rejected', 'pending', 'in_mediation'], true)) {
            $action = 'past_due';
        } elseif (in_array($mpStatus, ['authorized', 'approved', 'active'], true)) {
            $action = 'provision_or_renew';
        }

        if ($action === 'ignore') {
            self::finalizeWebhookEvent($pdo, $env, 'mercadopago', $eventId, 'ignored', 'unhandled_mp_status', [
                'mp_status' => $mpStatus,
                'subscription_id' => $subId,
            ]);
            return ['http_code' => 200, 'status' => 'ignored'];
        }

        $verifiedEmail = strtolower(trim((string) (
            $subObj['payer_email']
            ?? $mpResource['payer_email']
            ?? $mpResource['payer']['email']
            ?? ''
        )));
        $verifiedName = trim((string) (
            $mpResource['payer']['first_name']
            ?? $subObj['payer_first_name']
            ?? 'Cliente Pizzalog'
        )) ?: 'Cliente Pizzalog';

        $nextPayRaw = $subObj['next_payment_date'] ?? ($subObj['auto_recurring']['end_date'] ?? null);
        $periodEnd = ($nextPayRaw && strtotime((string) $nextPayRaw) !== false)
            ? date('Y-m-d H:i:s', strtotime((string) $nextPayRaw . ' +2 days'))
            : self::defaultPeriodEndForCycle($matchedCycle);

        if ($action === 'provision_or_renew') {
            if ($verifiedEmail === '' || !filter_var($verifiedEmail, FILTER_VALIDATE_EMAIL)) {
                self::finalizeWebhookEvent($pdo, $env, 'mercadopago', $eventId, 'needs_review', 'unverified_mp_buyer_email', [
                    'subscription_id' => $subId,
                ]);
                return ['http_code' => 200, 'status' => 'needs_review'];
            }

            $extRef = trim((string) ($subObj['external_reference'] ?? ($mpResource['external_reference'] ?? '')));
            if ($extRef !== '' && str_starts_with($extRef, 'chk_')) {
                $pdo->prepare(
                    'UPDATE tools_checkout_sessions
                        SET status = ?, provider_transaction_id = ?, verified_email = ?
                      WHERE session_id = ? AND environment = ?'
                )->execute(['completed', $dataId, $verifiedEmail, $extRef, $env]);
            }

            $prov = self::provisionOrRenewToolsAccount([
                'environment' => $env,
                'provider' => 'mercadopago',
                'provider_subscription_id' => $subId,
                'provider_customer_id' => isset($subObj['payer_id']) ? (string) $subObj['payer_id'] : null,
                'provider_price_or_plan_id' => $incomingPlanId,
                'email' => $verifiedEmail,
                'name' => $verifiedName,
                'plan' => $matchedCycle,
                'status' => 'active',
                'period_end' => $periodEnd,
                'occurred_at' => $occurredAt,
                'event_id' => $eventId,
            ], $pdo, $sendEmail);

            self::markExternalValidation($pdo, $env, 'mercadopago');
            self::finalizeWebhookEvent($pdo, $env, 'mercadopago', $eventId, 'processed', 'provisioned_or_renewed', [
                'account_id' => $prov['account_id'],
                'subscription_id' => $subId,
                'plan_id' => $incomingPlanId,
                'plan' => $matchedCycle,
                'period_end' => $periodEnd,
                'email_hash' => substr(hash('sha256', $verifiedEmail), 0, 12),
            ]);

            return [
                'http_code' => 200,
                'status' => 'processed',
                'action' => 'provision_or_renew',
                'plan' => $matchedCycle,
                'account_id' => $prov['account_id'],
                'is_new' => $prov['is_new'],
                'activation_sent' => $prov['activation_sent'],
            ];
        }

        if (!$existingSub) {
            self::finalizeWebhookEvent($pdo, $env, 'mercadopago', $eventId, 'needs_review', 'lifecycle_event_without_local_subscription', [
                'action' => $action,
                'subscription_id' => $subId,
            ]);
            return ['http_code' => 200, 'status' => 'needs_review'];
        }

        $effectiveEnd = !empty($existingSub['current_period_end']) ? (string) $existingSub['current_period_end'] : $periodEnd;
        self::applySubscriptionLifecycleTransition(
            $pdo,
            (int) $existingSub['id'],
            (int) $existingSub['tools_account_id'],
            $action,
            $effectiveEnd,
            $occurredAt,
            $eventId
        );

        self::finalizeWebhookEvent($pdo, $env, 'mercadopago', $eventId, 'processed', "lifecycle_{$action}", [
            'account_id' => (int) $existingSub['tools_account_id'],
            'subscription_id' => $subId,
            'action' => $action,
        ]);

        return ['http_code' => 200, 'status' => 'processed', 'action' => $action];
    }

    public static function applySubscriptionLifecycleTransition(
        \PDO $pdo,
        int $subscriptionRowId,
        int $accountId,
        string $action,
        string $currentPeriodEnd,
        string $occurredAt,
        string $eventId
    ): void {
        if ($action === 'cancel') {
            $pdo->prepare(
                'UPDATE tools_subscriptions
                    SET status = ?, current_period_end = ?, last_event_occurred_at = ?, last_event_id = ?
                  WHERE id = ?'
            )->execute(['cancelled', $currentPeriodEnd, $occurredAt, $eventId, $subscriptionRowId]);

            $pdo->prepare(
                'UPDATE tools_accounts SET subscription_status = ?, expires_at = ? WHERE id = ?'
            )->execute(['cancelled', $currentPeriodEnd, $accountId]);
            return;
        }

        if ($action === 'past_due') {
            $graceTs = max(strtotime($currentPeriodEnd) ?: 0, strtotime('+' . self::PAST_DUE_GRACE_DAYS . ' days'));
            $graceUntil = date('Y-m-d H:i:s', $graceTs);

            $pdo->prepare(
                'UPDATE tools_subscriptions
                    SET status = ?, grace_until = ?, last_event_occurred_at = ?, last_event_id = ?
                  WHERE id = ?'
            )->execute(['past_due', $graceUntil, $occurredAt, $eventId, $subscriptionRowId]);

            $pdo->prepare(
                'UPDATE tools_accounts SET subscription_status = ?, expires_at = ? WHERE id = ?'
            )->execute(['past_due', $graceUntil, $accountId]);
            return;
        }

        if ($action === 'refund') {
            $now = date('Y-m-d H:i:s', time() - 1);
            $pdo->prepare(
                'UPDATE tools_subscriptions
                    SET status = ?, current_period_end = ?, grace_until = NULL, last_event_occurred_at = ?, last_event_id = ?
                  WHERE id = ?'
            )->execute(['refunded', $now, $occurredAt, $eventId, $subscriptionRowId]);

            $pdo->prepare(
                'UPDATE tools_accounts SET is_active = 0, subscription_status = ?, expires_at = ? WHERE id = ?'
            )->execute(['refunded', $now, $accountId]);
        }
    }

    public function paddle(Request $req): void
    {
        $pdo = Database::pdo();
        $env = self::resolveServerEnvironment(null, $pdo);
        $secrets = self::getPrivateSecrets($env, $pdo);
        $secret = $secrets['paddle_webhook_secret'];

        if ($secret === '' || !$secrets['paddle_secret_env_valid']) {
            Response::error('Billing webhook not configured', 503);
        }

        $rawBody = (string) file_get_contents('php://input');
        $signature = (string) ($_SERVER['HTTP_PADDLE_SIGNATURE'] ?? '');
        if (!self::verifyPaddleSignature($rawBody, $signature, $secret)) {
            error_log("[pizzalog-billing] Rejected invalid Paddle-Signature (401) env={$env}");
            Response::error('Invalid webhook signature', 401);
        }

        $payload = json_decode($rawBody, true);
        if (!is_array($payload)) {
            Response::error('Invalid webhook payload', 400);
        }

        $settings = self::getBillingSettings($pdo, $env);
        $result = self::processVerifiedPaddleEvent($pdo, $env, $payload, $settings, $secrets, null, true);

        if (($result['http_code'] ?? 200) >= 400) {
            Response::error((string) ($result['status'] ?? 'Webhook error'), (int) $result['http_code']);
        }
        Response::ok(['status' => $result['status'], 'action' => $result['action'] ?? null]);
    }

    public function mercadoPago(Request $req): void
    {
        $pdo = Database::pdo();
        $env = self::resolveServerEnvironment(null, $pdo);
        $secrets = self::getPrivateSecrets($env, $pdo);
        $mpSecret = $secrets['mercadopago_webhook_secret'];

        if ($mpSecret === '' || $secrets['mercadopago_access_token'] === '' || !$secrets['mp_secret_env_valid']) {
            Response::error('Billing webhook not configured', 503);
        }

        $rawBody = (string) file_get_contents('php://input');
        $payload = json_decode($rawBody, true);
        if (!is_array($payload)) {
            $payload = [];
        }

        $type = trim((string) ($payload['type'] ?? ($payload['topic'] ?? ($req->query['type'] ?? ($req->query['topic'] ?? '')))));
        $dataId = trim((string) ($payload['data']['id'] ?? ($req->query['data.id'] ?? ($req->query['id'] ?? ''))));

        $mpSig = (string) ($_SERVER['HTTP_X_SIGNATURE'] ?? '');
        $mpReqId = (string) ($_SERVER['HTTP_X_REQUEST_ID'] ?? '');
        if ($mpSig === '' || $mpReqId === '' || !self::verifyMercadoPagoSignature($dataId, $mpReqId, $mpSig, $mpSecret)) {
            error_log("[pizzalog-billing] Rejected invalid Mercado Pago signature (401) env={$env}");
            Response::error('Invalid webhook signature', 401);
        }

        $settings = self::getBillingSettings($pdo, $env);
        $result = self::processVerifiedMercadoPagoEvent($pdo, $env, $payload, $type, $dataId, $settings, $secrets, null, true);

        if (($result['http_code'] ?? 200) >= 400) {
            Response::error((string) ($result['status'] ?? 'Webhook error'), (int) $result['http_code']);
        }
        Response::ok(['status' => $result['status'], 'action' => $result['action'] ?? null]);
    }

    public function lemonSqueezy(Request $req): void
    {
        $pdo = Database::pdo();
        $env = self::resolveServerEnvironment(null, $pdo);
        $secrets = self::getPrivateSecrets($env, $pdo);
        $secret = $secrets['lemonsqueezy_webhook_secret'];
        if ($secret === '') {
            Response::error('Billing webhook not configured', 503);
        }

        $rawBody = (string) file_get_contents('php://input');
        $signature = trim((string) ($_SERVER['HTTP_X_SIGNATURE'] ?? ''));
        if ($signature === '') {
            Response::error('Invalid webhook signature', 401);
        }
        $computed = hash_hmac('sha256', $rawBody, $secret);
        if (!hash_equals($computed, $signature)) {
            error_log("[pizzalog-billing] Rejected invalid LemonSqueezy signature (401) env={$env}");
            Response::error('Invalid webhook signature', 401);
        }

        $payload = json_decode($rawBody, true);
        if (!is_array($payload)) {
            Response::error('Invalid webhook payload', 400);
        }

        $eventName = trim((string) ($payload['meta']['event_name'] ?? ''));
        $data = is_array($payload['data'] ?? null) ? $payload['data'] : [];
        $eventId = trim((string) ($payload['meta']['custom_data']['event_id'] ?? ($data['id'] ?? '')));
        if ($eventId === '') {
            Response::error('Missing event_id', 400);
        }

        if (!self::claimWebhookEvent($pdo, $env, 'lemonsqueezy', $eventId, $eventName ?: 'ls.event', date('Y-m-d H:i:s'))) {
            Response::ok(['status' => 'already_processed']);
        }

        $subId = trim((string) ($data['id'] ?? ''));
        $existingStmt = $pdo->prepare('SELECT * FROM tools_subscriptions WHERE environment = ? AND provider = ? AND provider_subscription_id = ? LIMIT 1');
        $existingStmt->execute([$env, 'lemonsqueezy', $subId]);
        $existingSub = $existingStmt->fetch(\PDO::FETCH_ASSOC) ?: null;

        if (!$existingSub) {
            self::finalizeWebhookEvent($pdo, $env, 'lemonsqueezy', $eventId, 'ignored', 'legacy_only_no_new_provisioning');
            Response::ok(['status' => 'ignored_legacy']);
        }

        $attrs = is_array($data['attributes'] ?? null) ? $data['attributes'] : [];
        $renewsAt = $attrs['renews_at'] ?? ($attrs['ends_at'] ?? $existingSub['current_period_end']);
        $effectiveEnd = ($renewsAt && strtotime((string) $renewsAt) !== false)
            ? date('Y-m-d H:i:s', strtotime((string) $renewsAt))
            : (string) $existingSub['current_period_end'];

        if (in_array($eventName, ['subscription_cancelled', 'subscription_expired'], true)) {
            self::applySubscriptionLifecycleTransition($pdo, (int) $existingSub['id'], (int) $existingSub['tools_account_id'], 'cancel', $effectiveEnd, date('Y-m-d H:i:s'), $eventId);
        } elseif ($eventName === 'subscription_payment_success') {
            $pdo->prepare('UPDATE tools_subscriptions SET status = ?, current_period_end = ?, last_event_id = ? WHERE id = ?')
                ->execute(['active', $effectiveEnd, $eventId, (int) $existingSub['id']]);
            $pdo->prepare('UPDATE tools_accounts SET is_active = 1, subscription_status = ?, expires_at = ? WHERE id = ?')
                ->execute(['active', $effectiveEnd, (int) $existingSub['tools_account_id']]);
        }

        self::finalizeWebhookEvent($pdo, $env, 'lemonsqueezy', $eventId, 'processed', 'legacy_subscription_updated');
        Response::ok(['status' => 'processed']);
    }

    /**
     * @return array{account_id: int, is_new: bool, activation_sent: bool, activation_link: ?string}
     */
    public static function provisionOrRenewToolsAccount(array $d, ?\PDO $pdo = null, bool $sendEmail = true): array
    {
        $pdo = $pdo ?? Database::pdo();
        $driver = (string) $pdo->getAttribute(\PDO::ATTR_DRIVER_NAME);

        $email = strtolower(trim((string) $d['email']));
        $name = trim((string) ($d['name'] ?? '')) ?: 'Usuario Pizzalog';
        $environment = in_array(($d['environment'] ?? ''), ['staging', 'production'], true)
            ? (string) $d['environment']
            : self::resolveServerEnvironment(null, $pdo);
        $periodEnd = (string) $d['period_end'];
        $plan = (string) ($d['plan'] ?? 'monthly');
        $priceOrPlanId = isset($d['provider_price_or_plan_id']) ? (string) $d['provider_price_or_plan_id'] : null;
        $occurredAt = (string) ($d['occurred_at'] ?? date('Y-m-d H:i:s'));
        $eventId = isset($d['event_id']) ? (string) $d['event_id'] : null;

        $check = $pdo->prepare(
            'SELECT id, is_active, password_hash, expires_at FROM tools_accounts WHERE email = ? AND environment = ? LIMIT 1'
        );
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
                'INSERT INTO tools_accounts
                    (email, environment, name, password_hash, activation_token, activation_token_expires_at, is_active, expires_at, subscription_status, subscription_plan)
                 VALUES (?, ?, ?, NULL, ?, ?, 1, ?, ?, ?)'
            );
            $insert->execute([$email, $environment, $name, $activationToken, $tokenExpiresAt, $periodEnd, 'active', $plan]);
            $accountId = (int) $pdo->lastInsertId();
        } else {
            $accountId = (int) $existing['id'];
            $pdo->prepare(
                'UPDATE tools_accounts
                    SET is_active = 1, expires_at = ?, subscription_status = ?, subscription_plan = ?
                  WHERE id = ?'
            )->execute([$periodEnd, 'active', $plan, $accountId]);

            if (empty($existing['password_hash'])) {
                $activationToken = bin2hex(random_bytes(32));
                $tokenExpiresAt = date('Y-m-d H:i:s', strtotime('+7 days'));
                $pdo->prepare('UPDATE tools_accounts SET activation_token = ?, activation_token_expires_at = ? WHERE id = ?')
                    ->execute([$activationToken, $tokenExpiresAt, $accountId]);
            }
        }

        $summaryJson = (string) json_encode([
            'provider' => $d['provider'],
            'price_or_plan_id' => $priceOrPlanId,
            'plan' => $plan,
            'period_end' => $periodEnd,
            'updated_by_event' => $eventId,
        ], JSON_UNESCAPED_UNICODE);

        if ($driver === 'sqlite') {
            $subStmt = $pdo->prepare(
                "INSERT INTO tools_subscriptions
                    (tools_account_id, environment, provider, provider_customer_id, provider_subscription_id, provider_price_or_plan_id, plan, status, current_period_end, grace_until, last_event_occurred_at, last_event_id, summary_json)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
                 ON CONFLICT(environment, provider, provider_subscription_id) DO UPDATE SET
                    provider_price_or_plan_id = excluded.provider_price_or_plan_id,
                    plan = excluded.plan,
                    status = excluded.status,
                    current_period_end = excluded.current_period_end,
                    grace_until = NULL,
                    last_event_occurred_at = excluded.last_event_occurred_at,
                    last_event_id = excluded.last_event_id,
                    summary_json = excluded.summary_json,
                    updated_at = datetime('now')"
            );
        } else {
            $subStmt = $pdo->prepare(
                'INSERT INTO tools_subscriptions
                    (tools_account_id, environment, provider, provider_customer_id, provider_subscription_id, provider_price_or_plan_id, plan, status, current_period_end, grace_until, last_event_occurred_at, last_event_id, summary_json)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE
                    provider_price_or_plan_id = VALUES(provider_price_or_plan_id),
                    plan = VALUES(plan),
                    status = VALUES(status),
                    current_period_end = VALUES(current_period_end),
                    grace_until = NULL,
                    last_event_occurred_at = VALUES(last_event_occurred_at),
                    last_event_id = VALUES(last_event_id),
                    summary_json = VALUES(summary_json)'
            );
        }
        $subStmt->execute([
            $accountId,
            $environment,
            $d['provider'],
            $d['provider_customer_id'] ?? null,
            $d['provider_subscription_id'],
            $priceOrPlanId,
            $plan,
            $d['status'] ?? 'active',
            $periodEnd,
            $occurredAt,
            $eventId,
            $summaryJson,
        ]);

        $activationLink = null;
        $activationSent = false;
        if ($activationToken !== null) {
            $settings = self::getBillingSettings($pdo, $environment);
            $toolsBaseUrl = trim((string) ($settings['tools_public_url'] ?? 'https://tools.pizzalog.net'), '/');
            $activationLink = "{$toolsBaseUrl}/?activate={$activationToken}";
            if ($sendEmail) {
                $planLabel = match ($plan) {
                    'yearly' => 'Anual',
                    'quarterly' => 'Trimestral',
                    default => 'Mensual',
                };
                $activationSent = Mailer::sendToolsActivation($email, $name, $activationLink, $planLabel);
            }
        }

        return [
            'account_id' => $accountId,
            'is_new' => $isNew,
            'activation_sent' => $activationSent,
            'activation_link' => $activationLink,
        ];
    }

    public static function reconcileSubscriptions(
        \PDO $pdo,
        string $env,
        ?callable $paddleSubFetcher = null,
        ?callable $mpSubFetcher = null
    ): array {
        $secrets = self::getPrivateSecrets($env, $pdo);
        $stmt = $pdo->prepare(
            "SELECT * FROM tools_subscriptions
              WHERE environment = ? AND status IN ('active', 'past_due', 'cancelled')
              ORDER BY id ASC
              LIMIT 200"
        );
        $stmt->execute([$env]);
        $subs = $stmt->fetchAll(\PDO::FETCH_ASSOC);

        $checked = 0;
        $updated = 0;
        $errors = 0;

        foreach ($subs as $sub) {
            $provider = (string) $sub['provider'];
            $subId = (string) $sub['provider_subscription_id'];
            $accountId = (int) $sub['tools_account_id'];
            $rowId = (int) $sub['id'];

            if ($provider === 'paddle' && $secrets['paddle_api_key'] !== '') {
                $checked++;
                $remote = $paddleSubFetcher
                    ? $paddleSubFetcher($subId, $env, $secrets['paddle_api_key'])
                    : self::fetchPaddleSubscriptionRemote($subId, $env, $secrets['paddle_api_key']);
                if (!is_array($remote)) {
                    $errors++;
                    continue;
                }
                $rStatus = strtolower((string) ($remote['status'] ?? ''));
                $rEndRaw = $remote['current_billing_period']['ends_at'] ?? ($remote['next_billed_at'] ?? null);
                $rEnd = ($rEndRaw && strtotime((string) $rEndRaw) !== false)
                    ? date('Y-m-d H:i:s', strtotime((string) $rEndRaw))
                    : (string) ($sub['current_period_end'] ?? date('Y-m-d H:i:s'));

                if (in_array($rStatus, ['active', 'trialing'], true)) {
                    $pdo->prepare('UPDATE tools_subscriptions SET status = ?, current_period_end = ?, grace_until = NULL WHERE id = ?')
                        ->execute(['active', $rEnd, $rowId]);
                    $pdo->prepare('UPDATE tools_accounts SET is_active = 1, subscription_status = ?, expires_at = ? WHERE id = ?')
                        ->execute(['active', $rEnd, $accountId]);
                    $updated++;
                } elseif (in_array($rStatus, ['canceled', 'cancelled', 'paused'], true)) {
                    self::applySubscriptionLifecycleTransition($pdo, $rowId, $accountId, 'cancel', $rEnd, date('Y-m-d H:i:s'), 'reconcile');
                    $updated++;
                } elseif ($rStatus === 'past_due') {
                    self::applySubscriptionLifecycleTransition($pdo, $rowId, $accountId, 'past_due', $rEnd, date('Y-m-d H:i:s'), 'reconcile');
                    $updated++;
                }
            } elseif ($provider === 'mercadopago' && $secrets['mercadopago_access_token'] !== '') {
                $checked++;
                $remote = $mpSubFetcher
                    ? $mpSubFetcher($subId, $secrets['mercadopago_access_token'])
                    : self::fetchMercadoPagoAuthoritativeResource('preapproval', $subId, $secrets['mercadopago_access_token']);
                if (!is_array($remote)) {
                    $errors++;
                    continue;
                }
                $rStatus = strtolower((string) ($remote['status'] ?? ''));
                $rNextRaw = $remote['next_payment_date'] ?? null;
                $rEnd = ($rNextRaw && strtotime((string) $rNextRaw) !== false)
                    ? date('Y-m-d H:i:s', strtotime((string) $rNextRaw . ' +2 days'))
                    : (string) ($sub['current_period_end'] ?? date('Y-m-d H:i:s'));

                if ($rStatus === 'authorized') {
                    $pdo->prepare('UPDATE tools_subscriptions SET status = ?, current_period_end = ?, grace_until = NULL WHERE id = ?')
                        ->execute(['active', $rEnd, $rowId]);
                    $pdo->prepare('UPDATE tools_accounts SET is_active = 1, subscription_status = ?, expires_at = ? WHERE id = ?')
                        ->execute(['active', $rEnd, $accountId]);
                    $updated++;
                } elseif (in_array($rStatus, ['cancelled', 'canceled', 'paused'], true)) {
                    self::applySubscriptionLifecycleTransition($pdo, $rowId, $accountId, 'cancel', $rEnd, date('Y-m-d H:i:s'), 'reconcile');
                    $updated++;
                }
            }
        }

        return [
            'environment' => $env,
            'checked' => $checked,
            'updated' => $updated,
            'errors' => $errors,
        ];
    }

    private static function fetchPaddleSubscriptionRemote(string $subId, string $env, string $apiKey): ?array
    {
        if (!function_exists('curl_init')) {
            return null;
        }
        $base = $env === 'staging' ? 'https://sandbox-api.paddle.com' : 'https://api.paddle.com';
        $ch = curl_init("{$base}/subscriptions/" . rawurlencode($subId));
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
            return null;
        }
        $decoded = json_decode((string) $raw, true);
        return is_array($decoded['data'] ?? null) ? $decoded['data'] : null;
    }
}
