<?php
declare(strict_types=1);

namespace Pizzalog\Billing;

use PDO;

/**
 * Persistencia y auditoría de lotes de facturación ARCA:
 *  - Bloqueo de duplicados por batch_hash único por negocio
 *  - Registro idempotente de operation_id emitidos (en emisiones reales)
 *  - Historial de lotes, detalle de comprobantes y exportación CSV/JSON
 */
final class BillingBatchRepository
{
    private PDO $pdo;

    public function __construct(PDO $pdo)
    {
        $this->pdo = $pdo;
        $this->ensureSchema();
    }

    /**
     * Retorna todos los operation_id ya emitidos en DB para el negocio y entorno.
     *
     * @return string[]
     */
    public function getEmittedOperationIds(int $businessId, string $environment = 'homo'): array
    {
        $stmt = $this->pdo->prepare(
            'SELECT operation_id FROM billing_emitted_operations WHERE business_id = ? AND environment = ?'
        );
        $stmt->execute([$businessId, $environment]);
        $rows = $stmt->fetchAll(PDO::FETCH_COLUMN);
        return array_values(array_map('strval', $rows ?: []));
    }

    /**
     * Verifica si ya existe un lote con ese batch_hash para el negocio.
     */
    public function findByBatchHash(int $businessId, string $batchHash): ?array
    {
        $stmt = $this->pdo->prepare(
            'SELECT id, batch_hash, status, environment, dry_run, created_at, emitted_at
               FROM billing_batches
              WHERE business_id = ? AND batch_hash = ?
              LIMIT 1'
        );
        $stmt->execute([$businessId, $batchHash]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        return $row ?: null;
    }

    /**
     * Persiste un lote completo con sus comprobantes e idempotencia transaccional.
     *
     * @param array<string, mixed> $batchData
     * @param array<int, array<string, mixed>> $items
     * @throws DuplicateBatchException si el batch_hash ya existe
     */
    public function saveBatchWithItems(array $batchData, array $items): int
    {
        $businessId = (int) $batchData['business_id'];
        $batchHash = (string) $batchData['batch_hash'];

        if ($this->findByBatchHash($businessId, $batchHash) !== null) {
            throw new DuplicateBatchException(
                "El lote con batch_hash {$batchHash} ya fue registrado previamente (bloqueo de duplicados)."
            );
        }

        $this->pdo->beginTransaction();
        try {
            $stmt = $this->pdo->prepare(
                'INSERT INTO billing_batches (
                    business_id, fiscal_issuer_id, batch_hash, source_filename, source_file_sha256,
                    period_start, period_end, grouping_mode, environment, dry_run, status,
                    group_count, operation_count,
                    excluded_account_fund_count, excluded_already_billed_count, excluded_other_count, excluded_manual_count,
                    total_gross_cents, total_fee_cents, total_net_cents,
                    created_by_user_id, confirmed_by_user_id, confirmation_method, confirmed_at, emitted_at,
                    loyverse_hook_status, loyverse_hook_meta, summary_json
                ) VALUES (
                    ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?, ?,
                    ?, ?,
                    ?, ?, ?, ?,
                    ?, ?, ?,
                    ?, ?, ?, ?, ?,
                    ?, ?, ?
                )'
            );

            $stmt->execute([
                $businessId,
                $batchData['fiscal_issuer_id'] ?? null,
                $batchHash,
                (string) $batchData['source_filename'],
                (string) $batchData['source_file_sha256'],
                $batchData['period_start'] ?? null,
                $batchData['period_end'] ?? null,
                (string) $batchData['grouping_mode'],
                (string) $batchData['environment'],
                !empty($batchData['dry_run']) ? 1 : 0,
                (string) $batchData['status'],
                (int) $batchData['group_count'],
                (int) $batchData['operation_count'],
                (int) ($batchData['excluded_account_fund_count'] ?? 0),
                (int) ($batchData['excluded_already_billed_count'] ?? 0),
                (int) ($batchData['excluded_other_count'] ?? 0),
                (int) ($batchData['excluded_manual_count'] ?? 0),
                (int) $batchData['total_gross_cents'],
                (int) ($batchData['total_fee_cents'] ?? 0),
                (int) $batchData['total_net_cents'],
                (int) $batchData['created_by_user_id'],
                $batchData['confirmed_by_user_id'] ?? null,
                $batchData['confirmation_method'] ?? null,
                $batchData['confirmed_at'] ?? null,
                $batchData['emitted_at'] ?? null,
                (string) ($batchData['loyverse_hook_status'] ?? 'disabled'),
                isset($batchData['loyverse_hook_meta']) ? json_encode($batchData['loyverse_hook_meta'], JSON_UNESCAPED_UNICODE) : null,
                isset($batchData['summary']) ? json_encode($batchData['summary'], JSON_UNESCAPED_UNICODE) : null,
            ]);

            $batchId = (int) $this->pdo->lastInsertId();

            $itemStmt = $this->pdo->prepare(
                'INSERT INTO billing_batch_items (
                    batch_id, group_key, cbte_tipo, pto_vta, cbte_nro, cbte_fch,
                    gross_cents, fee_cents, net_cents, iva_cents,
                    cae, cae_fch_vto, operation_ids_json, status, error_message, arca_response_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            );

            $driver = (string) $this->pdo->getAttribute(PDO::ATTR_DRIVER_NAME);
            $opInsertSql = $driver === 'sqlite'
                ? 'INSERT OR IGNORE INTO billing_emitted_operations (business_id, operation_id, environment, batch_id, batch_item_id, cbte_nro, cae, amount_cents, source, emitted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
                : 'INSERT IGNORE INTO billing_emitted_operations (business_id, operation_id, environment, batch_id, batch_item_id, cbte_nro, cae, amount_cents, source, emitted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
            $opStmt = $this->pdo->prepare($opInsertSql);

            $isRealEmission = empty($batchData['dry_run']);
            $env = (string) $batchData['environment'];
            $now = date('Y-m-d H:i:s');

            foreach ($items as $item) {
                $opIds = array_values(array_map('strval', $item['operation_ids'] ?? []));
                $itemStmt->execute([
                    $batchId,
                    (string) $item['group_key'],
                    (int) $item['cbte_tipo'],
                    (int) $item['pto_vta'],
                    $item['cbte_nro'] !== null ? (int) $item['cbte_nro'] : null,
                    (string) $item['cbte_fch'],
                    (int) $item['gross_cents'],
                    (int) ($item['fee_cents'] ?? 0),
                    (int) $item['net_cents'],
                    (int) ($item['iva_cents'] ?? 0),
                    $item['cae'] ?? null,
                    $item['cae_fch_vto'] ?? null,
                    json_encode($opIds, JSON_UNESCAPED_UNICODE),
                    (string) $item['status'],
                    $item['error_message'] ?? null,
                    isset($item['arca_response']) ? json_encode($item['arca_response'], JSON_UNESCAPED_UNICODE) : null,
                ]);
                $itemId = (int) $this->pdo->lastInsertId();

                // Solo marcar operation_id como emitidos cuando la emisión fue real y autorizada/recuperada
                if ($isRealEmission && in_array((string) $item['status'], ['authorized', 'recovered'], true)) {
                    foreach ($opIds as $opId) {
                        $opStmt->execute([
                            $businessId,
                            $opId,
                            $env,
                            $batchId,
                            $itemId,
                            $item['cbte_nro'] !== null ? (int) $item['cbte_nro'] : null,
                            $item['cae'] ?? null,
                            (int) $item['gross_cents'],
                            'batch',
                            $now,
                        ]);
                    }
                }
            }

            $this->pdo->commit();
            return $batchId;
        } catch (\Throwable $e) {
            if ($this->pdo->inTransaction()) {
                $this->pdo->rollBack();
            }
            if (str_contains($e->getMessage(), 'uq_billing_batch_hash') || str_contains($e->getMessage(), 'UNIQUE constraint failed: billing_batches')) {
                throw new DuplicateBatchException(
                    "El lote con batch_hash {$batchHash} ya fue registrado previamente."
                );
            }
            throw $e;
        }
    }

