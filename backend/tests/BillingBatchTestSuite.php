<?php
/**
 * Pizzalog — Suite de Pruebas Unitarias: Facturación en Lotes (CSV Mercado Pago -> ARCA)
 * Cubre:
 *   1. Aritmética decimal exacta en centavos (Money, sin flotantes)
 *   2. Parser CSV Mercado Pago (separador ';', BOM, DD/MM/YYYY HH:MM:SS)
 *   3. Agrupador (approved, pos_payment/regular_payment, aislamiento account_fund,
 *      semilla 195544828476, modos diario/mensual/por_operacion, exclusión manual)
 *   4. Guardas de idempotencia (batch_hash único, operation_id ya emitidos, dry_run)
 *   5. Cliente WSFEv1 secuencial y recuperación automática vía FECompConsultar ante timeout
 *   6. Auth/Roles/TOTP y Hook opcional Loyverse solo-lectura
 *
 * Ejecutar:
 *   php backend/tests/BillingBatchTestSuite.php
 */
declare(strict_types=1);

require_once __DIR__ . '/../src/Billing/Money.php';
require_once __DIR__ . '/../src/Billing/MercadoPagoCsvParser.php';
require_once __DIR__ . '/../src/Billing/BatchGrouper.php';
require_once __DIR__ . '/../src/Billing/SoapTransportInterface.php';
require_once __DIR__ . '/../src/Billing/CurlSoapTransport.php';
require_once __DIR__ . '/../src/Billing/ArcaWsfeClient.php';
require_once __DIR__ . '/../src/Billing/BillingBatchRepository.php';
require_once __DIR__ . '/../src/Billing/BillingAuth.php';
require_once __DIR__ . '/../src/Billing/LoyverseCostEngineHook.php';

use Pizzalog\Billing\ArcaWsfeClient;
use Pizzalog\Billing\BatchGrouper;
use Pizzalog\Billing\BillingAuth;
use Pizzalog\Billing\BillingBatchRepository;
use Pizzalog\Billing\DuplicateBatchException;
use Pizzalog\Billing\LoyverseCostEngineHook;
use Pizzalog\Billing\MercadoPagoCsvParser;
use Pizzalog\Billing\Money;
use Pizzalog\Billing\SoapTimeoutException;
use Pizzalog\Billing\SoapTransportInterface;

$passed = 0;
$failed = 0;

function assertTest(string $description, bool $condition): void
{
    global $passed, $failed;
    if ($condition) {
        echo "  [OK] {$description}\n";
        $passed++;
    } else {
        echo "  [FAIL] {$description}\n";
        $failed++;
    }
}

echo "=== 1. ARITMÉTICA DECIMAL EXACTA (MONEY / CENTAVOS) ===\n";
assertTest('Parsea formato AR con coma decimal "1234,56" -> 123456', Money::parseToCents('1234,56') === 123456);
assertTest('Parsea formato AR con miles y coma "12.345,67" -> 1234567', Money::parseToCents('12.345,67') === 1234567);
assertTest('Parsea formato punto decimal "0.10" + "0.20" === 30 sin drift flotante', (Money::parseToCents('0.10') + Money::parseToCents('0.20')) === 30);
assertTest('Formatea 30 centavos a "0.30"', Money::formatArcaDecimal(30) === '0.30');
assertTest('Parsea negativo "-450,5" -> -45050', Money::parseToCents('-450,5') === -45050);
assertTest('Redondeo exacto half-up "10,005" -> 1001', Money::parseToCents('10,005') === 1001);

echo "\n=== 2. PARSER CSV MERCADO PAGO (SEPARADOR ';' Y DD/MM/YYYY HH:MM:SS) ===\n";
$sampleCsv = "\xEF\xBB\xBF" . implode("\n", [
    'operation_id;date_created;status;operation_type;transaction_amount;mercadopago_fee;net_received_amount;reason',
    '195544828476;01/11/2026 20:15:00;approved;pos_payment;15.000,00;750,00;14.250,00;Pizza seed ya facturada',
    '200000000001;01/11/2026 21:00:10;approved;pos_payment;12.500,50;625,00;11.875,50;Muzzarella',
    '200000000002;01/11/2026 22:10:00;approved;regular_payment;8.000,00;400,00;7.600,00;Delivery QR',
    '200000000003;02/11/2026 19:30:00;approved;account_fund;50.000,00;0,00;50.000,00;Fondeo cuenta',
    '200000000004;02/11/2026 20:45:00;rejected;pos_payment;9.000,00;0,00;0,00;Tarjeta rechazada',
    '200000000005;03/12/2026 21:15:30;approved;pos_payment;10.000,00;500,00;9.500,00;Diciembre',
]);

