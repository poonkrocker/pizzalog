<?php
namespace Pizzalog\Services;

use Pizzalog\Controllers\SaleController;
use Pizzalog\Core\Database;
use Pizzalog\Repositories\TableSessionRepository;

/**
 * Cierre/cobro de una cuenta de mesa o cuenta diferida (Llevar / Delivery).
 * Convierte los ítems de la sesión en una o varias ventas usando SaleService,
 * descuenta stock y deja la sesión cerrada. Las rondas en cocina permanecen
 * visibles hasta que cocina las marque como entregadas ('served').
 */
class TableCheckoutService
{
    private TableSessionRepository $sessions;
    private SaleService $sales;

    public function __construct()
    {
        $this->sessions = new TableSessionRepository();
        $this->sales    = new SaleService();
    }

    /**
     * @param array $splits  Para dividir: [ ['item_ids'=>[...], 'payment_method'=>'cash'], ... ].
     *                        Vacío = una sola venta con todo.
     * @return int[] ids de las ventas generadas
     * @throws \RuntimeException con mensaje de validación
     */
    public function close(
        int $bid,
        int $userId,
        int $sessionId,
        string $paymentMethod,
        array $splits = [],
        ?int $cashSessionId = null,
        ?string $note = null,
        float $discount = 0.0,
        array $payments = [],
        float $surcharge = 0.0
    ): array {
        $items = $this->sessions->getOrderedItems($bid, $sessionId);
        if ($items === []) {
            $this->sessions->markClosed($bid, $sessionId);
            return [];
        }

        $surcharge = max(0.0, round($surcharge, 2));
        if ($surcharge > 0) {
            $surchargeTag = sprintf('[Recargo +$%s]', number_format($surcharge, 0, ',', '.'));
            $note = $note ? ($note . ' ' . $surchargeTag) : $surchargeTag;
        }

        $validPayments = [];
        foreach ($payments as $p) {
            if (is_array($p) && isset($p['amount']) && is_numeric($p['amount']) && (float) $p['amount'] > 0) {
                $validPayments[] = [
                    'amount'         => round((float) $p['amount'], 2),
                    'payment_method' => (string) ($p['payment_method'] ?? $paymentMethod),
                    'label'          => trim((string) ($p['label'] ?? '')),
                ];
            }
        }

        $groups = $splits === []
            ? [['items' => $items, 'payment_method' => $paymentMethod]]
            : $this->buildSplitGroups($items, $splits);

        $pdo = Database::pdo();

        if ($cashSessionId === null) {
            $csStmt = $pdo->prepare(
                'SELECT id FROM cash_sessions WHERE business_id = ? AND status = "open" ORDER BY opened_at DESC LIMIT 1'
            );
            $csStmt->execute([$bid]);
            $csId = $csStmt->fetchColumn();
            $cashSessionId = $csId !== false ? (int) $csId : null;
        }

        $sessionInfo = $this->sessions->getSession($bid, $sessionId);
        $sessLabel   = mb_strtolower((string) ($sessionInfo['label'] ?? ''));
        $saleChannel = 'dine_in';
        if (str_contains($sessLabel, 'delivery') || str_contains($sessLabel, '🛵')) {
            $saleChannel = 'delivery';
        } elseif (str_contains($sessLabel, 'llevar') || str_contains($sessLabel, '🛍')) {
            $saleChannel = 'takeaway';
        }

        $pdo->beginTransaction();
        try {
            $saleIds = [];
            if ($splits === [] && count($validPayments) > 1) {
                $lines = array_map(static function (array $it): array {
                    return [
                        'product_id'   => $it['product_id'],
                        'variant_id'   => $it['variant_id'] ?? null,
                        'product_name' => $it['name'],
                        'unit_price'   => (float) $it['unit_price'],
                        'quantity'     => (float) $it['qty'],
                        'line_total'   => round((float) $it['qty'] * (float) $it['unit_price'], 2),
                        'track_stock'  => $it['track_stock'],
                    ];
                }, $items);

                $normalizedPayments = array_map(static fn(array $pay): array => [
                    'amount'         => $pay['amount'],
                    'payment_method' => SaleController::normalizePaymentMethod($pay['payment_method']),
                    'label'          => $pay['label'],
                ], $validPayments);

                $primary = $normalizedPayments[0];
                foreach ($normalizedPayments as $pay) {
                    if ($pay['amount'] > $primary['amount']) {
                        $primary = $pay;
                    }
                }

                $subtotal = array_reduce($lines, static fn($acc, $l) => $acc + $l['line_total'], 0.0);
                $sumPayments = round(array_reduce($normalizedPayments, static fn($a, $p) => $a + $p['amount'], 0.0), 2);
                $expectedTotal = max(0.0, round($subtotal - max(0.0, $discount) + $surcharge, 2));
                $overrideTotal = $surcharge > 0
                    ? $expectedTotal
                    : (abs($sumPayments - round($subtotal - max(0.0, $discount), 2)) > 0.01 ? $sumPayments : null);

                $saleIds[] = $this->sales->create(
                    $bid, $userId, $lines, $primary['payment_method'],
                    max(0.0, $discount), $saleChannel, $cashSessionId, null, $note,
                    $sessionId, false, $overrideTotal, null, $normalizedPayments
                );
            } else {
                $remainingDiscount = max(0.0, $discount);
                $surchargeApplied  = false;
                foreach ($groups as $g) {
                    $lines = array_map(static function (array $it): array {
                        return [
                            'product_id'   => $it['product_id'],
                            'variant_id'   => $it['variant_id'] ?? null,
                            'product_name' => $it['name'],
                            'unit_price'   => (float) $it['unit_price'],
                            'quantity'     => (float) $it['qty'],
                            'line_total'   => round((float) $it['qty'] * (float) $it['unit_price'], 2),
                            'track_stock'  => $it['track_stock'],
                        ];
                    }, $g['items']);

                    $groupSubtotal = array_reduce($lines, static fn($acc, $l) => $acc + $l['line_total'], 0.0);
                    $groupDiscount = min($remainingDiscount, $groupSubtotal);
                    $remainingDiscount -= $groupDiscount;

                    $normalizedMethod = SaleController::normalizePaymentMethod(
                        count($validPayments) === 1 ? $validPayments[0]['payment_method'] : $g['payment_method']
                    );

                    $overrideTotal = null;
                    if ($surcharge > 0 && !$surchargeApplied) {
                        $overrideTotal    = max(0.0, round($groupSubtotal - $groupDiscount + $surcharge, 2));
                        $surchargeApplied = true;
                    }

                    $saleIds[] = $this->sales->create(
                        $bid, $userId, $lines, $normalizedMethod,
                        $groupDiscount, $saleChannel, $cashSessionId, null, $note, $sessionId, false, $overrideTotal
                    );
                }
            }

            $this->sessions->markClosed($bid, $sessionId);
            $pdo->commit();
            return $saleIds;
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }
    }

    private function buildSplitGroups(array $items, array $splits): array
    {
        $byId = [];
        foreach ($items as $it) {
            $byId[$it['id']] = $it;
        }

        $seen   = [];
        $groups = [];
        foreach ($splits as $s) {
            $ids = array_map('intval', $s['item_ids'] ?? []);
            if ($ids === []) {
                throw new \RuntimeException('Cada parte de la división debe tener al menos un ítem');
            }
            $groupItems = [];
            foreach ($ids as $id) {
                if (!isset($byId[$id])) {
                    throw new \RuntimeException('El ítem ' . $id . ' no pertenece a la cuenta');
                }
                if (isset($seen[$id])) {
                    throw new \RuntimeException('El ítem ' . $id . ' está repetido en la división');
                }
                $seen[$id]    = true;
                $groupItems[] = $byId[$id];
            }
            $groups[] = [
                'items'          => $groupItems,
                'payment_method' => (string) ($s['payment_method'] ?? 'cash'),
            ];
        }

        if (count($seen) !== count($byId)) {
            throw new \RuntimeException('La división debe cubrir todos los ítems de la cuenta');
        }

        return $groups;
    }
}
