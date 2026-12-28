-- Migración 039: Configuración operativa del TPV por negocio (canal por defecto,
-- canales habilitados, flujo de cobro, pantalla inicial, notas rápidas de cocina).

ALTER TABLE businesses
  ADD COLUMN pos_config TEXT NULL AFTER receipt_config;
