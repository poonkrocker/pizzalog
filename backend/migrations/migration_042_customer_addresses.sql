-- Soporte multi-dirección para clientes (1 cliente -> N direcciones)
-- Mantiene sincronizada customers.address con la dirección principal para compatibilidad total.
CREATE TABLE IF NOT EXISTS customer_addresses (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  business_id INT UNSIGNED NOT NULL,
  customer_id INT UNSIGNED NOT NULL,
  label VARCHAR(60) NULL DEFAULT NULL,
  address VARCHAR(255) NOT NULL,
  notes VARCHAR(255) NULL DEFAULT NULL,
  is_primary TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_ca_customer (business_id, customer_id),
  INDEX idx_ca_biz (business_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Migrar direcciones existentes de customers.address que aún no estén en customer_addresses
INSERT INTO customer_addresses (business_id, customer_id, label, address, is_primary)
SELECT c.business_id, c.id, 'Principal', TRIM(c.address), 1
  FROM customers c
 WHERE c.address IS NOT NULL
   AND TRIM(c.address) != ''
   AND NOT EXISTS (
     SELECT 1 FROM customer_addresses ca
      WHERE ca.business_id = c.business_id AND ca.customer_id = c.id
   );