$parser = new MercadoPagoCsvParser();
$parsed = $parser->parse($sampleCsv);
assertTest('Lee 6 filas de datos removiendo BOM', $parsed['total_rows_read'] === 6 && count($parsed['rows']) === 6);
assertTest('Parsea fecha DD/MM/YYYY HH:MM:SS -> Ymd 20261101', $parsed['rows'][1]['date_arca'] === '20261101');
assertTest('Calcula centavos exactos para 12.500,50 -> 1250050', $parsed['rows'][1]['gross_cents'] === 1250050);
assertTest('Genera SHA-256 del archivo fuente', strlen($parsed['source_file_sha256']) === 64);

echo "\n=== 3. AGRUPADOR Y FILTROS (DIARIO, MENSUAL, POR_OPERACION) ===\n";
$grouper = new BatchGrouper();

$planDiario = $grouper->build($parsed['rows'], [
    'grouping_mode' => 'diario',
    'environment'   => 'homo',
    'dry_run'       => true,
    'pto_vta'       => 4,
    'cbte_tipo'     => 11,
]);

assertTest('Aísla 1 operación account_fund como no facturable', $planDiario['summary']['excluded_account_fund_count'] === 1);
assertTest('Excluye semilla 195544828476 como ya facturada', $planDiario['summary']['excluded_already_billed_count'] === 1);
assertTest('Excluye operación rejected en excluded_other', $planDiario['summary']['excluded_other_count'] === 1);
assertTest('Deja 3 operaciones elegibles (2 del 01/11 + 1 del 03/12)', $planDiario['summary']['operation_count'] === 3);
assertTest('Modo diario genera 2 comprobantes (2026-11-01 y 2026-12-03)', $planDiario['summary']['group_count'] === 2);
assertTest('Suma bruta exacta: 12500.50 + 8000.00 + 10000.00 = 30500.50', $planDiario['summary']['total_gross_cents'] === 3050050);
assertTest('Suma neta exacta: 11875.50 + 7600.00 + 9500.00 = 28975.50', $planDiario['summary']['total_net_cents'] === 2897550);

$planMensual = $grouper->build($parsed['rows'], ['grouping_mode' => 'mensual']);
assertTest('Modo mensual agrupa en 2026-11 y 2026-12', count($planMensual['groups']) === 2 && $planMensual['groups'][0]['group_key'] === '2026-11');

$planPorOp = $grouper->build($parsed['rows'], ['grouping_mode' => 'por_operacion']);
assertTest('Modo por_operacion genera 3 comprobantes individuales', count($planPorOp['groups']) === 3);

$planManualExcl = $grouper->build($parsed['rows'], [
    'grouping_mode'          => 'diario',
    'excluded_operation_ids' => ['200000000002'],
]);
assertTest('Exclusión manual reduce operaciones a 2 y cambia batch_hash', $planManualExcl['summary']['operation_count'] === 2 && $planManualExcl['batch_hash'] !== $planDiario['batch_hash']);

// Determinismo del batch_hash independientemente del orden de filas
$reversedRows = array_reverse($parsed['rows']);
$planReversed = $grouper->build($reversedRows, [
    'grouping_mode' => 'diario',
    'environment'   => 'homo',
    'dry_run'       => true,
    'pto_vta'       => 4,
    'cbte_tipo'     => 11,
]);
assertTest('batch_hash es determinístico sin importar el orden de las filas CSV', $planReversed['batch_hash'] === $planDiario['batch_hash']);

echo "\n=== 4. GUARDAS DE IDEMPOTENCIA Y PERSISTENCIA (SQLITE IN-MEMORY) ===\n";
$pdo = new PDO('sqlite::memory:');
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$repo = new BillingBatchRepository($pdo);