    /**
     * Lista historial de lotes del negocio.
     */
    public function listBatches(int $businessId, int $limit = 50): array
    {
        $limit = max(1, min(200, $limit));
        $stmt = $this->pdo->prepare(
            "SELECT id, batch_hash, source_filename, period_start, period_end, grouping_mode,
                    environment, dry_run, status, group_count, operation_count,
                    excluded_account_fund_count, excluded_already_billed_count,
                    total_gross_cents, total_fee_cents, total_net_cents,
                    confirmation_method, confirmed_at, emitted_at, loyverse_hook_status, created_at
               FROM billing_batches
              WHERE business_id = ?
              ORDER BY id DESC
              LIMIT {$limit}"
        );
        $stmt->execute([$businessId]);
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);

        return array_map(static function (array $r): array {
            $r['id'] = (int) $r['id'];
            $r['dry_run'] = (int) $r['dry_run'] === 1;
            $r['group_count'] = (int) $r['group_count'];
            $r['operation_count'] = (int) $r['operation_count'];
            $r['total_gross_cents'] = (int) $r['total_gross_cents'];
            $r['total_fee_cents'] = (int) $r['total_fee_cents'];
            $r['total_net_cents'] = (int) $r['total_net_cents'];
            $r['total_gross_formatted'] = Money::formatCents((int) $r['total_gross_cents']);
            $r['total_net_formatted'] = Money::formatCents((int) $r['total_net_cents']);
            return $r;
        }, $rows ?: []);
    }

    /**
     * Retorna un lote con todos sus items (cbte_nro, cae, cae_fch_vto, operation_ids).
     */
    public function getBatchDetail(int $businessId, int $batchId): ?array
    {
        $stmt = $this->pdo->prepare(
            'SELECT * FROM billing_batches WHERE id = ? AND business_id = ? LIMIT 1'
        );
        $stmt->execute([$batchId, $businessId]);
        $batch = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!$batch) {
            return null;
        }

        $itemStmt = $this->pdo->prepare(
            'SELECT id, group_key, cbte_tipo, pto_vta, cbte_nro, cbte_fch,
                    gross_cents, fee_cents, net_cents, iva_cents,
                    cae, cae_fch_vto, operation_ids_json, status, error_message, created_at
               FROM billing_batch_items
              WHERE batch_id = ?
              ORDER BY id ASC'
        );
        $itemStmt->execute([$batchId]);
        $items = $itemStmt->fetchAll(PDO::FETCH_ASSOC) ?: [];

        $formattedItems = array_map(static function (array $it): array {
            return [
                'id'              => (int) $it['id'],
                'group_key'       => (string) $it['group_key'],
                'cbte_tipo'       => (int) $it['cbte_tipo'],
                'pto_vta'         => (int) $it['pto_vta'],
                'cbte_nro'        => $it['cbte_nro'] !== null ? (int) $it['cbte_nro'] : null,
                'cbte_fch'        => (string) $it['cbte_fch'],
                'gross_cents'     => (int) $it['gross_cents'],
                'fee_cents'       => (int) $it['fee_cents'],
                'net_cents'       => (int) $it['net_cents'],
                'iva_cents'       => (int) $it['iva_cents'],
                'gross_formatted' => Money::formatCents((int) $it['gross_cents']),
                'net_formatted'   => Money::formatCents((int) $it['net_cents']),
                'cae'             => $it['cae'],
                'cae_fch_vto'     => $it['cae_fch_vto'],
                'operation_ids'   => json_decode((string) $it['operation_ids_json'], true) ?: [],
                'status'          => (string) $it['status'],
                'error_message'   => $it['error_message'],
                'created_at'      => $it['created_at'],
            ];
        }, $items);

        return [
            'id'                            => (int) $batch['id'],
            'batch_hash'                    => (string) $batch['batch_hash'],
            'source_filename'               => (string) $batch['source_filename'],
            'source_file_sha256'            => (string) $batch['source_file_sha256'],
            'period_start'                  => $batch['period_start'],
            'period_end'                    => $batch['period_end'],
            'grouping_mode'                 => (string) $batch['grouping_mode'],
            'environment'                   => (string) $batch['environment'],
            'dry_run'                       => (int) $batch['dry_run'] === 1,
            'status'                        => (string) $batch['status'],
            'group_count'                   => (int) $batch['group_count'],
            'operation_count'               => (int) $batch['operation_count'],
            'excluded_account_fund_count'   => (int) $batch['excluded_account_fund_count'],
            'excluded_already_billed_count' => (int) $batch['excluded_already_billed_count'],
            'total_gross_cents'             => (int) $batch['total_gross_cents'],
            'total_fee_cents'               => (int) $batch['total_fee_cents'],
            'total_net_cents'               => (int) $batch['total_net_cents'],
            'total_gross_formatted'         => Money::formatCents((int) $batch['total_gross_cents']),
            'total_net_formatted'           => Money::formatCents((int) $batch['total_net_cents']),
            'confirmation_method'           => $batch['confirmation_method'],
            'confirmed_at'                  => $batch['confirmed_at'],
            'emitted_at'                    => $batch['emitted_at'],
            'loyverse_hook_status'          => (string) $batch['loyverse_hook_status'],
            'loyverse_hook_meta'            => $batch['loyverse_hook_meta'] ? json_decode((string) $batch['loyverse_hook_meta'], true) : null,
            'created_at'                    => $batch['created_at'],
            'items'                         => $formattedItems,
        ];
    }

    /**
     * Genera exportación CSV auditable con separador `;` de los comprobantes del lote.
     */
    public static function formatBatchCsv(array $batchDetail): string
    {
        $out = fopen('php://temp', 'r+');
        if ($out === false) {
            return '';
        }
        fwrite($out, "\xEF\xBB\xBF");
        fputcsv($out, [
            'batch_id', 'batch_hash', 'environment', 'dry_run', 'group_key',
            'pto_vta', 'cbte_tipo', 'cbte_nro', 'cbte_fch',
            'gross_ars', 'net_ars', 'cae', 'cae_fch_vto', 'status', 'operation_ids',
        ], ';');

        foreach ($batchDetail['items'] ?? [] as $it) {
            fputcsv($out, [
                $batchDetail['id'],
                $batchDetail['batch_hash'],
                $batchDetail['environment'],
                $batchDetail['dry_run'] ? 'true' : 'false',
                $it['group_key'],
                $it['pto_vta'],
                $it['cbte_tipo'],
                $it['cbte_nro'] ?? '',
                $it['cbte_fch'],
                $it['gross_formatted'],
                $it['net_formatted'],
                $it['cae'] ?? '',
                $it['cae_fch_vto'] ?? '',
                $it['status'],
                implode(',', $it['operation_ids'] ?? []),
            ], ';');
        }

        rewind($out);
        $csv = (string) stream_get_contents($out);
        fclose($out);
        return $csv;
    }

    private function ensureSchema(): void
    {
        $driver = (string) $this->pdo->getAttribute(PDO::ATTR_DRIVER_NAME);
        if ($driver !== 'sqlite') {
            return;
        }
        $this->pdo->exec(
            'CREATE TABLE IF NOT EXISTS billing_batches (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                business_id INTEGER NOT NULL,
                fiscal_issuer_id INTEGER NULL,
                batch_hash TEXT NOT NULL,
                source_filename TEXT NOT NULL,
                source_file_sha256 TEXT NOT NULL,
                period_start TEXT NULL,
                period_end TEXT NULL,
                grouping_mode TEXT NOT NULL,
                environment TEXT NOT NULL,
                dry_run INTEGER NOT NULL DEFAULT 1,
                status TEXT NOT NULL,
                group_count INTEGER NOT NULL DEFAULT 0,
                operation_count INTEGER NOT NULL DEFAULT 0,
                excluded_account_fund_count INTEGER NOT NULL DEFAULT 0,
                excluded_already_billed_count INTEGER NOT NULL DEFAULT 0,
                excluded_other_count INTEGER NOT NULL DEFAULT 0,
                excluded_manual_count INTEGER NOT NULL DEFAULT 0,
                total_gross_cents INTEGER NOT NULL DEFAULT 0,
                total_fee_cents INTEGER NOT NULL DEFAULT 0,
                total_net_cents INTEGER NOT NULL DEFAULT 0,
                created_by_user_id INTEGER NOT NULL,
                confirmed_by_user_id INTEGER NULL,
                confirmation_method TEXT NULL,
                confirmed_at TEXT NULL,
                emitted_at TEXT NULL,
                loyverse_hook_status TEXT NOT NULL DEFAULT "disabled",
                loyverse_hook_meta TEXT NULL,
                summary_json TEXT NULL,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                UNIQUE (business_id, batch_hash)
            )'
        );
        $this->pdo->exec(
            'CREATE TABLE IF NOT EXISTS billing_batch_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                batch_id INTEGER NOT NULL,
                group_key TEXT NOT NULL,
                cbte_tipo INTEGER NOT NULL,
                pto_vta INTEGER NOT NULL,
                cbte_nro INTEGER NULL,
                cbte_fch TEXT NOT NULL,
                gross_cents INTEGER NOT NULL DEFAULT 0,
                fee_cents INTEGER NOT NULL DEFAULT 0,
                net_cents INTEGER NOT NULL DEFAULT 0,
                iva_cents INTEGER NOT NULL DEFAULT 0,
                cae TEXT NULL,
                cae_fch_vto TEXT NULL,
                operation_ids_json TEXT NOT NULL,
                status TEXT NOT NULL,
                error_message TEXT NULL,
                arca_response_json TEXT NULL,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )'
        );
        $this->pdo->exec(
            'CREATE TABLE IF NOT EXISTS billing_emitted_operations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                business_id INTEGER NOT NULL,
                operation_id TEXT NOT NULL,
                environment TEXT NOT NULL,
                batch_id INTEGER NULL,
                batch_item_id INTEGER NULL,
                cbte_nro INTEGER NULL,
                cae TEXT NULL,
                amount_cents INTEGER NOT NULL DEFAULT 0,
                source TEXT NOT NULL DEFAULT "batch",
                emitted_at TEXT NOT NULL,
                UNIQUE (business_id, operation_id, environment)
            )'
        );
    }
}
