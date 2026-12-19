-- =====================================================================
--  PIZZALOG · Migración 039
--  Módulo de Facturación en Lotes (CSV Mercado Pago -> ARCA WSAA/WSFEv1)
--  Tablas:
--    1) billing_sessions           — sesiones HttpOnly + token CSRF
--    2) billing_batches            — cabecera de lotes con batch_hash único
--    3) billing_batch_items        — comprobantes emitidos (cbte_nro, CAE, vto)
--    4) billing_emitted_operations — registro idempotente por operation_id
--    5) billing_wsaa_tokens        — caché de Ticket de Acceso (TA) WSAA
-- =====================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS billing_sessions (
    id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    session_hash    CHAR(64)        NOT NULL,
    csrf_token      CHAR(64)        NOT NULL,
    user_id         BIGINT UNSIGNED NOT NULL,
    business_id     BIGINT UNSIGNED NOT NULL,
    role            VARCHAR(32)     NOT NULL,
    ip_address      VARCHAR(45)     NULL,
    user_agent      VARCHAR(255)    NULL,
    expires_at      DATETIME        NOT NULL,
    revoked_at      DATETIME        NULL,
    created_at      TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_billing_session_hash (session_hash),
    KEY idx_billing_sessions_user (user_id, business_id),
    KEY idx_billing_sessions_expires (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS billing_batches (
    id                              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    business_id                     BIGINT UNSIGNED NOT NULL,
    fiscal_issuer_id                BIGINT UNSIGNED NULL,
    batch_hash                      CHAR(64)        NOT NULL,
    source_filename                 VARCHAR(255)    NOT NULL,
    source_file_sha256              CHAR(64)        NOT NULL,
    period_start                    DATE            NULL,
    period_end                      DATE            NULL,
    grouping_mode                   ENUM('diario','mensual','por_operacion') NOT NULL DEFAULT 'diario',
    environment                     ENUM('homo','prod') NOT NULL DEFAULT 'homo',
    dry_run                         TINYINT(1)      NOT NULL DEFAULT 1,
    status                          ENUM('draft','verified','emitting','completed','partial_error','failed')
                                                    NOT NULL DEFAULT 'draft',
    group_count                     INT UNSIGNED    NOT NULL DEFAULT 0,
    operation_count                 INT UNSIGNED    NOT NULL DEFAULT 0,
    excluded_account_fund_count     INT UNSIGNED    NOT NULL DEFAULT 0,
    excluded_already_billed_count   INT UNSIGNED    NOT NULL DEFAULT 0,
    excluded_other_count            INT UNSIGNED    NOT NULL DEFAULT 0,
    excluded_manual_count           INT UNSIGNED    NOT NULL DEFAULT 0,
    total_gross_cents               BIGINT          NOT NULL DEFAULT 0,
    total_fee_cents                 BIGINT          NOT NULL DEFAULT 0,
    total_net_cents                 BIGINT          NOT NULL DEFAULT 0,
    created_by_user_id              BIGINT UNSIGNED NOT NULL,
    confirmed_by_user_id            BIGINT UNSIGNED NULL,
    confirmation_method             VARCHAR(32)     NULL,
    confirmed_at                    DATETIME        NULL,
    emitted_at                      DATETIME        NULL,
    loyverse_hook_status            VARCHAR(32)     NOT NULL DEFAULT 'disabled',
    loyverse_hook_meta              JSON            NULL,
    summary_json                    JSON            NULL,
    created_at                      TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at                      TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_billing_batch_hash (business_id, batch_hash),
    KEY idx_billing_batches_business_created (business_id, created_at),
    KEY idx_billing_batches_status (business_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS billing_batch_items (
    id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    batch_id            BIGINT UNSIGNED NOT NULL,
    group_key           VARCHAR(64)     NOT NULL,
    cbte_tipo           SMALLINT UNSIGNED NOT NULL DEFAULT 11, -- 11 = Factura C, 6 = Factura B
    pto_vta             INT UNSIGNED    NOT NULL,
    cbte_nro            BIGINT UNSIGNED NULL,
    cbte_fch            CHAR(8)         NOT NULL,              -- YYYYMMDD
    gross_cents         BIGINT          NOT NULL DEFAULT 0,
    fee_cents           BIGINT          NOT NULL DEFAULT 0,
    net_cents           BIGINT          NOT NULL DEFAULT 0,
    iva_cents           BIGINT          NOT NULL DEFAULT 0,
    cae                 VARCHAR(32)     NULL,
    cae_fch_vto         CHAR(8)         NULL,                  -- YYYYMMDD
    operation_ids_json  JSON            NOT NULL,
    status              ENUM('pending','authorized','dry_run','recovered','error') NOT NULL DEFAULT 'pending',
    error_message       VARCHAR(500)    NULL,
    arca_response_json  JSON            NULL,
    created_at          TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_batch_items_batch (batch_id),
    KEY idx_batch_items_cbte (pto_vta, cbte_tipo, cbte_nro),
    CONSTRAINT fk_batch_items_batch FOREIGN KEY (batch_id)
        REFERENCES billing_batches (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS billing_emitted_operations (
    id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    business_id     BIGINT UNSIGNED NOT NULL,
    operation_id    VARCHAR(64)     NOT NULL,
    environment     ENUM('homo','prod') NOT NULL DEFAULT 'homo',
    batch_id        BIGINT UNSIGNED NULL,
    batch_item_id   BIGINT UNSIGNED NULL,
    cbte_nro        BIGINT UNSIGNED NULL,
    cae             VARCHAR(32)     NULL,
    amount_cents    BIGINT          NOT NULL DEFAULT 0,
    source          ENUM('batch','seed','manual') NOT NULL DEFAULT 'batch',
    emitted_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_emitted_op_biz_env (business_id, operation_id, environment),
    KEY idx_emitted_op_batch (batch_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS billing_wsaa_tokens (
    id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    cuit            VARCHAR(13)     NOT NULL,
    environment     ENUM('homo','prod') NOT NULL DEFAULT 'homo',
    service         VARCHAR(32)     NOT NULL DEFAULT 'wsfe',
    token_enc       TEXT            NOT NULL,
    sign_enc        TEXT            NOT NULL,
    generated_at    DATETIME        NOT NULL,
    expires_at      DATETIME        NOT NULL,
    updated_at      TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_wsaa_cuit_env_srv (cuit, environment, service)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
