-- Migración 037: Cierre para producción del panel de pagos y webhooks de Pizzalog Tools
-- Compatible con MySQL 8.0+ y MariaDB 10.x (idempotente mediante INFORMATION_SCHEMA).
-- También ejecutable en 1 clic desde /?admin=billing (POST /tools/admin/billing/migrate).

CREATE TABLE IF NOT EXISTS tools_billing_settings (
    environment   ENUM('production', 'staging') NOT NULL DEFAULT 'production',
    setting_key   VARCHAR(96) NOT NULL,
    setting_value TEXT NULL,
    updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (environment, setting_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tools_checkout_sessions (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tools_subscriptions (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS billing_webhook_events (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
