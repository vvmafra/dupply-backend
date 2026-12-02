CREATE TABLE `offers` (
	`id` text PRIMARY KEY NOT NULL,
	`receivable_id` text NOT NULL,
	`attempt_number` integer DEFAULT 1 NOT NULL,
	`created_by_account_id` text,
	`trade_bill_chain_record_id` text,
	`onchain_trade_bill_id` text,
	`onchain_tx_hash` text,
	`face_value_cents` integer NOT NULL,
	`target_funding_cents` integer NOT NULL,
	`min_retail_funding_cents` integer DEFAULT 0 NOT NULL,
	`quota_price_cents` integer NOT NULL,
	`total_quotas` integer NOT NULL,
	`funded_cents` integer DEFAULT 0 NOT NULL,
	`fidc_backfill_cents` integer DEFAULT 0 NOT NULL,
	`total_discount_bps` integer NOT NULL,
	`investor_return_bps` integer NOT NULL,
	`fidc_return_bps` integer NOT NULL,
	`platform_spread_bps` integer NOT NULL,
	`risk_score_snapshot` integer,
	`risk_level` text DEFAULT 'medium' NOT NULL,
	`funding_starts_at` integer,
	`funding_deadline_at` integer NOT NULL,
	`closed_at` integer,
	`status` text DEFAULT 'created' NOT NULL,
	`status_history` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`receivable_id`) REFERENCES `receivables`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`trade_bill_chain_record_id`) REFERENCES `trade_bill_chain_records`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "offers_status_check" CHECK("offers"."status" IN ('created','pending_onchain','open','closing_with_fidc','funded','failed','settled')),
	CONSTRAINT "offers_risk_level_check" CHECK("offers"."risk_level" IN ('low','medium','high')),
	CONSTRAINT "offers_attempt_positive_check" CHECK("offers"."attempt_number" >= 1),
	CONSTRAINT "offers_bps_non_negative_check" CHECK("offers"."total_discount_bps" > 0 AND "offers"."investor_return_bps" >= 0 AND "offers"."investor_return_bps" <= "offers"."total_discount_bps" AND "offers"."fidc_return_bps" >= 0 AND "offers"."fidc_return_bps" <= "offers"."total_discount_bps")
);
--> statement-breakpoint
CREATE INDEX `offers_receivable_id_idx` ON `offers` (`receivable_id`);--> statement-breakpoint
CREATE INDEX `offers_status_idx` ON `offers` (`status`);--> statement-breakpoint
CREATE INDEX `offers_funding_deadline_idx` ON `offers` (`funding_deadline_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `offers_onchain_trade_bill_id_unique` ON `offers` (`onchain_trade_bill_id`) WHERE "offers"."onchain_trade_bill_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `offers_receivable_attempt_unique` ON `offers` (`receivable_id`,`attempt_number`) WHERE "offers"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `offers_one_active_per_receivable_unique` ON `offers` (`receivable_id`) WHERE "offers"."deleted_at" IS NULL
          AND "offers"."status" IN ('created','pending_onchain','open','closing_with_fidc');