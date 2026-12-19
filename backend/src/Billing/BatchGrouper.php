<?php
declare(strict_types=1);

namespace Pizzalog\Billing;

use DomainException;

/**
 * Motor de filtrado, deduplicación, agrupación y cálculo de batch_hash para lotes Mercado Pago -> ARCA.
 *
 * Reglas:
 *  - Solo `status == "approved"` y `operation_type` en `["pos_payment", "regular_payment"]`.
 *  - Aísla `account_fund` como no facturable por defecto.
 *  - Cruza contra `operation_id` ya emitidos (DB + semilla configurable, default incluye `195544828476`).
 *  - Agrupa en `diario` (default), `mensual` o `por_operacion`.
 *  - Permite excluir o incluir filas manualmente antes de verificar.
 */
final class BatchGrouper
{
    public const DEFAULT_SEED_OPERATION_IDS = ['195544828476'];
    public const ELIGIBLE_STATUSES = ['approved'];
    public const ELIGIBLE_OPERATION_TYPES = ['pos_payment', 'regular_payment'];
    public const ISOLATED_NON_BILLABLE_TYPES = ['account_fund'];
    public const VALID_MODES = ['diario', 'mensual', 'por_operacion'];

    /**
     * @param array<int, array<string, mixed>> $rows Filas normalizadas por MercadoPagoCsvParser
     * @param array{
     *   grouping_mode?: string,
     *   already_emitted_ids?: string[],
     *   seed_operation_ids?: string[],
     *   excluded_operation_ids?: string[],
     *   included_operation_ids?: string[],
     *   environment?: string,
     *   dry_run?: bool,
     *   pto_vta?: int,
     *   cbte_tipo?: int,
     *   source_filename?: string,
     *   source_file_sha256?: string
     * } $options
     * @return array<string, mixed>
     */
    public function build(array $rows, array $options = []): array
    {
        $mode = (string) ($options['grouping_mode'] ?? 'diario');
        if (!in_array($mode, self::VALID_MODES, true)) {
            throw new DomainException("Modo de agrupación inválido: '{$mode}'. Permitidos: diario, mensual, por_operacion.");
        }

        $environment = (string) ($options['environment'] ?? 'homo');
        $dryRun = (bool) ($options['dry_run'] ?? true);
        $ptoVta = (int) ($options['pto_vta'] ?? 1);
        $cbteTipo = (int) ($options['cbte_tipo'] ?? 11); // 11 = Factura C (Monotributo)

        $seedIds = $options['seed_operation_ids'] ?? self::DEFAULT_SEED_OPERATION_IDS;
        $emittedIds = array_merge($seedIds, $options['already_emitted_ids'] ?? []);
        $emittedSet = [];
        foreach ($emittedIds as $id) {
            $trimmed = trim((string) $id);
            if ($trimmed !== '') {
                $emittedSet[$trimmed] = true;
            }
        }

        $manualExcludeSet = [];
        foreach ($options['excluded_operation_ids'] ?? [] as $id) {
            $trimmed = trim((string) $id);
            if ($trimmed !== '') {
                $manualExcludeSet[$trimmed] = true;
            }
        }

        $manualIncludeSet = [];
        foreach ($options['included_operation_ids'] ?? [] as $id) {
            $trimmed = trim((string) $id);
            if ($trimmed !== '') {
                $manualIncludeSet[$trimmed] = true;
            }
        }

        $seenInCsv = [];
        $eligibleRows = [];
        $activeRows = [];
        $excludedAccountFund = [];
        $excludedAlreadyBilled = [];
        $excludedOther = [];
        $excludedManual = [];

        foreach ($rows as $row) {
            $opId = (string) $row['operation_id'];
            $status = (string) $row['status'];
            $opType = (string) $row['operation_type'];
            $grossCents = (int) $row['gross_cents'];

            // Evitar duplicados internos dentro del mismo CSV
            if (isset($seenInCsv[$opId])) {
                $excludedOther[] = $row + ['exclusion_reason' => 'duplicate_in_csv'];
                continue;
            }
            $seenInCsv[$opId] = true;

            // 1. Aislar account_fund explícitamente como no facturable por defecto
            if (in_array($opType, self::ISOLATED_NON_BILLABLE_TYPES, true)) {
                $excludedAccountFund[] = $row + ['exclusion_reason' => 'account_fund'];
                continue;
            }

            // 2. Ya facturada (DB o semilla configurable)
            if (isset($emittedSet[$opId])) {
                $excludedAlreadyBilled[] = $row + ['exclusion_reason' => 'already_billed'];
                continue;
            }

            // 3. Estado distinto de approved
            if (!in_array($status, self::ELIGIBLE_STATUSES, true)) {
                $excludedOther[] = $row + ['exclusion_reason' => 'status_' . ($status !== '' ? $status : 'unknown')];
                continue;
            }

            // 4. Tipo de operación fuera de pos_payment / regular_payment
            if (!in_array($opType, self::ELIGIBLE_OPERATION_TYPES, true)) {
                $excludedOther[] = $row + ['exclusion_reason' => 'operation_type_' . ($opType !== '' ? $opType : 'unknown')];
                continue;
            }

            // 5. Importe bruto <= 0 (reembolsos / contracargos)
            if ($grossCents <= 0) {
                $excludedOther[] = $row + ['exclusion_reason' => 'non_positive_amount'];
                continue;
            }

            // Elegible: evaluar exclusión manual del operador
            $isManuallyExcluded = isset($manualExcludeSet[$opId]) && !isset($manualIncludeSet[$opId]);
            $rowWithFlag = $row + [
                'selected'         => !$isManuallyExcluded,
                'exclusion_reason' => $isManuallyExcluded ? 'manual_exclude' : null,
            ];

            $eligibleRows[] = $rowWithFlag;

            if ($isManuallyExcluded) {
                $excludedManual[] = $rowWithFlag;
            } else {
                $activeRows[] = $rowWithFlag;
            }
        }

        // Agrupar filas activas
        $groupsMap = [];
        $totalGrossCents = 0;
        $totalFeeCents = 0;
        $totalNetCents = 0;
        $periodStart = null;
        $periodEnd = null;

        foreach ($activeRows as $row) {
            $key = match ($mode) {
                'diario'        => (string) $row['date_ymd'],
                'mensual'       => (string) $row['date_ym'],
                'por_operacion' => (string) $row['operation_id'],
            };

            $ymd = (string) $row['date_ymd'];
            if ($periodStart === null || $ymd < $periodStart) {
                $periodStart = $ymd;
            }
            if ($periodEnd === null || $ymd > $periodEnd) {
                $periodEnd = $ymd;
            }

            if (!isset($groupsMap[$key])) {
                $groupsMap[$key] = [
                    'group_key'       => $key,
                    'cbte_fch'        => (string) $row['date_arca'], // última fecha del grupo si es mensual
                    'period_start'    => $ymd,
                    'period_end'      => $ymd,
                    'operation_count' => 0,
                    'gross_cents'     => 0,
                    'fee_cents'       => 0,
                    'net_cents'       => 0,
                    'operation_ids'   => [],
                ];
            }

            $g = &$groupsMap[$key];
            if ($ymd < $g['period_start']) {
                $g['period_start'] = $ymd;
            }
            if ($ymd > $g['period_end']) {
                $g['period_end'] = $ymd;
                $g['cbte_fch'] = (string) $row['date_arca'];
            }
            $g['operation_count']++;
            $g['gross_cents'] += (int) $row['gross_cents'];
            $g['fee_cents'] += (int) $row['fee_cents'];
            $g['net_cents'] += (int) $row['net_cents'];
            $g['operation_ids'][] = (string) $row['operation_id'];
            unset($g);

            $totalGrossCents += (int) $row['gross_cents'];
            $totalFeeCents += (int) $row['fee_cents'];
            $totalNetCents += (int) $row['net_cents'];
        }

        ksort($groupsMap);

        $groups = [];
        foreach ($groupsMap as $g) {
            sort($g['operation_ids'], SORT_STRING);
            $g['gross_formatted'] = Money::formatCents((int) $g['gross_cents']);
            $g['fee_formatted'] = Money::formatCents((int) $g['fee_cents']);
            $g['net_formatted'] = Money::formatCents((int) $g['net_cents']);
            $g['cbte_tipo'] = $cbteTipo;
            $g['pto_vta'] = $ptoVta;
            $groups[] = $g;
        }

        $batchHash = self::computeBatchHash(
            $activeRows,
            $mode,
            $environment,
            $dryRun,
            $ptoVta,
            $cbteTipo
        );

        return [
            'batch_hash'         => $batchHash,
            'source_filename'    => (string) ($options['source_filename'] ?? 'mercado_pago.csv'),
            'source_file_sha256' => (string) ($options['source_file_sha256'] ?? ''),
            'grouping_mode'      => $mode,
            'environment'        => $environment,
            'dry_run'            => $dryRun,
            'pto_vta'            => $ptoVta,
            'cbte_tipo'          => $cbteTipo,
            'period_start'       => $periodStart,
            'period_end'         => $periodEnd,
            'summary'            => [
                'group_count'                   => count($groups),
                'operation_count'               => count($activeRows),
                'eligible_total_count'          => count($eligibleRows),
                'total_gross_cents'             => $totalGrossCents,
                'total_fee_cents'               => $totalFeeCents,
                'total_net_cents'               => $totalNetCents,
                'total_gross_formatted'         => Money::formatCents($totalGrossCents),
                'total_fee_formatted'           => Money::formatCents($totalFeeCents),
                'total_net_formatted'           => Money::formatCents($totalNetCents),
                'excluded_account_fund_count'   => count($excludedAccountFund),
                'excluded_account_fund_cents'   => self::sumCents($excludedAccountFund, 'gross_cents'),
                'excluded_already_billed_count' => count($excludedAlreadyBilled),
                'excluded_already_billed_cents' => self::sumCents($excludedAlreadyBilled, 'gross_cents'),
                'excluded_other_count'          => count($excludedOther),
                'excluded_manual_count'         => count($excludedManual),
            ],
            'groups'        => $groups,
            'eligible_rows' => $eligibleRows,
            'excluded'      => [
                'account_fund'   => $excludedAccountFund,
                'already_billed' => $excludedAlreadyBilled,
                'other'          => $excludedOther,
                'manual'         => $excludedManual,
            ],
        ];
    }

