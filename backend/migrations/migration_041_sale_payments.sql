-- F3.1: Tabla de pagos divididos reales por venta (1 venta -> N medios de pago)
-- Evita crear ventas sintéticas "Cobro compartido 2/2" que distorsionaban métricas,
-- anulaciones y facturación electrónica ARCA.
CREATE TABLE IF NOT EXISTS sale_payments (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  business_id INT UNSIGNED NOT NULL,
  sale_id BIGINT UNSIGNED NOT NULL,
  payment_method VARCHAR(32) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  label VARCHAR(80) NULL DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_sp_sale (sale_id),
  INDEX idx_sp_biz_method (business_id, payment_method)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
