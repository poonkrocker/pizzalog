<?php
declare(strict_types=1);

namespace Pizzalog\Billing;

/**
 * Cliente WSFEv1 de ARCA:
 *  - FECompUltimoAutorizado -> FECAESolicitar secuencial (uno a uno para mantener numeración exacta)
 *  - Recuperación automática vía FECompConsultar ante timeouts de red
 *  - Modo dry_run y homo por defecto; prod requiere bandera explícita en entorno
 */
final class ArcaWsfeClient
{
    public const URL_HOMO = 'https://wswhomo.afip.gov.ar/wsfev1/service.asmx';
    public const URL_PROD = 'https://servicios1.afip.gov.ar/wsfev1/service.asmx';
    public const NS = 'http://ar.gov.afip.dif.FEV1/';

    private SoapTransportInterface $transport;

    public function __construct(?SoapTransportInterface $transport = null)
    {
        $this->transport = $transport ?? new CurlSoapTransport();
    }

    /**
     * Consulta el último número de comprobante autorizado para (ptoVta, cbteTipo).
     */
    public function feCompUltimoAutorizado(
        string $token,
        string $sign,
        string $cuit,
        int $ptoVta,
        int $cbteTipo,
        string $environment = 'homo'
    ): int {
        $body = '<FECompUltimoAutorizado xmlns="' . self::NS . '">'
            . $this->authXml($token, $sign, $cuit)
            . '<PtoVta>' . $ptoVta . '</PtoVta>'
            . '<CbteTipo>' . $cbteTipo . '</CbteTipo>'
            . '</FECompUltimoAutorizado>';

        $respXml = $this->transport->postSoap(
            $this->endpoint($environment),
            self::NS . 'FECompUltimoAutorizado',
            $this->wrapSoap($body)
        );

        $xml = $this->loadXml($respXml);
        $this->assertNoErrors($xml, 'FECompUltimoAutorizado');

        $nodes = $xml->xpath('//*[local-name()="CbteNro"]');
        if (!is_array($nodes) || !isset($nodes[0])) {
            throw new ArcaException('FECompUltimoAutorizado no devolvió CbteNro.');
        }
        return (int) trim((string) $nodes[0]);
    }

