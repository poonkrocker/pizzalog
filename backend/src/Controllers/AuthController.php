<?php
namespace Pizzalog\Controllers;

use Pizzalog\Core\Config;
use Pizzalog\Core\Database;
use Pizzalog\Core\Jwt;
use Pizzalog\Core\Request;
use Pizzalog\Core\Response;

class AuthController
{
    public function __construct()
    {
        UserController::ensureSchema();
    }
    /**
     * POST /auth/login
     * Body: { "email"?: "...", "username"?: "...", "password": "...", "app"?: "pos"|"panel"|"portal" }
     * Permite iniciar sesión tanto por nombre de usuario (username) como por email.
     */
    public function login(Request $req): void
    {
        $identifier   = trim((string) ($req->input('username') ?? $req->input('email') ?? ''));
        $password     = (string) $req->input('password', '');
        $app          = (string) $req->input('app', '');
        $businessId   = $req->input('business_id') !== null ? (int) $req->input('business_id') : null;
        $businessSlug = trim((string) ($req->input('business_slug') ?? ''));

        if ($identifier === '' || $password === '') {
            Response::error('Usuario y contraseña son obligatorios', 422);
        }

        $pdo = Database::pdo();
        $where = ['(LOWER(u.username) = LOWER(?) OR LOWER(u.email) = LOWER(?))'];
        $params = [$identifier, $identifier];

        if ($businessId !== null && $businessId > 0) {
            $where[] = 'u.business_id = ?';
            $params[] = $businessId;
        } elseif ($businessSlug !== '') {
            $where[] = 'b.slug = ?';
            $params[] = $businessSlug;
        }

        $stmt = $pdo->prepare(
            'SELECT u.id, u.business_id, u.name, u.username, u.email, u.password_hash, u.role,
                    u.allowed_modules, u.can_use_pos, u.staff_person_id, u.is_active,
                    sp.code AS staff_code
               FROM users u
          INNER JOIN businesses b ON b.id = u.business_id
          LEFT JOIN staff_people sp ON sp.id = u.staff_person_id
              WHERE ' . implode(' AND ', $where) . '
              ORDER BY u.is_active DESC, u.id ASC'
        );
        $stmt->execute($params);
        $matches = $stmt->fetchAll();
        if ($businessId === null && $businessSlug === '') {
            $activeMatches = array_values(array_filter($matches, static fn(array $row): bool => (int) $row['is_active'] === 1));
            if (count($activeMatches) > 1) {
                Response::error('Este usuario existe en más de un negocio. Ingresá el identificador del negocio para continuar.', 422);
            }
            $user = $activeMatches[0] ?? null;
        } else {
            $user = $matches[0] ?? null;
        }

        $valid = $user
            && (int) $user['is_active'] === 1
            && !empty($user['password_hash'])
            && password_verify($password, $user['password_hash']);

        if (!$valid) {
            Response::error('Usuario o contraseña incorrectos', 401);
        }

        if ($app === 'pos' && isset($user['can_use_pos']) && (int) $user['can_use_pos'] === 0 && $user['role'] !== 'admin') {
            Response::error('Tu usuario no tiene habilitado el acceso a la aplicación TPV', 403);
        }

        $jwt = Config::get('jwt', []);
        $token = Jwt::encode(
            [
                'sub'         => (int) $user['id'],
                'business_id' => (int) $user['business_id'],
                'role'        => $user['role'],
            ],
            (string) ($jwt['secret'] ?? ''),
            (int) ($jwt['ttl'] ?? 28800),
            (string) ($jwt['issuer'] ?? 'pizzalog')
        );

        Response::ok([
            'token' => $token,
            'user'  => $this->formatUser($user),
        ]);
    }

    /**
     * GET /auth/me (requiere token)
     */
    public function me(Request $req): void
    {
        $stmt = Database::pdo()->prepare(
            'SELECT u.id, u.business_id, u.name, u.username, u.email, u.role,
                    u.allowed_modules, u.can_use_pos, u.staff_person_id,
                    sp.code AS staff_code
               FROM users u
          LEFT JOIN staff_people sp ON sp.id = u.staff_person_id
              WHERE u.id = ? AND u.business_id = ?
              LIMIT 1'
        );
        $stmt->execute([$req->auth['user_id'], $req->auth['business_id']]);
        $user = $stmt->fetch();

        if (!$user) {
            Response::error('Usuario no encontrado', 404);
        }

        Response::ok([
            'user' => $this->formatUser($user),
        ]);
    }

