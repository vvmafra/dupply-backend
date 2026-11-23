PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_receivables` (
	`id` text PRIMARY KEY NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`seller_id` text NOT NULL,
	`payer_id` text NOT NULL,
	`receivable_meta_data` text,
	`canonical_business_key` text,
	`ai_report` text,
	`ai_report_pdf_url` text,
	`ai_risk_score` integer,
	`normalized_bill_number` text,
	`normalized_fiscal_document_key` text,
	`value` text NOT NULL,
	`proposed_value` text,
	`approved_discount_bps` integer,
	`net_seller_value_cents` integer,
	`reviewed_by_analyst_id` text,
	`reviewed_at` integer,
	`status_history` text,
	`funded_cents` integer DEFAULT 0 NOT NULL,
	`target_funding_cents` integer DEFAULT 0 NOT NULL,
	`yield_rate_annual` real DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`seller_id`) REFERENCES `sellers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`payer_id`) REFERENCES `payers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_receivables`("id", "status", "seller_id", "payer_id", "receivable_meta_data", "ai_report", "ai_report_pdf_url", "normalized_bill_number", "normalized_fiscal_document_key", "value", "proposed_value", "status_history", "funded_cents", "target_funding_cents", "yield_rate_annual", "created_at", "updated_at", "deleted_at") SELECT "id", "status", "seller_id", "payer_id", "receivable_meta_data", "ai_report", "ai_report_pdf_url", "normalized_bill_number", "normalized_fiscal_document_key", "value", "proposed_value", "status_history", "funded_cents", "target_funding_cents", "yield_rate_annual", "created_at", "updated_at", "deleted_at" FROM `receivables`;--> statement-breakpoint
DROP TABLE `receivables`;--> statement-breakpoint
ALTER TABLE `__new_receivables` RENAME TO `receivables`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `receivables_seller_id_idx` ON `receivables` (`seller_id`);--> statement-breakpoint
CREATE INDEX `receivables_payer_id_idx` ON `receivables` (`payer_id`);--> statement-breakpoint
CREATE INDEX `receivables_status_idx` ON `receivables` (`status`);--> statement-breakpoint
CREATE INDEX `receivables_seller_bill_idx` ON `receivables` (`seller_id`,`normalized_bill_number`);--> statement-breakpoint
CREATE INDEX `receivables_seller_fiscal_key_idx` ON `receivables` (`seller_id`,`normalized_fiscal_document_key`);--> statement-breakpoint
CREATE INDEX `receivables_canonical_business_key_idx` ON `receivables` (`canonical_business_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `receivables_seller_bill_active_unique` ON `receivables` (`seller_id`,`normalized_bill_number`) WHERE "receivables"."deleted_at" IS NULL
          AND "receivables"."normalized_bill_number" IS NOT NULL
          AND "receivables"."status" NOT IN ('reproved','seller_rejected','rejected');--> statement-breakpoint
CREATE UNIQUE INDEX `receivables_seller_fiscal_key_active_unique` ON `receivables` (`seller_id`,`normalized_fiscal_document_key`) WHERE "receivables"."deleted_at" IS NULL
          AND "receivables"."normalized_fiscal_document_key" IS NOT NULL
          AND "receivables"."status" NOT IN ('reproved','seller_rejected','rejected');--> statement-breakpoint
CREATE UNIQUE INDEX `receivables_canonical_business_key_active_unique` ON `receivables` (`canonical_business_key`) WHERE "receivables"."deleted_at" IS NULL
          AND "receivables"."canonical_business_key" IS NOT NULL
          AND "receivables"."status" NOT IN ('reproved','seller_rejected','rejected');