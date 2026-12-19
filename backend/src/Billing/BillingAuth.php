<?php
declare(strict_types=1);

namespace Pizzalog\Billing;

use PDO;
use Pizzalog\Core\Config;
use Pizzalog\Core\Database;
use Pizzalog\Core\Request;
use Pizzalog\Core\Response;

/**
 * Autenticación y seguridad dedicada para el módulo /api/billing/*:
 *  - Sesión en cookie HttpOnly + SameSite + Secure (nunca expuesta a JS).
 *  - Protección CSRF obligatoria en toda mutación (POST/PUT/DELETE) vía header X-CSRF-Token.
 *  - Control de rol autorizado (por defecto: admin, manager).
 *  - Verificación reforzada (step-up) previa a emisión en ARCA: contraseña de sesión, PIN operativo o TOTP RFC 6238.
 */
class BillingAuth
{
    public const COOKIE_NAME = 'pizzalog_billing_sid';
    public const CSRF_HEADER = 'X-Csrf-Token';
    public const DEFAULT_TTL_SECONDS = 28800; // 8 horas

    /**
     * Middleware principal: valida cookie HttpOnly, sesión en DB, usuario activo y rol permitido.
     */
    public static function requireSession(?array $allowedRoles = null): callable
    {
        return function (Request $req) use ($allowedRoles): void {
            $rawSid = $_COOKIE[self::COOKIE_NAME] ?? null;
            if (!is_string($rawSid) || trim($rawSid) === '') {
                Response::error('Sesión de facturación requerida. Iniciá sesión con usuario y contraseña.', 401);
            }

            $sessionHash = hash('sha256', trim($rawSid));
            $pdo = Database::pdo();
            self::ensureSchema($pdo);

            $stmt = $pdo->prepare(
                'SELECT s.id, s.csrf_token, s.user_id, s.business_id, s.role, s.expires_at,
                        u.name, u.username, u.email, u.role AS current_role, u.allowed_modules, u.is_active
                   FROM billing_sessions s
             INNER JOIN users u ON u.id = s.user_id AND u.business_id = s.business_id
                  WHERE s.session_hash = ?
                    AND s.revoked_at IS NULL
                    AND s.expires_at > NOW()
                  LIMIT 1'
            );
            $stmt->execute([$sessionHash]);
            $row = $stmt->fetch(PDO::FETCH_ASSOC);

            if (!$row || (int) $row['is_active'] !== 1) {
                self::clearSessionCookie();
                Response::error('Sesión de facturación inválida o expirada.', 401);
            }

            $roles = $allowedRoles ?? self::configuredAllowedRoles();
            $currentRole = (string) $row['current_role'];
            if (!self::isRoleAuthorized($currentRole, $row['allowed_modules'] ?? null, $roles)) {
                Response::error('Tu rol no está autorizado para operar el módulo de facturación ARCA.', 403);
            }

            $req->auth = [
                'session_id'  => (int) $row['id'],
                'user_id'     => (int) $row['user_id'],
                'business_id' => (int) $row['business_id'],
                'role'        => $currentRole,
                'name'        => (string) $row['name'],
                'username'    => $row['username'] ?? null,
                'email'       => $row['email'] ?? null,
                'csrf_token'  => (string) $row['csrf_token'],
                'expires_at'  => (string) $row['expires_at'],
            ];
        };
    }

    /**
     * Middleware CSRF para mutaciones (POST, PUT, DELETE).
     * Requiere coincidencia en tiempo constante del header X-CSRF-Token con el token de la sesión.
     */
    public static function requireCsrf(): callable
    {
        return function (Request $req): void {
            if (!in_array($req->method, ['POST', 'PUT', 'DELETE', 'PATCH'], true)) {
                return;
            }
            $expected = (string) ($req->auth['csrf_token'] ?? '');
            $provided = self::extractCsrfHeader($req);

            if ($expected === '' || $provided === '' || !hash_equals($expected, $provided)) {
                Response::error('Token CSRF inválido o ausente.', 403);
            }
        };
    }

    public static function extractCsrfHeader(Request $req): string
    {
        foreach ($req->headers as $k => $v) {
            if (strtolower($k) === 'x-csrf-token') {
                return trim((string) $v);
            }
        }
        return '';
    }