    /**
     * Solicita CAE para un comprobante individual (Consumidor Final por defecto, Factura C = 11 o B = 6).
     *
     * @param array{
     *   pto_vta: int,
     *   cbte_tipo: int,
     *   cbte_nro: int,
     *   cbte_fch: string,
     *   gross_cents: int,
     *   concepto?: int,
     *   doc_tipo?: int,
     *   doc_nro?: int,
     *   condicion_iva_receptor?: int
     * } $invoice
     * @return array{cbte_nro: int, cae: string, cae_fch_vto: string, resultado: string, observaciones: string[]}
     */
    public function feCaeSolicitar(
        string $token,
        string $sign,
        string $cuit,
        array $invoice,
        string $environment = 'homo'
    ): array {
        $ptoVta = (int) $invoice['pto_vta'];
        $cbteTipo = (int) $invoice['cbte_tipo'];
        $cbteNro = (int) $invoice['cbte_nro'];
        $cbteFch = (string) $invoice['cbte_fch']; // YYYYMMDD
        $concepto = (int) ($invoice['concepto'] ?? 1); // 1 = Productos
        $docTipo = (int) ($invoice['doc_tipo'] ?? 99); // 99 = Consumidor Final sin identificar
        $docNro = (int) ($invoice['doc_nro'] ?? 0);
        $condIva = (int) ($invoice['condicion_iva_receptor'] ?? 5); // 5 = Consumidor Final (RG 5616)

        $totalCents = (int) $invoice['gross_cents'];
        $impTotal = Money::formatArcaDecimal($totalCents);

        // Factura C (11): ImpNeto = ImpTotal, ImpIVA = 0.00 (Monotributo)
        // Factura B (6): 21% IVA discriminado internamente en centavos exactos
        $ivaXml = '';
        if ($cbteTipo === 6) {
            $netCents = (int) round($totalCents * 100 / 121);
            $ivaCents = $totalCents - $netCents;
            $impNeto = Money::formatArcaDecimal($netCents);
            $impIva = Money::formatArcaDecimal($ivaCents);
            $ivaXml = '<Iva><AlicIva>'
                . '<Id>5</Id>' // 21%
                . '<BaseImp>' . $impNeto . '</BaseImp>'
                . '<Importe>' . $impIva . '</Importe>'
                . '</AlicIva></Iva>';
        } else {
            $impNeto = $impTotal;
            $impIva = '0.00';
        }

        $body = '<FECAESolicitar xmlns="' . self::NS . '">'
            . $this->authXml($token, $sign, $cuit)
            . '<FeCAEReq>'
            . '<FeCabReq>'
            . '<CantReg>1</CantReg>'
            . '<PtoVta>' . $ptoVta . '</PtoVta>'
            . '<CbteTipo>' . $cbteTipo . '</CbteTipo>'
            . '</FeCabReq>'
            . '<FeDetReq><FECAEDetRequest>'
            . '<Concepto>' . $concepto . '</Concepto>'
            . '<DocTipo>' . $docTipo . '</DocTipo>'
            . '<DocNro>' . $docNro . '</DocNro>'
            . '<CbteDesde>' . $cbteNro . '</CbteDesde>'
            . '<CbteHasta>' . $cbteNro . '</CbteHasta>'
            . '<CbteFch>' . htmlspecialchars($cbteFch, ENT_XML1) . '</CbteFch>'
            . '<ImpTotal>' . $impTotal . '</ImpTotal>'
            . '<ImpTotConc>0.00</ImpTotConc>'
            . '<ImpNeto>' . $impNeto . '</ImpNeto>'
            . '<ImpOpEx>0.00</ImpOpEx>'
            . '<ImpTrib>0.00</ImpTrib>'
            . '<ImpIVA>' . $impIva . '</ImpIVA>'
            . '<MonId>PES</MonId>'
            . '<MonCotiz>1</MonCotiz>'
            . '<CondicionIVAReceptorId>' . $condIva . '</CondicionIVAReceptorId>'
            . $ivaXml
            . '</FECAEDetRequest></FeDetReq>'
            . '</FeCAEReq>'
            . '</FECAESolicitar>';

        $respXml = $this->transport->postSoap(
            $this->endpoint($environment),
            self::NS . 'FECAESolicitar',
            $this->wrapSoap($body)
        );

        $xml = $this->loadXml($respXml);
        $this->assertNoErrors($xml, 'FECAESolicitar');

        $detNodes = $xml->xpath('//*[local-name()="FECAEDetResponse"]');
        if (!is_array($detNodes) || !isset($detNodes[0])) {
            throw new ArcaException('FECAESolicitar no devolvió FECAEDetResponse.');
        }

        $det = $detNodes[0];
        $resultado = trim((string) ($det->Resultado ?? ''));
        $cae = trim((string) ($det->CAE ?? ''));
        $caeVto = trim((string) ($det->CAEFchVto ?? ''));

        $obs = [];
        foreach ($det->xpath('.//*[local-name()="Obs"]') ?: [] as $o) {
            $obs[] = trim((string) ($o->Code ?? '')) . ': ' . trim((string) ($o->Msg ?? ''));
        }

        if ($resultado !== 'A' || $cae === '') {
            $detail = $obs !== [] ? implode(' | ', $obs) : "Resultado={$resultado}";
            throw new ArcaException("ARCA rechazó el comprobante #{$cbteNro}: {$detail}");
        }

        return [
            'cbte_nro'      => $cbteNro,
            'cae'           => $cae,
            'cae_fch_vto'   => $caeVto,
            'resultado'     => $resultado,
            'observaciones' => $obs,
        ];
    }

    /**
     * Consulta un comprobante puntual en ARCA (usado para recuperación ante timeouts).
     *
     * @return array{cbte_nro: int, cae: string, cae_fch_vto: string, imp_total_cents: int, cbte_fch: string}|null
     */
    public function feCompConsultar(
        string $token,
        string $sign,
        string $cuit,
        int $ptoVta,
        int $cbteTipo,
        int $cbteNro,
        string $environment = 'homo'
    ): ?array {
        $body = '<FECompConsultar xmlns="' . self::NS . '">'
            . $this->authXml($token, $sign, $cuit)
            . '<FeCompConsReq>'
            . '<CbteTipo>' . $cbteTipo . '</CbteTipo>'
            . '<CbteNro>' . $cbteNro . '</CbteNro>'
            . '<PtoVta>' . $ptoVta . '</PtoVta>'
            . '</FeCompConsReq>'
            . '</FECompConsultar>';

        $respXml = $this->transport->postSoap(
            $this->endpoint($environment),
            self::NS . 'FECompConsultar',
            $this->wrapSoap($body)
        );

        $xml = $this->loadXml($respXml);
        $resultNodes = $xml->xpath('//*[local-name()="ResultGet"]');
        if (!is_array($resultNodes) || !isset($resultNodes[0])) {
            return null;
        }

        $res = $resultNodes[0];
        $cae = trim((string) ($res->CodAutorizacion ?? ''));
        if ($cae === '') {
            return null;
        }

        return [
            'cbte_nro'        => $cbteNro,
            'cae'             => $cae,
            'cae_fch_vto'     => trim((string) ($res->FchVto ?? '')),
            'imp_total_cents' => Money::parseToCents((string) ($res->ImpTotal ?? '0')),
            'cbte_fch'        => trim((string) ($res->CbteFch ?? '')),
        ];
    }