    /**
     * POST /auth/change-password (requiere token)
     * Body: { current_password: string, new_password: string }
     * Permite a cualquier empleado o usuario cambiar su propia contraseña.
     */
    public function changePassword(Request $req): void
    {
        $userId = (int) $req->auth['user_id'];
        $bid    = (int) $req->auth['business_id'];

        $currentPwd = (string) $req->input('current_password', '');
        $newPwd     = (string) $req->input('new_password', '');

        if ($currentPwd === '' || $newPwd === '') {
            Response::error('Completá tu contraseña actual y la nueva contraseña', 422);
        }
        if (strlen($newPwd) < 4) {
            Response::error('La nueva contraseña debe tener al menos 4 caracteres', 422);
        }

        $pdo  = Database::pdo();
        $stmt = $pdo->prepare('SELECT id, password_hash FROM users WHERE id = ? AND business_id = ? AND is_active = 1 LIMIT 1');
        $stmt->execute([$userId, $bid]);
        $user = $stmt->fetch();

        if (!$user || empty($user['password_hash']) || !password_verify($currentPwd, $user['password_hash'])) {
            Response::error('La contraseña actual no es correcta', 422);
        }

        $newHash = password_hash($newPwd, PASSWORD_DEFAULT);
        $pdo->prepare('UPDATE users SET password_hash = ? WHERE id = ? AND business_id = ?')
            ->execute([$newHash, $userId, $bid]);

        Response::ok(['changed' => true, 'message' => 'Contraseña actualizada correctamente']);
    }

    /**
     * GET /auth/operators — lista operadores activos habilitados para TPV del mismo negocio.
     */
    public function operators(Request $req): void
    {
        $bid = (int) $req->auth['business_id'];
        $stmt = Database::pdo()->prepare(
            'SELECT id, name, username, role, (pin_hash IS NOT NULL AND pin_hash != "") AS has_pin
               FROM users
              WHERE business_id = ? AND is_active = 1
                AND (can_use_pos = 1 OR role = "admin")
              ORDER BY name ASC'
        );
        $stmt->execute([$bid]);
        $rows = array_map(static function (array $r): array {
            return [
                'id'       => (int) $r['id'],
                'name'     => (string) $r['name'],
                'username' => $r['username'],
                'role'     => (string) $r['role'],
                'has_pin'  => (bool) $r['has_pin'],
            ];
        }, $stmt->fetchAll());

        Response::ok(['operators' => $rows]);
    }

    /**
     * POST /auth/set-pin — Body: { pin: string|null, user_id?: int }
     * Configura o elimina el PIN de 4 dígitos propio (o de otro usuario si es admin/manager).
     */
    public function setPin(Request $req): void
    {
        $bid         = (int) $req->auth['business_id'];
        $requesterId = (int) $req->auth['user_id'];
        $role        = (string) ($req->auth['role'] ?? '');
        $targetId    = $req->input('user_id') ? (int) $req->input('user_id') : $requesterId;

        if ($targetId !== $requesterId && !in_array($role, ['admin', 'manager'], true)) {
            Response::error('Solo administradores o encargados pueden definir el PIN de otro operador', 403);
        }

        $pinRaw = $req->input('pin');
        if ($pinRaw === null || trim((string) $pinRaw) === '') {
            Database::pdo()
                ->prepare('UPDATE users SET pin_hash = NULL WHERE id = ? AND business_id = ?')
                ->execute([$targetId, $bid]);
            Response::ok(['has_pin' => false]);
        }

        $pin = trim((string) $pinRaw);
        if (!preg_match('/^\d{4}$/', $pin)) {
            Response::error('El PIN debe tener exactamente 4 dígitos numéricos', 422);
        }

        $hash = password_hash($pin, PASSWORD_DEFAULT);
        Database::pdo()
            ->prepare('UPDATE users SET pin_hash = ? WHERE id = ? AND business_id = ?')
            ->execute([$hash, $targetId, $bid]);

        Response::ok(['has_pin' => true]);
    }