    /**
     * Crea una nueva sesión de facturación y emite la cookie HttpOnly + SameSite.
     *
     * @return array{csrf_token: string, expires_at: string}
     */
    public static function createSession(PDO $pdo, array $user): array
    {
        self::ensureSchema($pdo);

        $rawSid = bin2hex(random_bytes(32));
        $sessionHash = hash('sha256', $rawSid);
        $csrfToken = bin2hex(random_bytes(32));
        $ttl = (int) (Config::get('billing', [])['session_ttl'] ?? self::DEFAULT_TTL_SECONDS);
        if ($ttl < 300) {
            $ttl = self::DEFAULT_TTL_SECONDS;
        }
        $expiresTs = time() + $ttl;
        $expiresAt = date('Y-m-d H:i:s', $expiresTs);

        $ip = substr((string) ($_SERVER['REMOTE_ADDR'] ?? ''), 0, 45);
        $ua = substr((string) ($_SERVER['HTTP_USER_AGENT'] ?? ''), 0, 255);

        $stmt = $pdo->prepare(
            'INSERT INTO billing_sessions
                (session_hash, csrf_token, user_id, business_id, role, ip_address, user_agent, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $stmt->execute([
            $sessionHash,
            $csrfToken,
            (int) $user['id'],
            (int) $user['business_id'],
            (string) $user['role'],
            $ip !== '' ? $ip : null,
            $ua !== '' ? $ua : null,
            $expiresAt,
        ]);

        self::setSessionCookie($rawSid, $expiresTs);

        return [
            'csrf_token' => $csrfToken,
            'expires_at' => $expiresAt,
        ];
    }

    public static function revokeCurrentSession(PDO $pdo): void
    {
        $rawSid = $_COOKIE[self::COOKIE_NAME] ?? null;
        if (is_string($rawSid) && trim($rawSid) !== '') {
            self::ensureSchema($pdo);
            $sessionHash = hash('sha256', trim($rawSid));
            $pdo->prepare('UPDATE billing_sessions SET revoked_at = NOW() WHERE session_hash = ?')
                ->execute([$sessionHash]);
        }
        self::clearSessionCookie();
    }

    /**
     * Verificación step-up previa a emisión en ARCA.
     * Soporta:
     *   - method = 'password': re-valida contraseña del usuario autenticado contra users.password_hash
     *   - method = 'pin': valida PIN operativo contra PIZZALOG_BILLING_OP_PIN_HASH (password_hash)
     *   - method = 'totp': valida código TOTP RFC 6238 de 6 dígitos contra PIZZALOG_BILLING_TOTP_SECRET (Base32)
     */
    public static function verifyStepUpConfirmation(
        PDO $pdo,
        int $userId,
        int $businessId,
        string $method,
        string $secretValue
    ): bool {
        $method = strtolower(trim($method));
        $secretValue = trim($secretValue);
        if ($secretValue === '') {
            return false;
        }

        if ($method === 'password') {
            $stmt = $pdo->prepare(
                'SELECT password_hash FROM users WHERE id = ? AND business_id = ? AND is_active = 1 LIMIT 1'
            );
            $stmt->execute([$userId, $businessId]);
            $row = $stmt->fetch(PDO::FETCH_ASSOC);
            return $row && !empty($row['password_hash']) && password_verify($secretValue, (string) $row['password_hash']);
        }

        $billingCfg = Config::get('billing', []);

        if ($method === 'pin') {
            $pinHash = (string) ($billingCfg['op_pin_hash'] ?? getenv('PIZZALOG_BILLING_OP_PIN_HASH') ?: '');
            if ($pinHash === '') {
                return false;
            }
            return password_verify($secretValue, $pinHash);
        }

        if ($method === 'totp') {
            $totpSecret = (string) ($billingCfg['totp_secret'] ?? getenv('PIZZALOG_BILLING_TOTP_SECRET') ?: '');
            if ($totpSecret === '') {
                return false;
            }
            return self::verifyTotp($totpSecret, $secretValue);
        }

        return false;
    }

    /**
     * Validación RFC 6238 TOTP (SHA1, 6 dígitos, paso de 30s, ventana +-1 paso).
     */
    public static function verifyTotp(string $base32Secret, string $code, ?int $timestamp = null, int $window = 1): bool
    {
        $code = preg_replace('/\s+/', '', $code) ?? '';
        if (!preg_match('/^\d{6}$/', $code)) {
            return false;
        }
        $key = self::base32Decode($base32Secret);
        if ($key === '') {
            return false;
        }
        $timeSlice = (int) floor(($timestamp ?? time()) / 30);
        for ($offset = -$window; $offset <= $window; $offset++) {
            $calc = self::generateTotpCode($key, $timeSlice + $offset);
            if (hash_equals($calc, $code)) {
                return true;
            }
        }
        return false;
    }

    public static function generateTotpCode(string $binaryKey, int $counter): string
    {
        $binCounter = pack('N*', 0) . pack('N*', $counter);
        $hash = hash_hmac('sha1', $binCounter, $binaryKey, true);
        $offset = ord($hash[19]) & 0x0F;
        $truncated = (
            ((ord($hash[$offset]) & 0x7F) << 24) |
            ((ord($hash[$offset + 1]) & 0xFF) << 16) |
            ((ord($hash[$offset + 2]) & 0xFF) << 8) |
            (ord($hash[$offset + 3]) & 0xFF)
        );
        return str_pad((string) ($truncated % 1000000), 6, '0', STR_PAD_LEFT);
    }

    public static function base32Decode(string $input): string
    {
        $alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
        $clean = strtoupper(preg_replace('/[^A-Z2-7]/i', '', $input) ?? '');
        if ($clean === '') {
            return '';
        }
        $bits = '';
        $len = strlen($clean);
        for ($i = 0; $i < $len; $i++) {
            $pos = strpos($alphabet, $clean[$i]);
            if ($pos === false) {
                return '';
            }
            $bits .= str_pad(decbin($pos), 5, '0', STR_PAD_LEFT);
        }
        $out = '';
        $bitLen = strlen($bits);
        for ($i = 0; $i + 8 <= $bitLen; $i += 8) {
            $out .= chr((int) bindec(substr($bits, $i, 8)));
        }
        return $out;
    }

    public static function isRoleAuthorized(string $role, mixed $allowedModulesJson, array $allowedRoles): bool
    {
        if (in_array($role, $allowedRoles, true)) {
            if ($role === 'manager' && is_string($allowedModulesJson) && $allowedModulesJson !== '') {
                $mods = json_decode($allowedModulesJson, true);
                if (is_array($mods) && !in_array('*', $mods, true) && !in_array('billing', $mods, true) && !in_array('fiscal', $mods, true)) {
                    return false;
                }
            }
            return true;
        }
        return false;
    }

    /**
     * @return string[]
     */
    public static function configuredAllowedRoles(): array
    {
        $raw = (string) (Config::get('billing', [])['allowed_roles'] ?? getenv('PIZZALOG_BILLING_ALLOWED_ROLES') ?: 'admin,manager');
        $parts = array_values(array_filter(array_map('trim', explode(',', $raw)), static fn(string $r): bool => $r !== ''));
        return $parts !== [] ? $parts : ['admin', 'manager'];
    }

    public static function setSessionCookie(string $rawSid, int $expiresTs): void
    {
        $billingCfg = Config::get('billing', []);
        $isHttps = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
            || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');
        $secure = isset($billingCfg['cookie_secure']) ? (bool) $billingCfg['cookie_secure'] : $isHttps;
        $sameSite = (string) ($billingCfg['cookie_samesite'] ?? getenv('PIZZALOG_BILLING_COOKIE_SAMESITE') ?: ($secure ? 'None' : 'Lax'));
        if (!in_array($sameSite, ['Strict', 'Lax', 'None'], true)) {
            $sameSite = 'Lax';
        }
        if ($sameSite === 'None') {
            $secure = true;
        }

        setcookie(self::COOKIE_NAME, $rawSid, [
            'expires'  => $expiresTs,
            'path'     => '/',
            'secure'   => $secure,
            'httponly' => true,
            'samesite' => $sameSite,
        ]);
    }

    public static function clearSessionCookie(): void
    {
        $isHttps = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
            || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');
        setcookie(self::COOKIE_NAME, '', [
            'expires'  => time() - 3600,
            'path'     => '/',
            'secure'   => $isHttps,
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
    }

    public static function ensureSchema(PDO $pdo): void
    {
        static $checked = false;
        if ($checked) {
            return;
        }
        $checked = true;
        $driver = (string) $pdo->getAttribute(PDO::ATTR_DRIVER_NAME);
        if ($driver === 'sqlite') {
            $pdo->exec(
                'CREATE TABLE IF NOT EXISTS billing_sessions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    session_hash TEXT NOT NULL UNIQUE,
                    csrf_token TEXT NOT NULL,
                    user_id INTEGER NOT NULL,
                    business_id INTEGER NOT NULL,
                    role TEXT NOT NULL,
                    ip_address TEXT NULL,
                    user_agent TEXT NULL,
                    expires_at TEXT NOT NULL,
                    revoked_at TEXT NULL,
                    created_at TEXT DEFAULT CURRENT_TIMESTAMP
                )'
            );
            return;
        }
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS billing_sessions (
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
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
        );
    }
}
