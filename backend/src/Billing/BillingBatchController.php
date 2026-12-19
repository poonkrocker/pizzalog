<?php
declare(strict_types=1);

namespace Pizzalog\Billing;

use DomainException;
use Pizzalog\Core\Config;
use Pizzalog\Core\Database;
use Pizzalog\Core\Request;
use Pizzalog\Core\Response;

/**
 * Controlador principal de /api/billing/* para Facturación en Lotes (CSV Mercado Pago -> ARCA).
 * Todas las rutas están protegidas por BillingAuth::requireSession() y las mutaciones por BillingAuth::requireCsrf().
 */
class BillingBatchController
{
    /**
     * GET /api/billing/config
     * Expone únicamente configuración segura (NUNCA certificados, claves privadas ni tokens WSAA).
     */
    public function config(Request $req): void
    {
        $cfg = $this->resolveRuntimeConfig();

        Response::ok([
            'environment'          => $cfg['environment'],
            'prod_allowed'         => $cfg['prod_allowed'],
            'dry_run_default'      => $cfg['dry_run_default'],
            'pto_vta'              => $cfg['pto_vta'],
            'cbte_tipo'            => $cfg['cbte_tipo'],
            'cuit_masked'          => $this->maskCuit($cfg['cuit']),
            'certificates_ready'   => $cfg['cert_path'] !== '' && is_file($cfg['cert_path']) && $cfg['key_path'] !== '' && is_file($cfg['key_path']),
            'seed_operation_ids'   => $cfg['seed_operation_ids'],
            'loyverse_hook_enabled'=> $cfg['loyverse_hook_enabled'],
            'grouping_modes'       => BatchGrouper::VALID_MODES,
        ]);
    }

    /**
     * POST /api/billing/preview
     * Parsea el CSV de Mercado Pago, filtra, deduplica, agrupa y calcula batch_hash para el paso de verificación.
     */
    public function preview(Request $req): void
    {
        $csvContent = $this->extractCsvContent($req);
        $sourceFilename = $this->extractFilename($req);
        $groupingMode = (string) ($req->input('grouping_mode') ?? ($_POST['grouping_mode'] ?? 'diario'));
        $excludedIds = $this->extractStringList($req->input('excluded_operation_ids') ?? ($_POST['excluded_operation_ids'] ?? []));
        $includedIds = $this->extractStringList($req->input('included_operation_ids') ?? ($_POST['included_operation_ids'] ?? []));

        $cfg = $this->resolveRuntimeConfig();
        $requestedEnv = (string) ($req->input('environment') ?? ($_POST['environment'] ?? $cfg['environment']));
        $env = $this->guardEnvironment($requestedEnv, $cfg);

        $dryRunInput = $req->input('dry_run') ?? ($_POST['dry_run'] ?? null);
        $dryRun = $dryRunInput === null ? $cfg['dry_run_default'] : filter_var($dryRunInput, FILTER_VALIDATE_BOOLEAN);

        $businessId = (int) $req->auth['business_id'];
        $pdo = Database::pdo();
        $repo = new BillingBatchRepository($pdo);
        $emittedIds = $repo->getEmittedOperationIds($businessId, $env);

        $parser = new MercadoPagoCsvParser();
        $parsed = $parser->parse($csvContent);

        $grouper = new BatchGrouper();
        $plan = $grouper->build($parsed['rows'], [
            'grouping_mode'          => $groupingMode,
            'already_emitted_ids'    => $emittedIds,
            'seed_operation_ids'     => $cfg['seed_operation_ids'],
            'excluded_operation_ids' => $excludedIds,
            'included_operation_ids' => $includedIds,
            'environment'            => $env,
            'dry_run'                => $dryRun,
            'pto_vta'                => $cfg['pto_vta'],
            'cbte_tipo'              => $cfg['cbte_tipo'],
            'source_filename'        => $sourceFilename,
            'source_file_sha256'     => $parsed['source_file_sha256'],
        ]);

        $existingBatch = $repo->findByBatchHash($businessId, $plan['batch_hash']);

        Response::ok($plan + [
            'warnings'               => $parsed['warnings'],
            'total_rows_read'        => $parsed['total_rows_read'],
            'duplicate_batch_exists' => $existingBatch !== null,
            'existing_batch'         => $existingBatch,
        ]);
    }

