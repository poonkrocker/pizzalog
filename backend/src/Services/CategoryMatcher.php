<?php
namespace Pizzalog\Services;

/**
 * Conciliación inteligente de nombres de categorías para evitar duplicados
 * por singular/plural, acentos o sinónimos al importar desde cartas externas
 * (ej. carta.arrabbiata.com.ar) o CSVs de Loyverse.
 *
 * Ejemplo: "Bebidas" y "Bebida" resuelven a la misma clave canónica ("bebida").
 */
class CategoryMatcher
{
    /** Mapa de variantes/sinónimos frecuentes → clave canónica en singular. */
    private const ALIASES = [
        'bebida'               => 'bebida',
        'bebidas'              => 'bebida',
        'trago'                => 'bebida',
        'tragos'               => 'bebida',
        'cerveza'              => 'bebida',
        'cervezas'             => 'bebida',
        'pizza'                => 'pizza',
        'pizzas'               => 'pizza',
        'pizza especial'       => 'pizza especial',
        'pizzas especiales'    => 'pizza especial',
        'entrada'              => 'entrada',
        'entradas'             => 'entrada',
        'picada'               => 'entrada',
        'picadas'              => 'entrada',
        'postre'               => 'postre',
        'postres'              => 'postre',
        'sandwich'             => 'sandwich',
        'sandwiches'           => 'sandwich',
        'sanguche'             => 'sandwich',
        'sanguches'            => 'sandwich',
        'sanguches mediodia'   => 'sandwich',
        'sandwiches mediodia'  => 'sandwich',
        'sanguchito'           => 'sandwich',
        'sanguchitos'          => 'sandwich',
        'pancho'               => 'pancho',
        'panchos'              => 'pancho',
        'promo'                => 'promo',
        'promos'               => 'promo',
        'promocion'            => 'promo',
        'promociones'          => 'promo',
        'combo'                => 'promo',
        'combos'               => 'promo',
        'extra'                => 'extra',
        'extras'               => 'extra',
        'adicional'            => 'extra',
        'adicionales'          => 'extra',
        'costo extra'          => 'costo extra',
        'costos extra'         => 'costo extra',
        'costos extras'        => 'costo extra',
        'cafe'                 => 'cafeteria',
        'cafeteria'            => 'cafeteria',
        'carta secreta'        => 'carta secreta',
    ];

    /** Normaliza a minúsculas sin tildes ni espacios redundantes. */
    public static function normalize(string $name): string
    {
        $s = mb_strtolower(trim($name));
        $s = strtr($s, [
            'á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ü' => 'u', 'ñ' => 'n',
        ]);
        $s = preg_replace('/[^a-z0-9\s]+/u', ' ', $s) ?? $s;
        $s = preg_replace('/\s+/', ' ', $s) ?? $s;
        return trim($s);
    }

    /** Devuelve una clave canónica tolerante a singular/plural y sinónimos. */
    public static function canonicalKey(string $name): string
    {
        $norm = self::normalize($name);
        if ($norm === '') {
            return '';
        }
        if (isset(self::ALIASES[$norm])) {
            return self::ALIASES[$norm];
        }

        // Singularización simple en español para categorías de 1 palabra (ej. empanadas → empanada)
        $parts = explode(' ', $norm);
        $singularParts = array_map(static function (string $w): string {
            if (strlen($w) > 4 && str_ends_with($w, 'es') && !str_ends_with($w, 'ies')) {
                // ej. sabores→sabor, panes→pan, sandwiches→sandwich
                $stem = substr($w, 0, -2);
                if (preg_match('/[lrndzch]$/', $stem)) {
                    return $stem;
                }
            }
            if (strlen($w) > 3 && str_ends_with($w, 's') && !str_ends_with($w, 'ss')) {
                return substr($w, 0, -1);
            }
            return $w;
        }, $parts);

        $joined = implode(' ', $singularParts);
        return self::ALIASES[$joined] ?? $joined;
    }

    /**
     * Busca la mejor categoría activa existente del negocio para un nombre entrante
     * (por igualdad exacta normalizada o clave canónica singular/plural/sinónimo).
     */
    public static function findBestCategoryId(\PDO $pdo, int $businessId, string $categoryName, ?int $exceptId = null): ?int
    {
        $normTarget = self::normalize($categoryName);
        if ($normTarget === '') {
            return null;
        }
        $canonTarget = self::canonicalKey($categoryName);

        $sql = 'SELECT id, name FROM categories WHERE business_id = ? AND is_active = 1';
        $params = [$businessId];
        if ($exceptId !== null) {
            $sql .= ' AND id <> ?';
            $params[] = $exceptId;
        }
        $sql .= ' ORDER BY sort_order ASC, id ASC';

        $stmt = $pdo->prepare($sql);
        $stmt->execute($params);
        $rows = $stmt->fetchAll(\PDO::FETCH_ASSOC);

        // Pasada 1: coincidencia exacta normalizada
        foreach ($rows as $row) {
            if (self::normalize((string) $row['name']) === $normTarget) {
                return (int) $row['id'];
            }
        }

        // Pasada 2: coincidencia por clave canónica (ej. Bebidas ↔ Bebida, Sanguches mediodía ↔ Sandwiches)
        foreach ($rows as $row) {
            if (self::canonicalKey((string) $row['name']) === $canonTarget) {
                return (int) $row['id'];
            }
        }

        return null;
    }
}
