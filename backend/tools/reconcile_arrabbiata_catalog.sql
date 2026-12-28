-- =============================================================================
-- Conciliación de catálogo para Arrabbiata (business_id = 1) en a0140456_app
-- Fecha: 2026-12-28
--
-- Seguro e idempotente (transaccional):
--   - NO borra productos ni categorías con historial (usa is_active = 0).
--   - Reasigna referencias históricas en sale_items, order_items,
--     table_round_items, loyverse_product_links y product_ingredients.
--   - Se ejecuta directamente desde la pestaña SQL de phpMyAdmin.
-- =============================================================================

START TRANSACTION;

-- -----------------------------------------------------------------------------
-- 1. CATEGORÍA DUPLICADA "Bebidas" (131) → "Bebida" (55) + VARIANTES DE CERVEZA (706)
-- -----------------------------------------------------------------------------
-- 1a. Agregar en Cerveza (id = 706, option_id = 1 'Marca') las 3 variedades
--     nuevas que faltaban como variantes:
--     - Sour Frutos Rojos ($8.000)
--     - Euro Pils ($7.000)
--     - Stella Noire ($8.000, costo $3.600 — antes suelta como id 1274)

INSERT INTO product_option_values (business_id, option_id, value, sort_order)
SELECT 1, 1, 'Sour Frutos Rojos', 10
WHERE EXISTS (SELECT 1 FROM product_options WHERE id = 1 AND business_id = 1 AND product_id = 706)
  AND NOT EXISTS (SELECT 1 FROM product_option_values WHERE business_id = 1 AND option_id = 1 AND LOWER(value) = 'sour frutos rojos');

INSERT INTO product_option_values (business_id, option_id, value, sort_order)
SELECT 1, 1, 'Euro Pils', 11
WHERE EXISTS (SELECT 1 FROM product_options WHERE id = 1 AND business_id = 1 AND product_id = 706)
  AND NOT EXISTS (SELECT 1 FROM product_option_values WHERE business_id = 1 AND option_id = 1 AND LOWER(value) = 'euro pils');

INSERT INTO product_option_values (business_id, option_id, value, sort_order)
SELECT 1, 1, 'Stella Noire', 12
WHERE EXISTS (SELECT 1 FROM product_options WHERE id = 1 AND business_id = 1 AND product_id = 706)
  AND NOT EXISTS (SELECT 1 FROM product_option_values WHERE business_id = 1 AND option_id = 1 AND LOWER(value) = 'stella noire');

INSERT INTO product_variants (business_id, product_id, label, price, cost, cost_is_current, sku, sort_order, is_active)
SELECT 1, 706, 'Sour Frutos Rojos', 8000.00, 0.00, 0, NULL, 10, 1
WHERE NOT EXISTS (SELECT 1 FROM product_variants WHERE business_id = 1 AND product_id = 706 AND LOWER(label) = 'sour frutos rojos');

INSERT INTO product_variants (business_id, product_id, label, price, cost, cost_is_current, sku, sort_order, is_active)
SELECT 1, 706, 'Euro Pils', 7000.00, 0.00, 0, NULL, 11, 1
WHERE NOT EXISTS (SELECT 1 FROM product_variants WHERE business_id = 1 AND product_id = 706 AND LOWER(label) = 'euro pils');

INSERT INTO product_variants (business_id, product_id, label, price, cost, cost_is_current, sku, sort_order, is_active)
SELECT 1, 706, 'Stella Noire', 8000.00, 3600.00, 0, NULL, 12, 1
WHERE NOT EXISTS (SELECT 1 FROM product_variants WHERE business_id = 1 AND product_id = 706 AND LOWER(label) = 'stella noire');

SET @var_sour     = (SELECT id FROM product_variants WHERE business_id = 1 AND product_id = 706 AND LOWER(label) = 'sour frutos rojos' LIMIT 1);
SET @var_europils = (SELECT id FROM product_variants WHERE business_id = 1 AND product_id = 706 AND LOWER(label) = 'euro pils' LIMIT 1);
SET @var_stella   = (SELECT id FROM product_variants WHERE business_id = 1 AND product_id = 706 AND LOWER(label) = 'stella noire' LIMIT 1);

-- 1b. Reasignar referencias históricas de las 9 cervezas sueltas (1250..1274)
--     al producto maestro Cerveza (706) + su variante exacta:
--     1250 Lager -> var 19 | 1253 APA -> var 1 | 1256 Amber Lager -> var 4
--     1259 Hoppy Lager -> var 13 | 1262 Juicy IPA -> var 16 | 1265 Session IPA -> var 25
--     1268 Sour Frutos rojos -> @var_sour | 1271 Euro pills -> @var_europils | 1274 Stella Noire -> @var_stella

