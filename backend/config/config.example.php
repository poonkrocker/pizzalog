<?php
/**
 * Copiá este archivo a config/config.php (o config/config.local.php) y completá los valores reales.
 * config/config.php y config/config.local.php están en .gitignore y NUNCA se suben al repositorio.
 */

return [
    // Poné true solo en desarrollo: expone los mensajes de error reales.
    'debug' => false,

    'db' => [
        'host'    => 'localhost',          // en Ferozo casi siempre es localhost
        'name'    => 'a0140456_app',
        'user'    => 'a0140456_app',
        'pass'    => 'PONÉ_TU_PASSWORD_ACÁ',
        'charset' => 'utf8mb4',
    ],

    'jwt' => [
        // Generá una cadena aleatoria larga, ej. en consola:
        //   php -r "echo bin2hex(random_bytes(32));"
        'secret' => 'CAMBIAR_por_una_cadena_aleatoria_de_64_caracteres',
        'issuer' => 'pizzalog',
        'ttl'    => 60 * 60 * 8,            // duración del token en segundos (8 h)
    ],

    // Fallback de IA para extraer ingredientes cuando el diccionario no alcanza.
    // Dejá api_key vacío ('') para usar SOLO el diccionario local, sin costo.
    'deepseek' => [
        'api_key'  => '',                                       // key de platform.deepseek.com
        'base_url' => 'https://api.deepseek.com/chat/completions',
        'model'    => 'deepseek-v4-flash',
        'timeout'  => 8,
    ],

    // Facturación electrónica (ARCA). 'stub' simula sin emitir nada real;
    // 'arca' usa la integración real (cuando esté implementada).
    'fiscal' => [
        'driver' => 'stub',
    ],

    // Seguridad del módulo de Facturación en Lotes (/api/billing/*).
    'billing' => [
        'session_ttl'     => 60 * 60 * 8,
        'allowed_roles'   => getenv('PIZZALOG_BILLING_ALLOWED_ROLES') ?: 'admin,manager',
        'cookie_samesite' => getenv('PIZZALOG_BILLING_COOKIE_SAMESITE') ?: 'Lax',
        // Opcionales para confirmación step-up además de la contraseña de usuario:
        'op_pin_hash'     => getenv('PIZZALOG_BILLING_OP_PIN_HASH') ?: '',
        'totp_secret'     => getenv('PIZZALOG_BILLING_TOTP_SECRET') ?: '',
    ],

    // Facturación en Lotes CSV Mercado Pago -> ARCA (WSAA / WSFEv1).
    // Por defecto opera en dry_run=true y environment='homo'.
    // Para emitir en producción exige explícitamente environment='prod' Y allow_prod=true.
    'arca_batch' => [
        'environment'           => getenv('PIZZALOG_ARCA_ENV') ?: 'homo',
        'allow_prod'            => false,
        'dry_run_default'       => true,
        'cuit'                  => getenv('PIZZALOG_ARCA_CUIT') ?: '',
        'pto_vta'               => (int) (getenv('PIZZALOG_ARCA_PTO_VTA') ?: 1),
        'cbte_tipo'             => (int) (getenv('PIZZALOG_ARCA_CBTE_TIPO') ?: 11), // 11=Factura C, 6=Factura B
        'cert_path'             => getenv('PIZZALOG_ARCA_CERT_PATH') ?: '',         // ruta fuera del docroot (.crt)
        'key_path'              => getenv('PIZZALOG_ARCA_KEY_PATH') ?: '',          // ruta fuera del docroot (.key)
        'key_passphrase'        => getenv('PIZZALOG_ARCA_KEY_PASSPHRASE') ?: '',
        'cache_dir'             => getenv('PIZZALOG_ARCA_CACHE_DIR') ?: '/tmp/pizzalog_arca_ta',
        'seed_operation_ids'    => getenv('PIZZALOG_BILLING_SEED_OPERATION_IDS') ?: '195544828476',
        'loyverse_hook_enabled' => false, // Adaptador solo-lectura desactivado por defecto
    ],

    // Servidor SMTP para envío de emails transaccionales (Ferozo / hosting).
    'smtp' => [
        'host'       => 'mail.pizzalog.net',
        'port'       => 465,                  // 465 (SSL) o 587 (TLS)
        'username'   => 'no-reply@pizzalog.net',
        'password'   => '',
        'from_email' => 'no-reply@pizzalog.net',
        'from_name'  => 'Pizzalog Tools',
    ],

    // Cobros internacionales de Pizzalog Tools: Paddle Billing v2 (USD 18.99/mes).
    // En producción usar claves Live (pdl_live_apikey_..., pdl_ntfset_...) o variables de entorno PADDLE_API_KEY / PADDLE_WEBHOOK_SECRET.
    // En staging usar exclusivamente claves Sandbox (pdl_sdbx_apikey_..., pdl_ntfset_...).
    'paddle' => [
        'api_key'        => getenv('PADDLE_API_KEY') ?: '',
        'webhook_secret' => getenv('PADDLE_WEBHOOK_SECRET') ?: '',
    ],

    // Cobros nacionales en Argentina de Pizzalog Tools: Mercado Pago (plan mensual en ARS).
    // Definir exclusivamente en el entorno privado del servidor (MP_ACCESS_TOKEN y MP_WEBHOOK_SECRET).
    'mercadopago' => [
        'access_token'   => getenv('MP_ACCESS_TOKEN') ?: '',
        'webhook_secret' => getenv('MP_WEBHOOK_SECRET') ?: '',
    ],

    // Compatibilidad pasiva solo para suscripciones históricas previas (no usar para nuevos cobros).
    'lemonsqueezy' => [
        'webhook_secret' => getenv('LEMONSQUEEZY_WEBHOOK_SECRET') ?: '',
    ],

    'tools' => [
        // 'staging' en api-staging.pizzalog.net; 'production' en api.pizzalog.net
        'env' => getenv('PIZZALOG_TOOLS_ENV') ?: 'production',
        'url' => getenv('PIZZALOG_TOOLS_URL') ?: 'https://tools.pizzalog.net',
        'staging_url' => getenv('PIZZALOG_TOOLS_STAGING_URL') ?: 'https://tools-staging.pizzalog.net',
        'api_url' => getenv('PIZZALOG_TOOLS_API_URL') ?: 'https://api.pizzalog.net',
        'staging_api_url' => getenv('PIZZALOG_TOOLS_STAGING_API_URL') ?: 'https://api-staging.pizzalog.net',
    ],

    'cors' => [
        'allowed_origins' => [
            'https://tools.pizzalog.net',
            'https://tools-staging.pizzalog.net',
            'https://staging-tools.pizzalog.net',
            'https://staging.pizzalog.net',
            'https://app-staging.pizzalog.net',
            'https://app.pizzalog.net',
            'https://pizzalog.net',
            'http://localhost:5173',
            'http://localhost:5174',
            'http://localhost:5175',
            'http://localhost:5176',
            'http://localhost',
            'https://localhost',
            'capacitor://localhost',
        ],
    ],
];
