<?php
declare(strict_types=1);

namespace Pizzalog\Billing;

use DateTimeImmutable;
use DateTimeZone;
use DomainException;
use InvalidArgumentException;

/**
 * Parser determinístico para reportes CSV de Mercado Pago Argentina:
 *  - Separador `;`
 *  - Fechas `DD/MM/YYYY HH:MM:SS` (con fallback a ISO-8601)
 *  - Importes exactos en centavos enteros (sin flotantes)
 */
final class MercadoPagoCsvParser
{
    private const HEADER_ALIASES = [
        'operation_id' => [
            'operation_id', 'operation id', 'id de la operacion', 'id_de_la_operacion',
            'numero de operacion', 'nro de operacion', 'nro_operacion', 'source_id', 'id',
        ],
        'date' => [
            'date_created', 'date created', 'fecha de creacion', 'fecha_de_creacion',
            'fecha', 'date', 'date_approved', 'fecha de aprobacion', 'fecha_de_aprobacion',
        ],
        'status' => [
            'status', 'estado', 'estado de la operacion', 'estado_de_la_operacion',
        ],
        'operation_type' => [
            'operation_type', 'operation type', 'tipo de operacion', 'tipo_de_operacion', 'tipo',
        ],
        'gross_amount' => [
            'transaction_amount', 'transaction amount', 'gross_amount', 'monto bruto', 'monto_bruto',
            'valor del producto', 'valor_del_producto', 'importe', 'monto', 'total',
        ],
        'fee_amount' => [
            'mercadopago_fee', 'mercadopago fee', 'fee_amount', 'fee', 'comision de mercado pago',
            'comision_de_mercado_pago', 'comision', 'cargo de mercado pago',
        ],
        'net_amount' => [
            'net_received_amount', 'net received amount', 'net_amount', 'monto neto',
            'monto_neto', 'neto', 'importe neto',
        ],
        'description' => [
            'reason', 'description', 'descripcion', 'detalle', 'concepto',
        ],
        'payment_method' => [
            'payment_method_id', 'payment method', 'medio de pago', 'medio_de_pago', 'metodo de pago',
        ],
    ];

    private DateTimeZone $tz;

    public function __construct(string $timezone = 'America/Argentina/Cordoba')
    {
        $this->tz = new DateTimeZone($timezone);
    }

    /**
     * Parsea el contenido CSV completo y retorna filas normalizadas + hash SHA-256 + advertencias.
     *
     * @return array{
     *   source_file_sha256: string,
     *   delimiter: string,
     *   total_rows_read: int,
     *   rows: array<int, array<string, mixed>>,
     *   warnings: array<int, array{line: int, message: string}>
     * }
     */
    public function parse(string $csvContent): array
    {
        $sha256 = hash('sha256', $csvContent);

        // Remover UTF-8 BOM si existe
        if (str_starts_with($csvContent, "\xEF\xBB\xBF")) {
            $csvContent = substr($csvContent, 3);
        }

        if (trim($csvContent) === '') {
            throw new DomainException('El archivo CSV está vacío.');
        }

        $stream = fopen('php://temp', 'r+');
        if ($stream === false) {
            throw new DomainException('No se pudo inicializar el buffer temporal para leer el CSV.');
        }

        try {
            fwrite($stream, $csvContent);
            rewind($stream);

            $headerRow = null;
            $lineNumber = 0;
            while (($rawRow = fgetcsv($stream, 0, ';', '"', '\\')) !== false) {
                $lineNumber++;
                if ($this->isEmptyRow($rawRow)) {
                    continue;
                }
                $headerRow = $rawRow;
                break;
            }

            if ($headerRow === null) {
                throw new DomainException('No se encontró la fila de encabezados en el CSV.');
            }

            $columnMap = $this->mapHeaders($headerRow);
            $required = ['operation_id', 'date', 'status', 'operation_type', 'gross_amount'];
            $missing = array_values(array_diff($required, array_keys($columnMap)));
            if ($missing !== []) {
                throw new DomainException(
                    'Faltan columnas obligatorias en el CSV (separador ";"): ' . implode(', ', $missing)
                );
            }

            $rows = [];
            $warnings = [];
            $totalRead = 0;

            while (($rawRow = fgetcsv($stream, 0, ';', '"', '\\')) !== false) {
                $lineNumber++;
                if ($this->isEmptyRow($rawRow)) {
                    continue;
                }
                $totalRead++;

                $opId = trim((string) ($rawRow[$columnMap['operation_id']] ?? ''));
                if ($opId === '') {
                    $warnings[] = ['line' => $lineNumber, 'message' => 'Fila omitida: operation_id vacío.'];
                    continue;
                }

                $rawDate = trim((string) ($rawRow[$columnMap['date']] ?? ''));
                try {
                    $dt = $this->parseDate($rawDate);
                } catch (InvalidArgumentException $e) {
                    $warnings[] = ['line' => $lineNumber, 'message' => $e->getMessage()];
                    continue;
                }

                $status = strtolower(trim((string) ($rawRow[$columnMap['status']] ?? '')));
                $opType = strtolower(trim((string) ($rawRow[$columnMap['operation_type']] ?? '')));

                try {
                    $grossCents = Money::parseToCents((string) ($rawRow[$columnMap['gross_amount']] ?? '0'));
                    $feeCents = isset($columnMap['fee_amount'])
                        ? abs(Money::parseToCents((string) ($rawRow[$columnMap['fee_amount']] ?? '0')))
                        : 0;

                    $rawNet = isset($columnMap['net_amount'])
                        ? trim((string) ($rawRow[$columnMap['net_amount']] ?? ''))
                        : '';
                    $netCents = $rawNet !== ''
                        ? Money::parseToCents($rawNet)
                        : ($grossCents - $feeCents);
                } catch (InvalidArgumentException $e) {
                    $warnings[] = ['line' => $lineNumber, 'message' => "Fila {$lineNumber} ({$opId}): " . $e->getMessage()];
                    continue;
                }

                $rows[] = [
                    'line'           => $lineNumber,
                    'operation_id'   => $opId,
                    'date_raw'       => $rawDate,
                    'date_iso'       => $dt->format('Y-m-d H:i:s'),
                    'date_ymd'       => $dt->format('Y-m-d'),
                    'date_ym'        => $dt->format('Y-m'),
                    'date_arca'      => $dt->format('Ymd'),
                    'status'         => $status,
                    'operation_type' => $opType,
                    'gross_cents'    => $grossCents,
                    'fee_cents'      => $feeCents,
                    'net_cents'      => $netCents,
                    'gross_formatted'=> Money::formatCents($grossCents),
                    'fee_formatted'  => Money::formatCents($feeCents),
                    'net_formatted'  => Money::formatCents($netCents),
                    'description'    => isset($columnMap['description']) ? trim((string) ($rawRow[$columnMap['description']] ?? '')) : '',
                    'payment_method' => isset($columnMap['payment_method']) ? trim((string) ($rawRow[$columnMap['payment_method']] ?? '')) : '',
                ];
            }

            return [
                'source_file_sha256' => $sha256,
                'delimiter'          => ';',
                'total_rows_read'    => $totalRead,
                'rows'               => $rows,
                'warnings'           => $warnings,
            ];
        } finally {
            fclose($stream);
        }
    }

