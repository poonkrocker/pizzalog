<?php
declare(strict_types=1);

namespace Pizzalog\Billing;

use PDO;
use Pizzalog\Core\Config;
use Pizzalog\Core\Database;
use Pizzalog\Core\Request;
use Pizzalog\Core\Response;

/**
 * Endpoints de autenticación para /api/billing/auth/*
 * Usa cookie HttpOnly + SameSite y entrega el token CSRF para mutaciones.
 */
class BillingAuthController
{
    /**
     * POST /api/billing/auth/login
     * Body: { username?: string, email?: string, password: string, business_id?: int }
     */
    public function login(Request $req): void
    {
        $identifier = trim((string) ($req->input('username') ?? $req->input('email') ?? ''));
        $password = (string) $req->input('password', '');
        $businessId = $req->input('business_id') !== null ? (int) $req->input('business_id') : null;

        if ($identifier === '' || $password === '') {
            Response::error('Usuario y contraseña son obligatorios.', 422);
        }

        $pdo = Database::pdo();
        $where = ['(LOWER(u.username) = LOWER(?) OR LOWER(u.email) = LOWER(?))'];
        $params = [$identifier, $identifier];
        if ($businessId !== null && $businessId > 0) {
            $where[] = 'u.business_id = ?';
            $params[] = $businessId;
        }

        $stmt = $pdo->prepare(
            'SELECT u.id, u.business_id, u.name, u.username, u.email, u.password_hash, u.role, u.allowed_modules, u.is_active
               FROM users u
              WHERE ' . implode(' AND ', $where) . '
              ORDER BY u.is_active DESC, u.id ASC'
        );
        $stmt->execute($params);
        $matches = $stmt->fetchAll(PDO::FETCH_ASSOC);

        $activeMatches = array_values(array_filter(
            $matches,
            static fn(array $r): bool => (int) $r['is_active'] === 1
        ));
        if ($businessId === null && count($activeMatches) > 1) {
            Response::error('Este usuario existe en más de un negocio. Indicá business_id.', 422);
        }
        $user = $activeMatches[0] ?? null;

        if (!$user || empty($user['password_hash']) || !password_verify($password, (string) $user['password_hash'])) {
            Response::error('Usuario o contraseña incorrectos.', 401);
        }

        $allowedRoles = BillingAuth::configuredAllowedRoles();
        if (!BillingAuth::isRoleAuthorized((string) $user['role'], $user['allowed_modules'] ?? null, $allowedRoles)) {
            Response::error('Tu usuario no tiene permisos para facturación ARCA.', 403);
        }

        $session = BillingAuth::createSession($pdo, $user);

        Response::ok([
            'user' => [
                'id'          => (int) $user['id'],
                'business_id' => (int) $user['business_id'],
                'name'        => (string) $user['name'],
                'username'    => $user['username'] ?? null,
                'email'       => $user['email'] ?? null,
                'role'        => (string) $user['role'],
            ],
            'csrf_token'            => $session['csrf_token'],
            'expires_at'            => $session['expires_at'],
            'confirmation_methods'  => $this->availableConfirmationMethods(),
        ]);
    }

    /**
     * GET /api/billing/auth/me (requiere sesión HttpOnly)
     */
    public function me(Request $req): void
    {
        Response::ok([
            'user' => [
                'id'          => (int) $req->auth['user_id'],
                'business_id' => (int) $req->auth['business_id'],
                'name'        => (string) $req->auth['name'],
                'username'    => $req->auth['username'] ?? null,
                'email'       => $req->auth['email'] ?? null,
                'role'        => (string) $req->auth['role'],
            ],
            'csrf_token'            => (string) $req->auth['csrf_token'],
            'expires_at'            => (string) $req->auth['expires_at'],
            'confirmation_methods'  => $this->availableConfirmationMethods(),
        ]);
    }

    /**
     * POST /api/billing/auth/logout (requiere sesión + CSRF)
     */
    public function logout(Request $req): void
    {
        BillingAuth::revokeCurrentSession(Database::pdo());
        Response::ok(['logged_out' => true]);
    }

    /**
     * @return string[]
     */
    private function availableConfirmationMethods(): array
    {
        $methods = ['password'];
        $cfg = Config::get('billing', []);
        if (!empty($cfg['op_pin_hash']) || getenv('PIZZALOG_BILLING_OP_PIN_HASH')) {
            $methods[] = 'pin';
        }
        if (!empty($cfg['totp_secret']) || getenv('PIZZALOG_BILLING_TOTP_SECRET')) {
            $methods[] = 'totp';
        }
        return $methods;
    }
}
