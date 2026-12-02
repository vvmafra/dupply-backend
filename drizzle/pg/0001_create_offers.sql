-- PostgreSQL migration DDL for offers entity (MAR-7)
CREATE TABLE IF NOT EXISTS "offers" (
  "id" text PRIMARY KEY NOT NULL,
  "receivable_id" text NOT NULL REFERENCES "receivables"("id"),
  "attempt_number" integer NOT NULL DEFAULT 1,
  "created_by_account_id" text REFERENCES "accounts"("id"),
  "trade_bill_chain_record_id" text REFERENCES "trade_bill_chain_records"("id"),
  "onchain_trade_bill_id" text,
  "onchain_tx_hash" text,
  "face_value_cents" integer NOT NULL,
  "target_funding_cents" integer NOT NULL,
  "min_retail_funding_cents" integer NOT NULL DEFAULT 0,
  "quota_price_cents" integer NOT NULL,
  "total_quotas" integer NOT NULL,
  "funded_cents" integer NOT NULL DEFAULT 0,
  "fidc_backfill_cents" integer NOT NULL DEFAULT 0,
  "total_discount_bps" integer NOT NULL,
  "investor_return_bps" integer NOT NULL,
  "fidc_return_bps" integer NOT NULL,
  "platform_spread_bps" integer NOT NULL,
  "risk_score_snapshot" integer,
  "risk_level" text NOT NULL DEFAULT 'medium',
  "funding_starts_at" timestamp with time zone,
  "funding_deadline_at" timestamp with time zone NOT NULL,
  "closed_at" timestamp with time zone,
  "status" text NOT NULL DEFAULT 'created',
  "status_history" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  "deleted_at" timestamp with time zone,
  CONSTRAINT "offers_status_check" CHECK ("status" IN ('created','pending_onchain','open','closing_with_fidc','funded','failed','settled')),
  CONSTRAINT "offers_risk_level_check" CHECK ("risk_level" IN ('low','medium','high')),
  CONSTRAINT "offers_attempt_positive_check" CHECK ("attempt_number" >= 1),
  CONSTRAINT "offers_bps_non_negative_check" CHECK (
    "total_discount_bps" > 0
    AND "investor_return_bps" >= 0
    AND "investor_return_bps" <= "total_discount_bps"
    AND "fidc_return_bps" >= 0
    AND "fidc_return_bps" <= "total_discount_bps"
  )
);

CREATE INDEX IF NOT EXISTS "offers_receivable_id_idx" ON "offers" ("receivable_id");
CREATE INDEX IF NOT EXISTS "offers_status_idx" ON "offers" ("status");
CREATE INDEX IF NOT EXISTS "offers_funding_deadline_idx" ON "offers" ("funding_deadline_at");

CREATE UNIQUE INDEX IF NOT EXISTS "offers_onchain_trade_bill_id_unique"
  ON "offers" ("onchain_trade_bill_id")
  WHERE "onchain_trade_bill_id" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "offers_receivable_attempt_unique"
  ON "offers" ("receivable_id", "attempt_number")
  WHERE "deleted_at" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "offers_one_active_per_receivable_unique"
  ON "offers" ("receivable_id")
  WHERE "deleted_at" IS NULL
    AND "status" IN ('created', 'pending_onchain', 'open', 'closing_with_fidc');

