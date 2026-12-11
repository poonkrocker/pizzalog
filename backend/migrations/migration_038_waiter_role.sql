-- =====================================================================
--  Migración 038 · Rol "mesero" (waiter)
-- =====================================================================
--  El mesero usa el POS igual que un cajero (comandas, cuentas, etc.),
--  pero no puede separar productos de una cuenta a una cuenta bis.
--  Es idempotente: se puede correr más de una vez.
-- =====================================================================

ALTER TABLE users
    MODIFY COLUMN role ENUM('admin','manager','cashier','kitchen','waiter')
        NOT NULL DEFAULT 'cashier';