$wsfe = new ArcaWsfeClient();
$dryItems = $wsfe->emitGroupsSequentially($planDiario['groups'], [
    'pto_vta'     => 4,
    'cbte_tipo'   => 11,
    'environment' => 'homo',
    'dry_run'     => true,
]);
assertTest('Dry run genera 2 comprobantes simulados con prefijo DRY', count($dryItems) === 2 && str_starts_with((string) $dryItems[0]['cae'], 'DRY'));

$batchId = $repo->saveBatchWithItems([
    'business_id'        => 1,
    'batch_hash'         => $planDiario['batch_hash'],
    'source_filename'    => 'mp_nov.csv',
    'source_file_sha256' => $parsed['source_file_sha256'],
    'period_start'       => $planDiario['period_start'],
    'period_end'         => $planDiario['period_end'],
    'grouping_mode'      => 'diario',
    'environment'        => 'homo',
    'dry_run'            => true,
    'status'             => 'completed',
    'group_count'        => $planDiario['summary']['group_count'],
    'operation_count'    => $planDiario['summary']['operation_count'],
    'total_gross_cents'  => $planDiario['summary']['total_gross_cents'],
    'total_net_cents'    => $planDiario['summary']['total_net_cents'],
    'created_by_user_id' => 1,
], $dryItems);
assertTest('Persiste lote en historial con ID > 0', $batchId > 0);

$duplicateBlocked = false;
try {
    $repo->saveBatchWithItems([
        'business_id'        => 1,
        'batch_hash'         => $planDiario['batch_hash'],
        'source_filename'    => 'mp_nov.csv',
        'source_file_sha256' => $parsed['source_file_sha256'],
        'grouping_mode'      => 'diario',
        'environment'        => 'homo',
        'dry_run'            => true,
        'status'             => 'completed',
        'group_count'        => 2,
        'operation_count'    => 3,
        'total_gross_cents'  => 3050050,
        'total_net_cents'    => 2897550,
        'created_by_user_id' => 1,
    ], $dryItems);
} catch (DuplicateBatchException) {
    $duplicateBlocked = true;
}
assertTest('Bloquea re-emisión del mismo batch_hash con DuplicateBatchException', $duplicateBlocked);
assertTest('Dry run no contamina tabla billing_emitted_operations', count($repo->getEmittedOperationIds(1, 'homo')) === 0);

$detail = $repo->getBatchDetail(1, $batchId);
$csvExport = BillingBatchRepository::formatBatchCsv($detail ?? []);
assertTest('Exportación CSV incluye batch_hash, CAE y operation_ids', str_contains($csvExport, $planDiario['batch_hash']) && str_contains($csvExport, '200000000001'));

echo "\n=== 5. WSFEv1 SECUENCIAL + RECUPERACIÓN FECompConsultar ANTE TIMEOUT ===\n";
final class FakeArcaTransport implements SoapTransportInterface
{
    public int $calls = 0;
    public function postSoap(string $url, string $soapAction, string $xmlEnvelope, int $timeoutSeconds = 25): string
    {
        $this->calls++;
        if (str_contains($soapAction, 'FECompUltimoAutorizado')) {
            return '<Envelope><Body><FECompUltimoAutorizadoResponse><FECompUltimoAutorizadoResult><CbteNro>100</CbteNro></FECompUltimoAutorizadoResult></FECompUltimoAutorizadoResponse></Body></Envelope>';
        }
        if (str_contains($soapAction, 'FECAESolicitar')) {
            // Primer comprobante (#101): OK directo; Segundo (#102): simula timeout
            if (str_contains($xmlEnvelope, '<CbteDesde>101</CbteDesde>')) {
                return '<Envelope><Body><FECAESolicitarResponse><FECAESolicitarResult><FeDetResp><FECAEDetResponse><Resultado>A</Resultado><CAE>74123456789012</CAE><CAEFchVto>20261115</CAEFchVto></FECAEDetResponse></FeDetResp></FECAESolicitarResult></FECAESolicitarResponse></Body></Envelope>';
            }
            throw new SoapTimeoutException('Simulated network timeout on #102');
        }
        if (str_contains($soapAction, 'FECompConsultar')) {
            return '<Envelope><Body><FECompConsultarResponse><FECompConsultarResult><ResultGet><CodAutorizacion>74999999999999</CodAutorizacion><FchVto>20261213</FchVto><ImpTotal>10000.00</ImpTotal><CbteFch>20261203</CbteFch></ResultGet></FECompConsultarResult></FECompConsultarResponse></Body></Envelope>';
        }
        throw new \RuntimeException('Unexpected SOAP action: ' . $soapAction);
    }
}

