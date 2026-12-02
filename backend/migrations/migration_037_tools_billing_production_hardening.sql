-- Migración 037: Cierre para producción del panel de pagos y webhooks de Pizzalog Tools
-- Idempotente y segura sobre instalaciones con migration_031, migration_034 y migration_036 previas.
-- Elimina la dependencia de CREATE TABLE IF NOT EXISTS durante solicitudes HTTP.

ALTER TABLE tools_accounts
    ADD COLUMN IF NOT EXISTS activation_token VARCHAR(128) NULL,
    ADD COLUMN IF NOT EXISTS activation_token_expires_at DATETIME NULL,
    ADD COLUMN IF NOT EXISTS subscription_status VARCHAR(32) NOT NULL DEFAULT 'none',
    ADD COLUMN IF NOT EXISTS subscription_plan VARCHAR(64) NULL;

-- Configuración pública no secreta separada estrictamente por entorno (staging vs production).
-- Los secretos (PADDLE_API_KEY, PADDLE_WEBHOOK_SECRET, MP_ACCESS_TOKEN, MP_WEBHOOK_SECRET)
-- viven exclusivamente en variables privadas del servidor o config.local.php, nunca en esta tabla.
CREATE TABLE IF NOT EXISTS tools_billing_settings (
    environment   ENUM('production', 'staging') NOT NULL DEFAULT 'production',
    setting_key   VARCHAR(96) NOT NULL,
    setting_value TEXT NULL,
    updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (environment, setting_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Si existía una versión previa de tools_billing_settings sin columna environment, migrar clave primaria de forma idempotente:
ALTER TABLE tools_billing_settings
    ADD COLUMN IF NOT EXISTS environment ENUM('production', 'staging') NOT NULL DEFAULT 'production' FIRST;

-- Sesiones internas de checkout para correlacionar el inicio del pago sin confiar en datos del navegador.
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

-- Suscripciones vinculadas por entorno, guardando Price ID / Plan ID exacto y marca temporal del último evento aplicado.
CREATE TABLE IF NOT EXISTS tools_subscriptions (
    id                       BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    tools_account_id         BIGINT UNSIGNED NOT NULL,
    environment              ENUM('production', 'staging') NOT NULL DEFAULT 'production',
    provider                 VARCHAR(32) NOT NULL,
    provider_customer_id     VARCHAR(128) NULL,
    provider_subscription_id VARCHAR(128) NOT NULL,
    provider_price_or_plan_id VARCHAR(128) NULL,
    plan                     VARCHAR(32) NOT NULL DEFAULT 'monthly',
    status                   VARCHAR(32) NOT NULL DEFAULT 'active',
    current_period_end       DATETIME NULL,
    grace_until              DATETIME NULL,
    last_event_occurred_at   DATETIME NULL,
    last_event_id            VARCHAR(128) NULL,
    summary_json             TEXT NULL,
    created_at               TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at               TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_env_provider_sub (environment, provider, provider_subscription_id),
    KEY idx_ts_account (tools_account_id),
    KEY idx_ts_env_status (environment, provider, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE tools_subscriptions
    ADD COLUMN IF NOT EXISTS environment ENUM('production', 'staging') NOT NULL DEFAULT 'production' AFTER tools_account_id,
    ADD COLUMN IF NOT EXISTS provider_price_or_plan_id VARCHAR(128) NULL AFTER provider_subscription_id,
    ADD COLUMN IF NOT EXISTS grace_until DATETIME NULL AFTER current_period_end,
    ADD COLUMN IF NOT EXISTS last_event_occurred_at DATETIME NULL AFTER grace_until,
    ADD COLUMN IF NOT EXISTS last_event_id VARCHAR(128) NULL AFTER last_event_occurred_at,
    ADD COLUMN IF NOT EXISTS summary_json TEXT NULL AFTER last_event_id;

-- Eventos de webhook reclamados atómicamente para idempotencia, ordenamiento y auditoría con datos mínimos (sin payload completo sensible).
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

ALTER TABLE billing_webhook_events
    ADD COLUMN IF NOT EXISTS environment ENUM('production', 'staging') NOT NULL DEFAULT 'production' AFTER id,
    ADD COLUMN IF NOT EXISTS occurred_at DATETIME NULL AFTER event_type,
    ADD COLUMN IF NOT EXISTS processing_status VARCHAR(32) NOT NULL DEFAULT 'received' AFTER occurred_at,
    ADD COLUMN IF NOT EXISTS status_reason VARCHAR(255) NULL AFTER processing_status,
    ADD COLUMN IF NOT EXISTS minimal_meta_json TEXT NULL AFTER status_reason,
    ADD COLUMN IF NOT EXISTS received_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP AFTER minimal_meta_json;
