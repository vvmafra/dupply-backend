-- PostgreSQL incremental DDL: idempotency_key on offers (MAR-8)
ALTER TABLE "offers" ADD COLUMN IF NOT EXISTS "idempotency_key" text;

CREATE UNIQUE INDEX IF NOT EXISTS "offers_idempotency_key_unique"
  ON "offers" ("idempotency_key")
  WHERE "idempotency_key" IS NOT NULL;