UPDATE sale_items SET product_id = 706, variant_id = COALESCE(variant_id, 19)            WHERE product_id = 1250;
UPDATE sale_items SET product_id = 706, variant_id = COALESCE(variant_id, 1)             WHERE product_id = 1253;
UPDATE sale_items SET product_id = 706, variant_id = COALESCE(variant_id, 4)             WHERE product_id = 1256;
UPDATE sale_items SET product_id = 706, variant_id = COALESCE(variant_id, 13)            WHERE product_id = 1259;
UPDATE sale_items SET product_id = 706, variant_id = COALESCE(variant_id, 16)            WHERE product_id = 1262;
UPDATE sale_items SET product_id = 706, variant_id = COALESCE(variant_id, 25)            WHERE product_id = 1265;
UPDATE sale_items SET product_id = 706, variant_id = COALESCE(variant_id, @var_sour)     WHERE product_id = 1268;
UPDATE sale_items SET product_id = 706, variant_id = COALESCE(variant_id, @var_europils) WHERE product_id = 1271;
UPDATE sale_items SET product_id = 706, variant_id = COALESCE(variant_id, @var_stella)   WHERE product_id = 1274;

UPDATE table_round_items SET product_id = 706, variant_id = COALESCE(variant_id, 19)            WHERE business_id = 1 AND product_id = 1250;
UPDATE table_round_items SET product_id = 706, variant_id = COALESCE(variant_id, 1)             WHERE business_id = 1 AND product_id = 1253;
UPDATE table_round_items SET product_id = 706, variant_id = COALESCE(variant_id, 4)             WHERE business_id = 1 AND product_id = 1256;
UPDATE table_round_items SET product_id = 706, variant_id = COALESCE(variant_id, 13)            WHERE business_id = 1 AND product_id = 1259;
UPDATE table_round_items SET product_id = 706, variant_id = COALESCE(variant_id, 16)            WHERE business_id = 1 AND product_id = 1262;
UPDATE table_round_items SET product_id = 706, variant_id = COALESCE(variant_id, 25)            WHERE business_id = 1 AND product_id = 1265;
UPDATE table_round_items SET product_id = 706, variant_id = COALESCE(variant_id, @var_sour)     WHERE business_id = 1 AND product_id = 1268;
UPDATE table_round_items SET product_id = 706, variant_id = COALESCE(variant_id, @var_europils) WHERE business_id = 1 AND product_id = 1271;
UPDATE table_round_items SET product_id = 706, variant_id = COALESCE(variant_id, @var_stella)   WHERE business_id = 1 AND product_id = 1274;

UPDATE order_items SET product_id = 706 WHERE product_id IN (1250, 1253, 1256, 1259, 1262, 1265, 1268, 1271, 1274);
UPDATE loyverse_product_links SET product_id = 706 WHERE business_id = 1 AND product_id IN (1250, 1253, 1256, 1259, 1262, 1265, 1268, 1271, 1274);

-- 1c. Mover esos 9 duplicados a Bebida (55) y desactivarlos (baja lógica)
UPDATE products
   SET category_id = 55,
       is_active = 0,
       show_online = 0,
       show_in_salon = 0,
       is_available = 0
 WHERE business_id = 1
   AND id IN (1250, 1253, 1256, 1259, 1262, 1265, 1268, 1271, 1274);

-- 1d. Desactivar la categoría duplicada "Bebidas" (131); queda solo "Bebida" (55)
UPDATE categories
   SET is_active = 0
 WHERE business_id = 1 AND id = 131;

-- -----------------------------------------------------------------------------
-- 2. POSTRES DUPLICADOS: "Torta Vasca" (1226) → "Tarta Vasca" (688)
-- -----------------------------------------------------------------------------
UPDATE products
   SET image_url = COALESCE(
           (SELECT img FROM (SELECT image_url AS img FROM products WHERE id = 1226 AND business_id = 1) x),
           image_url
       ),
       description = 'Tarta dulce de queso crema (porción).'
 WHERE business_id = 1 AND id = 688;

INSERT IGNORE INTO product_ingredients (product_id, ingredient_id, quantity, unit)
SELECT 688, ingredient_id, quantity, unit
  FROM product_ingredients
 WHERE product_id = 1226;

UPDATE sale_items             SET product_id = 688 WHERE product_id = 1226;
UPDATE order_items            SET product_id = 688 WHERE product_id = 1226;
UPDATE table_round_items      SET product_id = 688 WHERE business_id = 1 AND product_id = 1226;
UPDATE loyverse_product_links SET product_id = 688 WHERE business_id = 1 AND product_id = 1226;