    /**
     * Parsea fecha en formato `DD/MM/YYYY HH:MM:SS` (Mercado Pago AR) con fallbacks controlados.
     */
    public function parseDate(string $raw): DateTimeImmutable
    {
        $raw = trim($raw);
        if ($raw === '') {
            throw new InvalidArgumentException('Fecha vacía.');
        }

        $formats = [
            '!d/m/Y H:i:s',
            '!d/m/Y H:i',
            '!d/m/Y',
            '!Y-m-d H:i:s',
            '!Y-m-d\TH:i:sP',
            '!Y-m-d\TH:i:s.uP',
            '!Y-m-d',
        ];

        foreach ($formats as $fmt) {
            $dt = DateTimeImmutable::createFromFormat($fmt, $raw, $this->tz);
            $errors = DateTimeImmutable::getLastErrors();
            $hasErrors = is_array($errors) && (($errors['warning_count'] ?? 0) > 0 || ($errors['error_count'] ?? 0) > 0);
            if ($dt instanceof DateTimeImmutable && !$hasErrors) {
                return $dt->setTimezone($this->tz);
            }
        }

        throw new InvalidArgumentException("Formato de fecha inválido (esperado DD/MM/YYYY HH:MM:SS): '{$raw}'");
    }

    /**
     * @param array<int, string|null> $headers
     * @return array<string, int>
     */
    private function mapHeaders(array $headers): array
    {
        $map = [];
        foreach ($headers as $idx => $h) {
            $norm = $this->normalizeHeader((string) $h);
            foreach (self::HEADER_ALIASES as $canonical => $aliases) {
                if (isset($map[$canonical])) {
                    continue;
                }
                if (in_array($norm, $aliases, true)) {
                    $map[$canonical] = $idx;
                    break;
                }
            }
        }
        return $map;
    }

    private function normalizeHeader(string $header): string
    {
        $s = trim(mb_strtolower($header, 'UTF-8'));
        $s = strtr($s, [
            'á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u',
            'ü' => 'u', 'ñ' => 'n',
        ]);
        $s = preg_replace('/\s+/', ' ', $s) ?? $s;
        return $s;
    }

    /**
     * @param array<int, string|null> $row
     */
    private function isEmptyRow(array $row): bool
    {
        foreach ($row as $cell) {
            if (trim((string) $cell) !== '') {
                return false;
            }
        }
        return true;
    }
}