    /**
     * POST /api/billing/emit
     * Exige CSRF + confirmación explícita (contraseña, PIN o TOTP) + coincidencia de batch_hash.
     */
    public function emit(Request $req): void
    {
        $businessId = (int) $req->auth['business_id'];
        $userId = (int) $req->auth['user_id'];

        $confirmMethod = (string) $req->input('confirmation_method', 'password');
        $confirmSecret = (string) $req->input('confirmation_secret', '');
        $confirmedHash = trim((string) $req->input('confirmed_batch_hash', ''));

        if ($confirmedHash === '') {
            Response::error('Falta confirmed_batch_hash del paso de verificación.', 422);
        }

        $pdo = Database::pdo();
        if (!BillingAuth::verifyStepUpConfirmation($pdo, $userId, $businessId, $confirmMethod, $confirmSecret)) {
            Response::error('Confirmación de operación rechazada (contraseña, PIN o TOTP inválido).', 403);
        }

        $csvContent = $this->extractCsvContent($req);
        $sourceFilename = $this->extractFilename($req);
        $groupingMode = (string) $req->input('grouping_mode', 'diario');
        $excludedIds = $this->extractStringList($req->input('excluded_operation_ids', []));
        $includedIds = $this->extractStringList($req->input('included_operation_ids', []));

        $cfg = $this->resolveRuntimeConfig();
        $env = $this->guardEnvironment((string) $req->input('environment', $cfg['environment']), $cfg);
        $dryRunInput = $req->input('dry_run');
        $dryRun = $dryRunInput === null ? $cfg['dry_run_default'] : filter_var($dryRunInput, FILTER_VALIDATE_BOOLEAN);

        $repo = new BillingBatchRepository($pdo);
        $emittedIds = $repo->getEmittedOperationIds($businessId, $env);

        $parser = new MercadoPagoCsvParser();
        $parsed = $parser->parse($csvContent);

        $grouper = new BatchGrouper();
        $plan = $grouper->build($parsed['rows'], [
            'grouping_mode'          => $groupingMode,
            'already_emitted_ids'    => $emittedIds,
            'seed_operation_ids'     => $cfg['seed_operation_ids'],
            'excluded_operation_ids' => $excludedIds,
            'included_operation_ids' => $includedIds,
            'environment'            => $env,
            'dry_run'                => $dryRun,
            'pto_vta'                => $cfg['pto_vta'],
            'cbte_tipo'              => $cfg['cbte_tipo'],
            'source_filename'        => $sourceFilename,
            'source_file_sha256'     => $parsed['source_file_sha256'],
        ]);

        if (!hash_equals($plan['batch_hash'], $confirmedHash)) {
            Response::error(
                'El hash del lote cambió desde la verificación previa. Volvé a previsualizar y verificar antes de emitir.',
                409
            );
        }

        if (count($plan['groups']) === 0) {
            Response::error('No hay operaciones facturables seleccionadas en el lote.', 422);
        }

        if ($repo->findByBatchHash($businessId, $plan['batch_hash']) !== null) {
            Response::error('Este lote ya fue emitido anteriormente (bloqueo por batch_hash único).', 409);
        }

        $wsfeCtx = [
            'pto_vta'     => $cfg['pto_vta'],
            'cbte_tipo'   => $cfg['cbte_tipo'],
            'environment' => $env,
            'dry_run'     => $dryRun,
        ];

        if (!$dryRun) {
            $wsaa = new ArcaWsaaClient(null, $pdo, $cfg['cache_dir']);
            $ticket = $wsaa->getTicket(
                $cfg['cuit'],
                $cfg['cert_path'],
                $cfg['key_path'],
                $env,
                'wsfe',
                $cfg['key_passphrase']
            );
            $wsfeCtx['token'] = $ticket['token'];
            $wsfeCtx['sign'] = $ticket['sign'];
            $wsfeCtx['cuit'] = $cfg['cuit'];
        }

        $wsfe = new ArcaWsfeClient();
        $emittedItems = $wsfe->emitGroupsSequentially($plan['groups'], $wsfeCtx);

        $errorCount = count(array_filter($emittedItems, static fn(array $it): bool => $it['status'] === 'error'));
        $okCount = count($emittedItems) - $errorCount;
        $batchStatus = $errorCount === 0 ? 'completed' : ($okCount > 0 ? 'partial_error' : 'failed');

        $hook = new LoyverseCostEngineHook($pdo, $cfg['loyverse_hook_enabled']);
        $hookResult = $hook->reconcileReadOnly(
            $businessId,
            $plan['period_start'],
            $plan['period_end'],
            (int) $plan['summary']['total_gross_cents'],
            (int) $plan['summary']['total_net_cents']
        );

        $now = date('Y-m-d H:i:s');
        try {
            $batchId = $repo->saveBatchWithItems([
                'business_id'                   => $businessId,
                'batch_hash'                    => $plan['batch_hash'],
                'source_filename'               => $plan['source_filename'],
                'source_file_sha256'            => $plan['source_file_sha256'],
                'period_start'                  => $plan['period_start'],
                'period_end'                    => $plan['period_end'],
                'grouping_mode'                 => $plan['grouping_mode'],
                'environment'                   => $env,
                'dry_run'                       => $dryRun,
                'status'                        => $batchStatus,
                'group_count'                   => $plan['summary']['group_count'],
                'operation_count'               => $plan['summary']['operation_count'],
                'excluded_account_fund_count'   => $plan['summary']['excluded_account_fund_count'],
                'excluded_already_billed_count' => $plan['summary']['excluded_already_billed_count'],
                'excluded_other_count'          => $plan['summary']['excluded_other_count'],
                'excluded_manual_count'         => $plan['summary']['excluded_manual_count'],
                'total_gross_cents'             => $plan['summary']['total_gross_cents'],
                'total_fee_cents'               => $plan['summary']['total_fee_cents'],
                'total_net_cents'               => $plan['summary']['total_net_cents'],
                'created_by_user_id'            => $userId,
                'confirmed_by_user_id'          => $userId,
                'confirmation_method'           => strtolower($confirmMethod),
                'confirmed_at'                  => $now,
                'emitted_at'                    => $now,
                'loyverse_hook_status'          => $hookResult['status'],
                'loyverse_hook_meta'            => $hookResult['meta'],
                'summary'                       => $plan['summary'],
            ], $emittedItems);
        } catch (DuplicateBatchException $e) {
            Response::error($e->getMessage(), 409);
        }

        $detail = $repo->getBatchDetail($businessId, $batchId);
        Response::ok(['batch' => $detail], 201);
    }