UPDATE products
   SET is_active = 0, show_online = 0, show_in_salon = 0, is_available = 0
 WHERE business_id = 1 AND id = 1226;

-- -----------------------------------------------------------------------------
-- 3. CARTA SECRETA DUPLICADA:
--    - "Pizilante" (1220) → "Pizzilante" (655) movida a Carta Secreta (128), $15.000
--    - "Marinara con anchoas" (1223) → "Pizza Marinara" (643) movida a Carta Secreta (128), $15.000
-- -----------------------------------------------------------------------------
UPDATE products
   SET category_id = 128,
       price = 15000.00,
       is_secret = 1,
       is_vegan_opt = 1,
       image_url = COALESCE(
           (SELECT img FROM (SELECT image_url AS img FROM products WHERE id = 1220 AND business_id = 1) x),
           image_url
       )
 WHERE business_id = 1 AND id = 655;

INSERT IGNORE INTO product_ingredients (product_id, ingredient_id, quantity, unit)
SELECT 655, ingredient_id, quantity, unit FROM product_ingredients WHERE product_id = 1220;

UPDATE sale_items             SET product_id = 655 WHERE product_id = 1220;
UPDATE order_items            SET product_id = 655 WHERE product_id = 1220;
UPDATE table_round_items      SET product_id = 655 WHERE business_id = 1 AND product_id = 1220;
UPDATE loyverse_product_links SET product_id = 655 WHERE business_id = 1 AND product_id = 1220;
UPDATE products SET is_active = 0, show_online = 0, show_in_salon = 0, is_available = 0 WHERE business_id = 1 AND id = 1220;

UPDATE products
   SET category_id = 128,
       price = 15000.00,
       is_secret = 1,
       image_url = COALESCE(
           (SELECT img FROM (SELECT image_url AS img FROM products WHERE id = 1223 AND business_id = 1) x),
           image_url
       )
 WHERE business_id = 1 AND id = 643;

INSERT IGNORE INTO product_ingredients (product_id, ingredient_id, quantity, unit)
SELECT 643, ingredient_id, quantity, unit FROM product_ingredients WHERE product_id = 1223;

UPDATE sale_items             SET product_id = 643 WHERE product_id = 1223;
UPDATE order_items            SET product_id = 643 WHERE product_id = 1223;
UPDATE table_round_items      SET product_id = 643 WHERE business_id = 1 AND product_id = 1223;
UPDATE loyverse_product_links SET product_id = 643 WHERE business_id = 1 AND product_id = 1223;
UPDATE products SET is_active = 0, show_online = 0, show_in_salon = 0, is_available = 0 WHERE business_id = 1 AND id = 1223;

-- -----------------------------------------------------------------------------
-- 4. SÁNGUCHES HUÉRFANOS DE LOYVERSE (category_id = NULL, precio $0) → Sandwiches (70)
--    1190 sanguche JYQ            -> 742 Sandwich de jamón y queso Morbier
--    1193 sanguche Salame y humo  -> 745 Sandwich de salame
--    1205 sanguche Pucheta        -> 751 Sandwich Pucheta
--    1208 sanguche Salame Cremoso -> 748 Sandwich de salame y stracciatella
-- -----------------------------------------------------------------------------
UPDATE sale_items             SET product_id = 742 WHERE product_id = 1190;
UPDATE order_items            SET product_id = 742 WHERE product_id = 1190;
UPDATE table_round_items      SET product_id = 742 WHERE business_id = 1 AND product_id = 1190;
UPDATE loyverse_product_links SET product_id = 742, match_status = 'matched' WHERE business_id = 1 AND product_id = 1190;

UPDATE sale_items             SET product_id = 745 WHERE product_id = 1193;
UPDATE order_items            SET product_id = 745 WHERE product_id = 1193;
UPDATE table_round_items      SET product_id = 745 WHERE business_id = 1 AND product_id = 1193;
UPDATE loyverse_product_links SET product_id = 745, match_status = 'matched' WHERE business_id = 1 AND product_id = 1193;

UPDATE sale_items             SET product_id = 751 WHERE product_id = 1205;
UPDATE order_items            SET product_id = 751 WHERE product_id = 1205;
UPDATE table_round_items      SET product_id = 751 WHERE business_id = 1 AND product_id = 1205;
UPDATE loyverse_product_links SET product_id = 751, match_status = 'matched' WHERE business_id = 1 AND product_id = 1205;

