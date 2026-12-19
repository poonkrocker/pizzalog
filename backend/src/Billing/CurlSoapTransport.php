<?php
declare(strict_types=1);

namespace Pizzalog\Billing;

/**
 * Transporte SOAP 1.1 sobre cURL sin dependencias externas (compatible con Ferozo / PHP 8.1+).
 */
final class CurlSoapTransport implements SoapTransportInterface
{
    public function postSoap(string $url, string $soapAction, string $xmlEnvelope, int $timeoutSeconds = 25): string
    {
        if (!function_exists('curl_init')) {
            throw new ArcaException('La extensión cURL de PHP no está disponible en el servidor.');
        }

        $ch = curl_init($url);
        if ($ch === false) {
            throw new ArcaException('No se pudo inicializar cURL para conectar con ARCA.');
        }

        $headers = [
            'Content-Type: text/xml; charset=utf-8',
            'SOAPAction: "' . $soapAction . '"',
            'Content-Length: ' . strlen($xmlEnvelope),
        ];

        curl_setopt_array($ch, [
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => $xmlEnvelope,
            CURLOPT_HTTPHEADER     => $headers,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => min(10, $timeoutSeconds),
            CURLOPT_TIMEOUT        => $timeoutSeconds,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
        ]);

        $response = curl_exec($ch);
        $errno = curl_errno($ch);
        $error = curl_error($ch);
        $httpCode = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);

        if ($response === false) {
            if ($errno === CURLE_OPERATION_TIMEDOUT || $errno === CURLE_COULDNT_CONNECT) {
                throw new SoapTimeoutException("Timeout conectando con ARCA ({$errno}): {$error}");
            }
            throw new ArcaException("Error de red hacia ARCA ({$errno}): {$error}");
        }

        if ($httpCode >= 500 && str_contains((string) $response, 'Fault') === false) {
            throw new SoapTimeoutException("ARCA respondió HTTP {$httpCode} (posible timeout intermedio).");
        }

        if ($httpCode >= 400 && !str_contains((string) $response, '<')) {
            throw new ArcaException("ARCA respondió HTTP {$httpCode}: " . substr((string) $response, 0, 200));
        }

        return (string) $response;
    }
}