    /**
     * GET /api/billing/batches
     */
    public function index(Request $req): void
    {
        $businessId = (int) $req->auth['business_id'];
        $limit = isset($req->query['limit']) ? (int) $req->query['limit'] : 50;
        $repo = new BillingBatchRepository(Database::pdo());
        Response::ok(['batches' => $repo->listBatches($businessId, $limit)]);
    }

    /**
     * GET /api/billing/batches/{id}
     */
    public function show(Request $req): void
    {
        $businessId = (int) $req->auth['business_id'];
        $batchId = (int) $req->param('id', 0);
        $repo = new BillingBatchRepository(Database::pdo());
        $detail = $repo->getBatchDetail($businessId, $batchId);
        if ($detail === null) {
            Response::error('Lote no encontrado.', 404);
        }
        Response::ok(['batch' => $detail]);
    }

    /**
     * GET /api/billing/batches/{id}/export?format=csv|json
     */
    public function export(Request $req): void
    {
        $businessId = (int) $req->auth['business_id'];
        $batchId = (int) $req->param('id', 0);
        $format = strtolower((string) ($req->query['format'] ?? 'json'));

        $repo = new BillingBatchRepository(Database::pdo());
        $detail = $repo->getBatchDetail($businessId, $batchId);
        if ($detail === null) {
            Response::error('Lote no encontrado.', 404);
        }

        $safeName = 'lote_arca_' . $batchId . '_' . substr((string) $detail['batch_hash'], 0, 8);
        if ($format === 'csv') {
            $csv = BillingBatchRepository::formatBatchCsv($detail);
            http_response_code(200);
            header('Content-Type: text/csv; charset=utf-8');
            header('Content-Disposition: attachment; filename="' . $safeName . '.csv"');
            echo $csv;
            exit;
        }

        http_response_code(200);
        header('Content-Type: application/json; charset=utf-8');
        header('Content-Disposition: attachment; filename="' . $safeName . '.json"');
        echo json_encode($detail, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT);
        exit;
    }

    private function extractCsvContent(Request $req): string
    {
        if (!empty($_FILES['file']['tmp_name']) && is_uploaded_file((string) $_FILES['file']['tmp_name'])) {
            $content = file_get_contents((string) $_FILES['file']['tmp_name']);
            if ($content === false || trim($content) === '') {
                throw new DomainException('No se pudo leer el archivo CSV subido.');
            }
            return $content;
        }

        $csvText = (string) ($req->input('csv_content') ?? ($_POST['csv_content'] ?? ''));
        if (trim($csvText) === '') {
            throw new DomainException('Debés adjuntar un archivo CSV o enviar csv_content.');
        }
        return $csvText;
    }