UPDATE sale_items             SET product_id = 748 WHERE product_id = 1208;
UPDATE order_items            SET product_id = 748 WHERE product_id = 1208;
UPDATE table_round_items      SET product_id = 748 WHERE business_id = 1 AND product_id = 1208;
UPDATE loyverse_product_links SET product_id = 748, match_status = 'matched' WHERE business_id = 1 AND product_id = 1208;

UPDATE products
   SET category_id = 70, is_active = 0, show_online = 0, show_in_salon = 0, is_available = 0
 WHERE business_id = 1 AND id IN (1190, 1193, 1205, 1208);

-- -----------------------------------------------------------------------------
-- 5. VERMUTS DUPLICADOS EN $0 DE LOYVERSE (Bebida 55)
--    1184 Vermut Selección -> 700 Vermut Premium
--    1199 Vermut Clasico   -> 697 Vermut Común
-- -----------------------------------------------------------------------------
UPDATE sale_items             SET product_id = 700 WHERE product_id = 1184;
UPDATE order_items            SET product_id = 700 WHERE product_id = 1184;
UPDATE table_round_items      SET product_id = 700 WHERE business_id = 1 AND product_id = 1184;
UPDATE loyverse_product_links SET product_id = 700, match_status = 'matched' WHERE business_id = 1 AND product_id = 1184;

UPDATE sale_items             SET product_id = 697 WHERE product_id = 1199;
UPDATE order_items            SET product_id = 697 WHERE product_id = 1199;
UPDATE table_round_items      SET product_id = 697 WHERE business_id = 1 AND product_id = 1199;
UPDATE loyverse_product_links SET product_id = 697, match_status = 'matched' WHERE business_id = 1 AND product_id = 1199;

UPDATE products
   SET is_active = 0, show_online = 0, show_in_salon = 0, is_available = 0
 WHERE business_id = 1 AND id IN (1184, 1199);

-- -----------------------------------------------------------------------------
-- 6. TYPO DE PRECIO EN CARAMELLATA (1235): $110.000 -> $11.000
-- -----------------------------------------------------------------------------
UPDATE products
   SET price = 11000.00
 WHERE business_id = 1 AND id = 1235 AND price = 110000.00;

-- -----------------------------------------------------------------------------
-- 7. BACKFILL DE order_items.product_id EN PEDIDOS HISTÓRICOS DE CARTA WEB
--    (vincula pedidos previos que entraron con product_id = NULL)
-- -----------------------------------------------------------------------------
UPDATE order_items oi
JOIN orders o ON o.id = oi.order_id AND o.business_id = 1
SET oi.product_id = CASE
    WHEN LOWER(oi.product_name) LIKE 'margherita%' OR LOWER(oi.product_name) LIKE 'margarita%' THEN 721
    WHEN LOWER(oi.product_name) LIKE 'especial%'   THEN 637
    WHEN LOWER(oi.product_name) LIKE 'genovesa%'   THEN 718
    WHEN LOWER(oi.product_name) LIKE 'arrabbiata%' THEN 634
    WHEN LOWER(oi.product_name) LIKE 'pineta%'     THEN 727
    WHEN LOWER(oi.product_name) LIKE 'pucheta%'    THEN 649
    WHEN LOWER(oi.product_name) LIKE 'quattro%'    THEN 652
    WHEN LOWER(oi.product_name) LIKE 'cipollina%'  THEN 715
    WHEN LOWER(oi.product_name) LIKE 'romerina%'   THEN 730
    WHEN LOWER(oi.product_name) LIKE 'fugazzeta%'  THEN 640
    WHEN LOWER(oi.product_name) LIKE 'napolitana%' THEN 646
    WHEN LOWER(oi.product_name) LIKE 'torta vasca%' OR LOWER(oi.product_name) LIKE 'tarta vasca%' THEN 688
    WHEN LOWER(oi.product_name) LIKE 'tiramis%'    THEN 694
    WHEN LOWER(oi.product_name) LIKE 'cerveza%' OR LOWER(oi.product_name) LIKE 'stella%' THEN 706
    ELSE oi.product_id
END
WHERE oi.product_id IS NULL;

COMMIT;

-- -----------------------------------------------------------------------------
-- VERIFICACIÓN POST-CONCILIACIÓN
-- -----------------------------------------------------------------------------
SELECT id, name, sort_order, is_active,
       (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.is_active = 1) AS active_products
  FROM categories c
 WHERE business_id = 1 AND is_active = 1
 ORDER BY sort_order, name;

SELECT id, label, price, is_active
  FROM product_variants
 WHERE business_id = 1 AND product_id = 706
 ORDER BY sort_order, label;
