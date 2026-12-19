<?php
declare(strict_types=1);

namespace Pizzalog\Billing;

use DateTimeImmutable;
use DateTimeZone;
use PDO;

/**
 * Cliente WSAA de ARCA (Autenticación de Web Services) con caché de Ticket de Acceso (TA).
 * Los certificados (.crt / .key) residen únicamente en disco fuera del docroot y nunca se exponen al cliente.
 */
final class ArcaWsaaClient
{
    public const URL_HOMO = 'https://wsaahomo.afip.gov.ar/ws/services/LoginCms';
    public const URL_PROD = 'https://wsaa.afip.gov.ar/ws/services/LoginCms';
    private const REFRESH_MARGIN_SECONDS = 300; // Renovar 5 min antes de expirar

    private SoapTransportInterface $transport;
    private ?PDO $pdo;
    private string $cacheDir;

    public function __construct(
        ?SoapTransportInterface $transport = null,
        ?PDO $pdo = null,
        ?string $cacheDir = null
    ) {
        $this->transport = $transport ?? new CurlSoapTransport();
        $this->pdo = $pdo;
        $this->cacheDir = $cacheDir ?? (sys_get_temp_dir() . '/pizzalog_arca_ta');
    }

    /**
     * Obtiene un Ticket de Acceso (TA) vigente desde caché o solicita uno nuevo a WSAA.
     *
     * @return array{token: string, sign: string, expires_at: string, from_cache: bool}
     */
    public function getTicket(
        string $cuit,
        string $certPath,
        string $keyPath,
        string $environment = 'homo',
        string $service = 'wsfe',
        string $keyPassphrase = ''
    ): array {
        $cuit = preg_replace('/\D+/', '', $cuit) ?? '';
        if (strlen($cuit) !== 11) {
            throw new ArcaException('CUIT del emisor inválido (se esperan 11 dígitos).');
        }
        $env = $environment === 'prod' ? 'prod' : 'homo';

        $cached = $this->readCache($cuit, $env, $service);
        if ($cached !== null) {
            return $cached + ['from_cache' => true];
        }

        if (!is_file($certPath) || !is_readable($certPath)) {
            throw new ArcaException('Certificado ARCA no encontrado o sin permisos de lectura en el servidor.');
        }
        if (!is_file($keyPath) || !is_readable($keyPath)) {
            throw new ArcaException('Clave privada ARCA no encontrada o sin permisos de lectura en el servidor.');
        }

        $traXml = $this->buildTraXml($service);
        $cmsBase64 = $this->signTra($traXml, $certPath, $keyPath, $keyPassphrase);

        $soapEnvelope = $this->buildLoginCmsEnvelope($cmsBase64);
        $url = $env === 'prod' ? self::URL_PROD : self::URL_HOMO;

        $responseXml = $this->transport->postSoap($url, '', $soapEnvelope, 25);
        $ticket = $this->parseLoginCmsResponse($responseXml);

        $this->writeCache($cuit, $env, $service, $ticket);

        return $ticket + ['from_cache' => false];
    }

    public function buildTraXml(string $service = 'wsfe', ?int $now = null): string
    {
        $ts = $now ?? time();
        $tz = new DateTimeZone('America/Argentina/Buenos_Aires');
        $genTime = (new DateTimeImmutable('@' . ($ts - 60)))->setTimezone($tz)->format('c');
        $expTime = (new DateTimeImmutable('@' . ($ts + 600)))->setTimezone($tz)->format('c');
        $uniqueId = (string) $ts;

        return '<?xml version="1.0" encoding="UTF-8"?>'
            . '<loginTicketRequest version="1.0">'
            . '<header>'
            . '<uniqueId>' . htmlspecialchars($uniqueId, ENT_XML1) . '</uniqueId>'
            . '<generationTime>' . htmlspecialchars($genTime, ENT_XML1) . '</generationTime>'
            . '<expirationTime>' . htmlspecialchars($expTime, ENT_XML1) . '</expirationTime>'
            . '</header>'
            . '<service>' . htmlspecialchars($service, ENT_XML1) . '</service>'
            . '</loginTicketRequest>';
    }