    private function extractFilename(Request $req): string
    {
        if (!empty($_FILES['file']['name'])) {
            return basename((string) $_FILES['file']['name']);
        }
        $name = trim((string) ($req->input('filename') ?? ($_POST['filename'] ?? 'mercado_pago.csv')));
        return $name !== '' ? basename($name) : 'mercado_pago.csv';
    }

    /**
     * @return string[]
     */
    private function extractStringList(mixed $raw): array
    {
        if (is_string($raw)) {
            $decoded = json_decode($raw, true);
            $raw = is_array($decoded) ? $decoded : explode(',', $raw);
        }
        if (!is_array($raw)) {
            return [];
        }
        return array_values(array_filter(array_map(static fn($v): string => trim((string) $v), $raw), static fn(string $s): bool => $s !== ''));
    }

    /**
     * @return array<string, mixed>
     */
    private function resolveRuntimeConfig(): array
    {
        $cfg = Config::get('arca_batch', []);
        $env = strtolower((string) ($cfg['environment'] ?? getenv('PIZZALOG_ARCA_ENV') ?: 'homo'));
        if (!in_array($env, ['homo', 'prod'], true)) {
            $env = 'homo';
        }
        $prodAllowed = filter_var(
            $cfg['allow_prod'] ?? getenv('PIZZALOG_ARCA_ALLOW_PROD') ?: false,
            FILTER_VALIDATE_BOOLEAN
        );
        if ($env === 'prod' && !$prodAllowed) {
            $env = 'homo';
        }

        $seedRaw = $cfg['seed_operation_ids'] ?? getenv('PIZZALOG_BILLING_SEED_OPERATION_IDS') ?: '195544828476';
        $seedIds = is_array($seedRaw)
            ? array_values(array_map('strval', $seedRaw))
            : array_values(array_filter(array_map('trim', explode(',', (string) $seedRaw)), static fn(string $s): bool => $s !== ''));

        return [
            'environment'           => $env,
            'prod_allowed'          => $prodAllowed,
            'dry_run_default'       => filter_var($cfg['dry_run_default'] ?? getenv('PIZZALOG_ARCA_DRY_RUN') ?: true, FILTER_VALIDATE_BOOLEAN),
            'cuit'                  => (string) ($cfg['cuit'] ?? getenv('PIZZALOG_ARCA_CUIT') ?: ''),
            'pto_vta'               => max(1, (int) ($cfg['pto_vta'] ?? getenv('PIZZALOG_ARCA_PTO_VTA') ?: 1)),
            'cbte_tipo'             => max(1, (int) ($cfg['cbte_tipo'] ?? getenv('PIZZALOG_ARCA_CBTE_TIPO') ?: 11)),
            'cert_path'             => (string) ($cfg['cert_path'] ?? getenv('PIZZALOG_ARCA_CERT_PATH') ?: ''),
            'key_path'              => (string) ($cfg['key_path'] ?? getenv('PIZZALOG_ARCA_KEY_PATH') ?: ''),
            'key_passphrase'        => (string) ($cfg['key_passphrase'] ?? getenv('PIZZALOG_ARCA_KEY_PASSPHRASE') ?: ''),
            'cache_dir'             => (string) ($cfg['cache_dir'] ?? getenv('PIZZALOG_ARCA_CACHE_DIR') ?: (sys_get_temp_dir() . '/pizzalog_arca_ta')),
            'seed_operation_ids'    => $seedIds !== [] ? $seedIds : BatchGrouper::DEFAULT_SEED_OPERATION_IDS,
            'loyverse_hook_enabled' => filter_var($cfg['loyverse_hook_enabled'] ?? getenv('PIZZALOG_BILLING_LOYVERSE_HOOK_ENABLED') ?: false, FILTER_VALIDATE_BOOLEAN),
        ];
    }

    private function guardEnvironment(string $requestedEnv, array $cfg): string
    {
        $env = strtolower(trim($requestedEnv));
        if ($env === 'prod') {
            if (empty($cfg['prod_allowed']) || $cfg['environment'] !== 'prod') {
                Response::error(
                    'El modo producción (prod) está bloqueado por configuración de entorno (PIZZALOG_ARCA_ENV=prod y PIZZALOG_ARCA_ALLOW_PROD=true requeridos).',
                    403
                );
            }
            return 'prod';
        }
        return 'homo';
    }

    private function maskCuit(string $cuit): string
    {
        $digits = preg_replace('/\D+/', '', $cuit) ?? '';
        if (strlen($digits) !== 11) {
            return 'NO_CONFIGURADO';
        }
        return substr($digits, 0, 2) . '-****' . substr($digits, 6, 4) . '-' . substr($digits, 10, 1);
    }
}
