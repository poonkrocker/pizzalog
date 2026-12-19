<?php
declare(strict_types=1);

namespace Pizzalog\Billing;

use PDO;

/**
 * Adaptador opcional (DESACTIVADO por defecto) para cruzar el lote facturado
 * con registros cerrados de ventas / Loyverse y Cost Engine en modo estrictamente solo-lectura.
 *
 * Garantía: NUNCA modifica, actualiza ni elimina ventas ya cerradas en `sales`.
 */
final class LoyverseCostEngineHook
{
    private bool $enabled;
    private PDO $pdo;

    public function __construct(PDO $pdo, bool $enabled = false)
    {
        $this->pdo = $pdo;
        $this->enabled = $enabled;
    }

    public function isEnabled(): bool
    {
        return $this->enabled;
    }

    /**
     * Ejecuta la conciliación de solo lectura contra `sales` para el rango del lote.
     *
     * @return array{status: string, meta: array<string, mixed>}
     */
    public function reconcileReadOnly(
        int $businessId,
        ?string $periodStart,
        ?string $periodEnd,
        int $billedGrossCents,
        int $billedNetCents
    ): array {
        if (!$this->enabled) {
            return [
                'status' => 'disabled',
                'meta'   => ['enabled' => false, 'read_only' => true],
            ];
        }

        if ($periodStart === null || $periodEnd === null) {
            return [
                'status' => 'skipped_no_period',
                'meta'   => ['enabled' => true, 'read_only' => true],
            ];
        }

        try {
            $stmt = $this->pdo->prepare(
                "SELECT COUNT(*) AS cnt, COALESCE(SUM(ROUND(total * 100)), 0) AS total_cents
                   FROM sales
                  WHERE business_id = ?
                    AND status = 'completed'
                    AND DATE(created_at) BETWEEN ? AND ?"
            );
            $stmt->execute([$businessId, $periodStart, $periodEnd]);
            $row = $stmt->fetch(PDO::FETCH_ASSOC) ?: ['cnt' => 0, 'total_cents' => 0];

            $closedSalesCount = (int) ($row['cnt'] ?? 0);
            $closedSalesCents = (int) ($row['total_cents'] ?? 0);
            $deltaCents = $billedGrossCents - $closedSalesCents;

            return [
                'status' => 'reconciled_readonly',
                'meta'   => [
                    'enabled'                   => true,
                    'read_only'                 => true,
                    'period_start'              => $periodStart,
                    'period_end'                => $periodEnd,
                    'closed_sales_count'        => $closedSalesCount,
                    'closed_sales_total_cents'  => $closedSalesCents,
                    'closed_sales_total_ars'    => Money::formatCents($closedSalesCents),
                    'billed_gross_cents'        => $billedGrossCents,
                    'billed_net_cents'          => $billedNetCents,
                    'delta_vs_closed_cents'     => $deltaCents,
                    'delta_vs_closed_ars'       => Money::formatCents($deltaCents),
                    'reconciled_at'             => date('Y-m-d H:i:s'),
                ],
            ];
        } catch (\Throwable $e) {
            return [
                'status' => 'error_non_blocking',
                'meta'   => [
                    'enabled'   => true,
                    'read_only' => true,
                    'error'     => $e->getMessage(),
                ],
            ];
        }
    }
}