    /**
     * POST /auth/pin-login — Body: { user_id: int, pin: string }
     * Cambia rápidamente de operador dentro del mismo negocio validando su PIN de 4 dígitos.
     */
    public function pinLogin(Request $req): void
    {
        $bid      = (int) $req->auth['business_id'];
        $targetId = (int) $req->input('user_id', 0);
        $pin      = trim((string) $req->input('pin', ''));

        if ($targetId <= 0 || !preg_match('/^\d{4}$/', $pin)) {
            Response::error('Seleccioná un operador e ingresá un PIN de 4 dígitos', 422);
        }

        $stmt = Database::pdo()->prepare(
            'SELECT u.id, u.business_id, u.name, u.username, u.email, u.pin_hash, u.role,
                    u.allowed_modules, u.can_use_pos, u.staff_person_id, u.is_active,
                    sp.code AS staff_code
               FROM users u
          LEFT JOIN staff_people sp ON sp.id = u.staff_person_id
              WHERE u.id = ? AND u.business_id = ? AND u.is_active = 1
              LIMIT 1'
        );
        $stmt->execute([$targetId, $bid]);
        $user = $stmt->fetch();

        if (!$user || empty($user['pin_hash']) || !password_verify($pin, (string) $user['pin_hash'])) {
            Response::error('PIN incorrecto', 422);
        }
        if (isset($user['can_use_pos']) && (int) $user['can_use_pos'] === 0 && $user['role'] !== 'admin') {
            Response::error('Este operador no tiene habilitado el acceso al TPV', 403);
        }

        $jwt = Config::get('jwt', []);
        $token = Jwt::encode(
            [
                'sub'         => (int) $user['id'],
                'business_id' => (int) $user['business_id'],
                'role'        => $user['role'],
            ],
            (string) ($jwt['secret'] ?? ''),
            (int) ($jwt['ttl'] ?? 28800),
            (string) ($jwt['issuer'] ?? 'pizzalog')
        );

        Response::ok([
            'token' => $token,
            'user'  => $this->formatUser($user),
        ]);
    }

    /**
     * POST /auth/verify-supervisor-pin — Body: { pin: string }
     * Valida un PIN de 4 dígitos perteneciente a un admin o manager activo del negocio.
     */
    public function verifySupervisorPin(Request $req): void
    {
        $bid = (int) $req->auth['business_id'];
        $pin = trim((string) $req->input('pin', ''));
        if (!preg_match('/^\d{4}$/', $pin)) {
            Response::error('Ingresá un PIN de 4 dígitos', 422);
        }

        $stmt = Database::pdo()->prepare(
            'SELECT id, name, role, pin_hash
               FROM users
              WHERE business_id = ? AND is_active = 1
                AND role IN ("admin", "manager")
                AND pin_hash IS NOT NULL AND pin_hash != ""'
        );
        $stmt->execute([$bid]);
        foreach ($stmt->fetchAll() as $sup) {
            if (password_verify($pin, (string) $sup['pin_hash'])) {
                Response::ok([
                    'authorized' => true,
                    'supervisor' => [
                        'id'   => (int) $sup['id'],
                        'name' => (string) $sup['name'],
                        'role' => (string) $sup['role'],
                    ],
                ]);
            }
        }

        Response::error('PIN de supervisor inválido', 422);
    }

    private function formatUser(array $user): array
    {
        $mods = null;
        if (isset($user['allowed_modules']) && $user['allowed_modules'] !== null && $user['allowed_modules'] !== '') {
            $decoded = json_decode((string) $user['allowed_modules'], true);
            if (is_array($decoded)) {
                $mods = array_values(array_map('strval', $decoded));
            }
        }

        return [
            'id'              => (int) $user['id'],
            'name'            => $user['name'],
            'username'        => $user['username'] ?? null,
            'email'           => $user['email'] ?? null,
            'role'            => $user['role'],
            'business_id'     => (int) $user['business_id'],
            'allowed_modules' => $mods,
            'can_use_pos'     => isset($user['can_use_pos']) ? (int) $user['can_use_pos'] === 1 : true,
            'staff_person_id' => isset($user['staff_person_id']) && $user['staff_person_id'] !== null ? (int) $user['staff_person_id'] : null,
            'staff_code'      => $user['staff_code'] ?? null,
        ];
    }
}