    /**
     * Emite secuencialmente todos los grupos del lote.
     * - Si $dryRun === true: simula CAE y numeración sin contactar a ARCA.
     * - Si $dryRun === false: ejecuta FECompUltimoAutorizado -> FECAESolicitar uno a uno,
     *   con recuperación automática vía FECompConsultar ante SoapTimeoutException.
     *
     * @param array<int, array<string, mixed>> $groups
     * @param array{
     *   token?: string,
     *   sign?: string,
     *   cuit?: string,
     *   pto_vta: int,
     *   cbte_tipo: int,
     *   environment: string,
     *   dry_run: bool
     * } $ctx
     * @return array<int, array<string, mixed>>
     */
    public function emitGroupsSequentially(array $groups, array $ctx): array
    {
        $dryRun = (bool) ($ctx['dry_run'] ?? true);
        $ptoVta = (int) ($ctx['pto_vta'] ?? 1);
        $cbteTipo = (int) ($ctx['cbte_tipo'] ?? 11);
        $env = (string) ($ctx['environment'] ?? 'homo');

        if ($dryRun) {
            $results = [];
            $seq = 1;
            $vto = date('Ymd', strtotime('+10 days'));
            foreach ($groups as $g) {
                $simCae = 'DRY' . str_pad((string) $seq, 11, '0', STR_PAD_LEFT);
                $results[] = [
                    'group_key'     => (string) $g['group_key'],
                    'cbte_tipo'     => $cbteTipo,
                    'pto_vta'       => $ptoVta,
                    'cbte_nro'      => $seq,
                    'cbte_fch'      => (string) $g['cbte_fch'],
                    'gross_cents'   => (int) $g['gross_cents'],
                    'fee_cents'     => (int) ($g['fee_cents'] ?? 0),
                    'net_cents'     => (int) $g['net_cents'],
                    'iva_cents'     => 0,
                    'cae'           => $simCae,
                    'cae_fch_vto'   => $vto,
                    'operation_ids' => $g['operation_ids'],
                    'status'        => 'dry_run',
                    'error_message' => null,
                    'arca_response' => ['mode' => 'dry_run', 'simulated' => true],
                ];
                $seq++;
            }
            return $results;
        }

        $token = (string) ($ctx['token'] ?? '');
        $sign = (string) ($ctx['sign'] ?? '');
        $cuit = (string) ($ctx['cuit'] ?? '');

        $lastNro = $this->feCompUltimoAutorizado($token, $sign, $cuit, $ptoVta, $cbteTipo, $env);
        $results = [];

        foreach ($groups as $g) {
            $nextNro = $lastNro + 1;
            $payload = [
                'pto_vta'     => $ptoVta,
                'cbte_tipo'   => $cbteTipo,
                'cbte_nro'    => $nextNro,
                'cbte_fch'    => (string) $g['cbte_fch'],
                'gross_cents' => (int) $g['gross_cents'],
            ];

            try {
                $auth = $this->feCaeSolicitar($token, $sign, $cuit, $payload, $env);
                $lastNro = $nextNro;
                $results[] = [
                    'group_key'     => (string) $g['group_key'],
                    'cbte_tipo'     => $cbteTipo,
                    'pto_vta'       => $ptoVta,
                    'cbte_nro'      => $nextNro,
                    'cbte_fch'      => (string) $g['cbte_fch'],
                    'gross_cents'   => (int) $g['gross_cents'],
                    'fee_cents'     => (int) ($g['fee_cents'] ?? 0),
                    'net_cents'     => (int) $g['net_cents'],
                    'iva_cents'     => $cbteTipo === 6 ? ((int) $g['gross_cents'] - (int) round((int) $g['gross_cents'] * 100 / 121)) : 0,
                    'cae'           => $auth['cae'],
                    'cae_fch_vto'   => $auth['cae_fch_vto'],
                    'operation_ids' => $g['operation_ids'],
                    'status'        => 'authorized',
                    'error_message' => null,
                    'arca_response' => $auth,
                ];
            } catch (SoapTimeoutException $timeoutEx) {
                // Recuperación ante timeout: consultar en ARCA si el comprobante #nextNro ya fue autorizado
                $recovered = null;
                try {
                    $recovered = $this->feCompConsultar($token, $sign, $cuit, $ptoVta, $cbteTipo, $nextNro, $env);
                } catch (\Throwable) {
                    $recovered = null;
                }

                if ($recovered !== null && (int) $recovered['imp_total_cents'] === (int) $g['gross_cents']) {
                    $lastNro = $nextNro;
                    $results[] = [
                        'group_key'     => (string) $g['group_key'],
                        'cbte_tipo'     => $cbteTipo,
                        'pto_vta'       => $ptoVta,
                        'cbte_nro'      => $nextNro,
                        'cbte_fch'      => (string) $g['cbte_fch'],
                        'gross_cents'   => (int) $g['gross_cents'],
                        'fee_cents'     => (int) ($g['fee_cents'] ?? 0),
                        'net_cents'     => (int) $g['net_cents'],
                        'iva_cents'     => 0,
                        'cae'           => $recovered['cae'],
                        'cae_fch_vto'   => $recovered['cae_fch_vto'],
                        'operation_ids' => $g['operation_ids'],
                        'status'        => 'recovered',
                        'error_message' => 'Recuperado vía FECompConsultar tras timeout.',
                        'arca_response' => $recovered,
                    ];
                } else {
                    $results[] = [
                        'group_key'     => (string) $g['group_key'],
                        'cbte_tipo'     => $cbteTipo,
                        'pto_vta'       => $ptoVta,
                        'cbte_nro'      => $nextNro,
                        'cbte_fch'      => (string) $g['cbte_fch'],
                        'gross_cents'   => (int) $g['gross_cents'],
                        'fee_cents'     => (int) ($g['fee_cents'] ?? 0),
                        'net_cents'     => (int) $g['net_cents'],
                        'iva_cents'     => 0,
                        'cae'           => null,
                        'cae_fch_vto'   => null,
                        'operation_ids' => $g['operation_ids'],
                        'status'        => 'error',
                        'error_message' => $timeoutEx->getMessage(),
                        'arca_response' => null,
                    ];
                    // Cortar secuencia ante error no recuperado para preservar correlatividad
                    break;
                }
            } catch (ArcaException $arcaEx) {
                $results[] = [
                    'group_key'     => (string) $g['group_key'],
                    'cbte_tipo'     => $cbteTipo,
                    'pto_vta'       => $ptoVta,
                    'cbte_nro'      => $nextNro,
                    'cbte_fch'      => (string) $g['cbte_fch'],
                    'gross_cents'   => (int) $g['gross_cents'],
                    'fee_cents'     => (int) ($g['fee_cents'] ?? 0),
                    'net_cents'     => (int) $g['net_cents'],
                    'iva_cents'     => 0,
                    'cae'           => null,
                    'cae_fch_vto'   => null,
                    'operation_ids' => $g['operation_ids'],
                    'status'        => 'error',
                    'error_message' => $arcaEx->getMessage(),
                    'arca_response' => null,
                ];
                break;
            }
        }

        return $results;
    }

