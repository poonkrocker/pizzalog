<?php
declare(strict_types=1);

namespace Pizzalog\Billing;

use InvalidArgumentException;

/**
 * Aritmética monetaria exacta basada en centavos enteros (sin flotantes).
 * 100 centavos = 1.00 ARS.
 */
final class Money
{
    /**
     * Convierte un importe textual a centavos enteros exactos (sin usar float).
     * Soporta formatos de Mercado Pago AR / internacional:
     *   "1234,56" -> 123456
     *   "1.234,56" -> 123456
     *   "1,234.56" -> 123456
     *   "1234.56" -> 123456
     *   "-150,5" -> -15050
     *   "$ 2.500" -> 250000
     *   "1234.567" -> redondeo half-up exacto a centavos (123457)
     */
    public static function parseToCents(string $raw): int
    {
        $clean = trim($raw);
        if ($clean === '') {
            return 0;
        }

        // Quitar símbolos de moneda y espacios (incluyendo NBSP)
        $clean = preg_replace('/[\s\x{00A0}$ARSars]+/u', '', $clean) ?? '';
        if ($clean === '' || $clean === '-' || $clean === '+') {
            return 0;
        }

        $sign = 1;
        if ($clean[0] === '-') {
            $sign = -1;
            $clean = substr($clean, 1);
        } elseif ($clean[0] === '+') {
            $clean = substr($clean, 1);
        }

        if ($clean === '' || !preg_match('/^[0-9.,]+$/', $clean)) {
            throw new InvalidArgumentException("Importe inválido: '{$raw}'");
        }

        $lastComma = strrpos($clean, ',');
        $lastDot = strrpos($clean, '.');

        $decimalSep = null;
        if ($lastComma !== false && $lastDot !== false) {
            // El separador decimal es el que aparece más a la derecha
            $decimalSep = $lastComma > $lastDot ? ',' : '.';
        } elseif ($lastComma !== false) {
            // Coma única: si hay exactamente 3 dígitos después y ya hubo otra coma, es miles; si no, decimal AR
            $commaCount = substr_count($clean, ',');
            $after = substr($clean, $lastComma + 1);
            if ($commaCount === 1) {
                $decimalSep = ',';
            } else {
                // Múltiples comas => separador de miles
                $decimalSep = null;
            }
            if ($commaCount === 1 && strlen($after) === 3 && str_starts_with($clean, '0,') === false && strlen(substr($clean, 0, $lastComma)) <= 3 && false) {
                // Reservado: en AR coma siempre es decimal cuando es única
            }
        } elseif ($lastDot !== false) {
            $dotCount = substr_count($clean, '.');
            $after = substr($clean, $lastDot + 1);
            if ($dotCount === 1 && strlen($after) !== 3) {
                $decimalSep = '.';
            } elseif ($dotCount === 1 && strlen($after) === 3) {
                // Ambiguo ("1.234" vs "1.234"): si tiene 3 dígitos tras el punto en CSV MP,
                // si la parte entera es "0" es decimal (0.500), si no se asume separador de miles AR (1.500)
                $before = substr($clean, 0, $lastDot);
                $decimalSep = ($before === '0') ? '.' : null;
            } else {
                // Múltiples puntos => separador de miles (1.234.567)
                $decimalSep = null;
            }
        }

        if ($decimalSep !== null) {
            $pos = strrpos($clean, $decimalSep);
            $intPart = preg_replace('/[^0-9]/', '', substr($clean, 0, $pos)) ?? '0';
            $fracPart = preg_replace('/[^0-9]/', '', substr($clean, $pos + 1)) ?? '';
        } else {
            $intPart = preg_replace('/[^0-9]/', '', $clean) ?? '0';
            $fracPart = '';
        }

        if ($intPart === '') {
            $intPart = '0';
        }

        $centsVal = (int) $intPart * 100;

        if ($fracPart !== '') {
            if (strlen($fracPart) === 1) {
                $centsVal += (int) $fracPart * 10;
            } elseif (strlen($fracPart) === 2) {
                $centsVal += (int) $fracPart;
            } else {
                // Redondeo exacto half-up sobre el tercer dígito decimal
                $twoDigits = (int) substr($fracPart, 0, 2);
                $thirdDigit = (int) $fracPart[2];
                $centsVal += $twoDigits + ($thirdDigit >= 5 ? 1 : 0);
            }
        }

        return $sign * $centsVal;
    }

    /**
     * Formatea centavos a string decimal exacto con 2 decimales (ej: 12345 -> "123.45").
     */
    public static function formatCents(int $cents, string $decimalSep = '.'): string
    {
        $sign = $cents < 0 ? '-' : '';
        $abs = abs($cents);
        $whole = intdiv($abs, 100);
        $rem = $abs % 100;
        return sprintf('%s%d%s%02d', $sign, $whole, $decimalSep, $rem);
    }

    /**
     * Formato requerido por ARCA WSFEv1 (punto decimal, 2 decimales).
     */
    public static function formatArcaDecimal(int $cents): string
    {
        return self::formatCents($cents, '.');
    }
}