    /**
     * Hash determinístico del lote: bloquea emisiones duplicadas del mismo conjunto de operaciones.
     *
     * @param array<int, array<string, mixed>> $activeRows
     */
    public static function computeBatchHash(
        array $activeRows,
        string $groupingMode,
        string $environment,
        bool $dryRun,
        int $ptoVta,
        int $cbteTipo
    ): string {
        $canonicalOps = [];
        foreach ($activeRows as $r) {
            $canonicalOps[] = sprintf(
                '%s|%s|%d|%d',
                (string) $r['operation_id'],
                (string) $r['date_ymd'],
                (int) $r['gross_cents'],
                (int) $r['net_cents']
            );
        }
        sort($canonicalOps, SORT_STRING);

        $payload = json_encode([
            'v'             => 1,
            'env'           => $environment,
            'dry_run'       => $dryRun,
            'mode'          => $groupingMode,
            'pto_vta'       => $ptoVta,
            'cbte_tipo'     => $cbteTipo,
            'operations'    => $canonicalOps,
        ], JSON_UNESCAPED_SLASHES);

        return hash('sha256', (string) $payload);
    }

    /**
     * @param array<int, array<string, mixed>> $rows
     */
    private static function sumCents(array $rows, string $field): int
    {
        $sum = 0;
        foreach ($rows as $r) {
            $sum += (int) ($r[$field] ?? 0);
        }
        return $sum;
    }
}
