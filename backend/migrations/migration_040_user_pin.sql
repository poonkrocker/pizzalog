-- Migración 040: PIN rápido de 4 dígitos por operador para cambio de turno y autorización de supervisor en TPV
ALTER TABLE users
  ADD COLUMN pin_hash VARCHAR(255) NULL DEFAULT NULL AFTER password_hash;