$wsfeFake = new ArcaWsfeClient(new FakeArcaTransport());
$realItems = $wsfeFake->emitGroupsSequentially($planDiario['groups'], [
    'token'       => 'tok',
    'sign'        => 'sgn',
    'cuit'        => '20123456789',
    'pto_vta'     => 4,
    'cbte_tipo'   => 11,
    'environment' => 'homo',
    'dry_run'     => false,
]);

assertTest('Emite #101 autorizado secuencialmente con CAE real', $realItems[0]['cbte_nro'] === 101 && $realItems[0]['status'] === 'authorized' && $realItems[0]['cae'] === '74123456789012');
assertTest('Recupera #102 automáticamente vía FECompConsultar tras SoapTimeoutException', $realItems[1]['cbte_nro'] === 102 && $realItems[1]['status'] === 'recovered' && $realItems[1]['cae'] === '74999999999999');

// Guardar emisión real y verificar que operation_ids quedan bloqueados para futuras corridas
$realBatchHash = BatchGrouper::computeBatchHash($planDiario['eligible_rows'], 'diario', 'homo', false, 4, 11);
$repo->saveBatchWithItems([
    'business_id'        => 1,
    'batch_hash'         => $realBatchHash,
    'source_filename'    => 'mp_nov.csv',
    'source_file_sha256' => $parsed['source_file_sha256'],
    'grouping_mode'      => 'diario',
    'environment'        => 'homo',
    'dry_run'            => false,
    'status'             => 'completed',
    'group_count'        => 2,
    'operation_count'    => 3,
    'total_gross_cents'  => 3050050,
    'total_net_cents'    => 2897550,
    'created_by_user_id' => 1,
], $realItems);

$emittedAfterReal = $repo->getEmittedOperationIds(1, 'homo');
assertTest('Emisión real registra los 3 operation_id como ya emitidos', count($emittedAfterReal) === 3);

$recheck = $grouper->build($parsed['rows'], [
    'already_emitted_ids' => $emittedAfterReal,
    'environment'         => 'homo',
    'dry_run'             => false,
]);
assertTest('Siguiente pasada detecta 0 operaciones nuevas y 4 ya facturadas (3 DB + 1 semilla)', $recheck['summary']['operation_count'] === 0 && $recheck['summary']['excluded_already_billed_count'] === 4);

echo "\n=== 6. AUTH ROLES, TOTP Y HOOK LOYVERSE SOLO-LECTURA ===\n";
$totpSecret = 'JBSWY3DPEHPK3PXP';
$fixedTs = 1700000000;
$expectedCode = BillingAuth::generateTotpCode(BillingAuth::base32Decode($totpSecret), (int) floor($fixedTs / 30));
assertTest('Valida código TOTP RFC 6238 vigente', BillingAuth::verifyTotp($totpSecret, $expectedCode, $fixedTs));
assertTest('Rechaza código TOTP incorrecto', !BillingAuth::verifyTotp($totpSecret, '000000', $fixedTs));
assertTest('Autoriza rol admin y rechaza rol cashier', BillingAuth::isRoleAuthorized('admin', null, ['admin', 'manager']) && !BillingAuth::isRoleAuthorized('cashier', null, ['admin', 'manager']));

$hookOff = new LoyverseCostEngineHook($pdo, false);
$hookRes = $hookOff->reconcileReadOnly(1, '2026-11-01', '2026-11-30', 3050050, 2897550);
assertTest('Hook Loyverse/Cost Engine permanece desactivado por defecto', $hookRes['status'] === 'disabled');

echo "\n=== RESUMEN ===\n";
echo "Pasadas: {$passed}\n";
echo "Falladas: {$failed}\n";
exit($failed > 0 ? 1 : 0);