    private function signTra(string $traXml, string $certPath, string $keyPath, string $passphrase): string
    {
        if (!function_exists('openssl_pkcs7_sign')) {
            throw new ArcaException('La extensión OpenSSL de PHP no está disponible para firmar el TRA.');
        }

        $tmpIn = tempnam(sys_get_temp_dir(), 'arca_tra_');
        $tmpOut = tempnam(sys_get_temp_dir(), 'arca_cms_');
        if ($tmpIn === false || $tmpOut === false) {
            throw new ArcaException('No se pudieron crear archivos temporales para firmar el TRA.');
        }

        try {
            file_put_contents($tmpIn, $traXml);
            $certRef = 'file://' . $certPath;
            $keyRef = $passphrase !== '' ? ['file://' . $keyPath, $passphrase] : 'file://' . $keyPath;

            $ok = @openssl_pkcs7_sign(
                $tmpIn,
                $tmpOut,
                $certRef,
                $keyRef,
                [],
                PKCS7_BINARY | PKCS7_NOATTR
            );
            if (!$ok) {
                throw new ArcaException('Error firmando TRA con OpenSSL: ' . (openssl_error_string() ?: 'verificá certificado y clave'));
            }

            $signed = file_get_contents($tmpOut);
            if ($signed === false) {
                throw new ArcaException('No se pudo leer el CMS firmado.');
            }

            // Extraer el bloque Base64 después de las cabeceras MIME
            $parts = preg_split("/\r?\n\r?\n/", $signed, 2);
            $cms = trim($parts[1] ?? $signed);
            $cms = preg_replace('/\s+/', '', $cms) ?? '';
            if ($cms === '') {
                throw new ArcaException('El CMS generado para WSAA está vacío.');
            }
            return $cms;
        } finally {
            @unlink($tmpIn);
            @unlink($tmpOut);
        }
    }

    private function buildLoginCmsEnvelope(string $cmsBase64): string
    {
        return '<?xml version="1.0" encoding="UTF-8"?>'
            . '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:wsaa="http://wsaa.view.sua.dvadac.desein.afip.gov">'
            . '<soapenv:Header/>'
            . '<soapenv:Body>'
            . '<wsaa:loginCms>'
            . '<wsaa:in0>' . htmlspecialchars($cmsBase64, ENT_XML1) . '</wsaa:in0>'
            . '</wsaa:loginCms>'
            . '</soapenv:Body>'
            . '</soapenv:Envelope>';
    }

    /**
     * @return array{token: string, sign: string, expires_at: string}
     */
    public function parseLoginCmsResponse(string $soapXml): array
    {
        $prev = libxml_use_internal_errors(true);
        try {
            $xml = simplexml_load_string($soapXml);
            if ($xml === false) {
                throw new ArcaException('Respuesta XML inválida desde WSAA.');
            }

            $faultNodes = $xml->xpath('//*[local-name()="faultstring"]');
            if (is_array($faultNodes) && isset($faultNodes[0])) {
                throw new ArcaException('WSAA rechazó loginCms: ' . trim((string) $faultNodes[0]));
            }

            $returnNodes = $xml->xpath('//*[local-name()="loginCmsReturn"]');
            if (!is_array($returnNodes) || !isset($returnNodes[0])) {
                throw new ArcaException('Respuesta WSAA sin nodo loginCmsReturn.');
            }

            $taXmlStr = html_entity_decode((string) $returnNodes[0], ENT_QUOTES | ENT_XML1, 'UTF-8');
            $ta = simplexml_load_string($taXmlStr);
            if ($ta === false) {
                throw new ArcaException('No se pudo parsear el Ticket de Acceso (TA) devuelto por WSAA.');
            }

            $token = trim((string) ($ta->credentials->token ?? ''));
            $sign = trim((string) ($ta->credentials->sign ?? ''));
            $expRaw = trim((string) ($ta->header->expirationTime ?? ''));

            if ($token === '' || $sign === '' || $expRaw === '') {
                throw new ArcaException('Ticket de Acceso (TA) incompleto.');
            }

            $expDt = new DateTimeImmutable($expRaw);
            return [
                'token'      => $token,
                'sign'       => $sign,
                'expires_at' => $expDt->format('Y-m-d H:i:s'),
            ];
        } finally {
            libxml_clear_errors();
            libxml_use_internal_errors($prev);
        }
    }

