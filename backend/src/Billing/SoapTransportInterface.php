<?php
declare(strict_types=1);

namespace Pizzalog\Billing;

use RuntimeException;

/**
 * Excepción específica de timeout de red en llamadas SOAP a ARCA.
 * Dispara la recuperación automática vía FECompConsultar.
 */
class SoapTimeoutException extends RuntimeException
{
}

/**
 * Excepción de negocio / rechazo funcional de ARCA (WSAA o WSFEv1).
 */
class ArcaException extends RuntimeException
{
}

/**
 * Excepción de idempotencia cuando se intenta re-emitir un batch_hash ya registrado.
 */
class DuplicateBatchException extends RuntimeException
{
}

/**
 * Transporte SOAP 1.1 inyectable (cURL en producción, Fake en tests unitarios).
 */
interface SoapTransportInterface
{
    /**
     * @throws SoapTimeoutException si vence el timeout de conexión o lectura
     * @throws ArcaException si hay un error HTTP o de transporte no recuperable
     */
    public function postSoap(string $url, string $soapAction, string $xmlEnvelope, int $timeoutSeconds = 25): string;
}