    private function endpoint(string $environment): string
    {
        return $environment === 'prod' ? self::URL_PROD : self::URL_HOMO;
    }

    private function authXml(string $token, string $sign, string $cuit): string
    {
        $cleanCuit = preg_replace('/\D+/', '', $cuit) ?? '';
        return '<Auth>'
            . '<Token>' . htmlspecialchars($token, ENT_XML1) . '</Token>'
            . '<Sign>' . htmlspecialchars($sign, ENT_XML1) . '</Sign>'
            . '<Cuit>' . htmlspecialchars($cleanCuit, ENT_XML1) . '</Cuit>'
            . '</Auth>';
    }

    private function wrapSoap(string $body): string
    {
        return '<?xml version="1.0" encoding="UTF-8"?>'
            . '<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"'
            . ' xmlns:xsd="http://www.w3.org/2001/XMLSchema"'
            . ' xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">'
            . '<soap:Body>' . $body . '</soap:Body>'
            . '</soap:Envelope>';
    }

    private function loadXml(string $raw): \SimpleXMLElement
    {
        $prev = libxml_use_internal_errors(true);
        try {
            $xml = simplexml_load_string($raw);
            if ($xml === false) {
                throw new ArcaException('Respuesta XML malformada desde WSFEv1.');
            }
            $fault = $xml->xpath('//*[local-name()="faultstring"]');
            if (is_array($fault) && isset($fault[0])) {
                throw new ArcaException('SOAP Fault WSFEv1: ' . trim((string) $fault[0]));
            }
            return $xml;
        } finally {
            libxml_clear_errors();
            libxml_use_internal_errors($prev);
        }
    }

    private function assertNoErrors(\SimpleXMLElement $xml, string $op): void
    {
        $errs = $xml->xpath('//*[local-name()="Errors"]/*[local-name()="Err"]');
        if (is_array($errs) && count($errs) > 0) {
            $msgs = [];
            foreach ($errs as $e) {
                $msgs[] = trim((string) ($e->Code ?? '')) . ': ' . trim((string) ($e->Msg ?? ''));
            }
            throw new ArcaException("{$op} devolvió error ARCA: " . implode(' | ', $msgs));
        }
    }
}