    /**
     * @return array{token: string, sign: string, expires_at: string}|null
     */
    private function readCache(string $cuit, string $env, string $service): ?array
    {
        $nowMargin = date('Y-m-d H:i:s', time() + self::REFRESH_MARGIN_SECONDS);

        if ($this->pdo !== null) {
            try {
                $stmt = $this->pdo->prepare(
                    'SELECT token_enc, sign_enc, expires_at
                       FROM billing_wsaa_tokens
                      WHERE cuit = ? AND environment = ? AND service = ? AND expires_at > ?
                      LIMIT 1'
                );
                $stmt->execute([$cuit, $env, $service, $nowMargin]);
                $row = $stmt->fetch(PDO::FETCH_ASSOC);
                if ($row) {
                    return [
                        'token'      => (string) $row['token_enc'],
                        'sign'       => (string) $row['sign_enc'],
                        'expires_at' => (string) $row['expires_at'],
                    ];
                }
            } catch (\Throwable) {
                // Si la tabla no existe aún, continuar a caché en disco
            }
        }

        $file = $this->cacheFilePath($cuit, $env, $service);
        if (!is_file($file)) {
            return null;
        }
        $data = json_decode((string) file_get_contents($file), true);
        if (!is_array($data) || empty($data['token']) || empty($data['sign']) || empty($data['expires_at'])) {
            return null;
        }
        if ((string) $data['expires_at'] <= $nowMargin) {
            return null;
        }
        return [
            'token'      => (string) $data['token'],
            'sign'       => (string) $data['sign'],
            'expires_at' => (string) $data['expires_at'],
        ];
    }

    /**
     * @param array{token: string, sign: string, expires_at: string} $ticket
     */
    private function writeCache(string $cuit, string $env, string $service, array $ticket): void
    {
        if ($this->pdo !== null) {
            try {
                $driver = (string) $this->pdo->getAttribute(PDO::ATTR_DRIVER_NAME);
                if ($driver === 'sqlite') {
                    $stmt = $this->pdo->prepare(
                        'INSERT OR REPLACE INTO billing_wsaa_tokens
                            (cuit, environment, service, token_enc, sign_enc, generated_at, expires_at)
                         VALUES (?, ?, ?, ?, ?, ?, ?)'
                    );
                } else {
                    $stmt = $this->pdo->prepare(
                        'INSERT INTO billing_wsaa_tokens
                            (cuit, environment, service, token_enc, sign_enc, generated_at, expires_at)
                         VALUES (?, ?, ?, ?, ?, ?, ?)
                         ON DUPLICATE KEY UPDATE
                            token_enc = VALUES(token_enc),
                            sign_enc = VALUES(sign_enc),
                            generated_at = VALUES(generated_at),
                            expires_at = VALUES(expires_at)'
                    );
                }
                $stmt->execute([
                    $cuit,
                    $env,
                    $service,
                    $ticket['token'],
                    $ticket['sign'],
                    date('Y-m-d H:i:s'),
                    $ticket['expires_at'],
                ]);
            } catch (\Throwable) {
                // Fallback a archivo
            }
        }

        if (!is_dir($this->cacheDir)) {
            @mkdir($this->cacheDir, 0700, true);
        }
        $file = $this->cacheFilePath($cuit, $env, $service);
        @file_put_contents($file, json_encode($ticket));
        @chmod($file, 0600);
    }

    private function cacheFilePath(string $cuit, string $env, string $service): string
    {
        return rtrim($this->cacheDir, '/') . "/ta_{$cuit}_{$env}_{$service}.json";
    }
}
