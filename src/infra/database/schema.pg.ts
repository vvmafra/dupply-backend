import { check, index, pgTable, text, timestamp, uniqueIndex, integer, real } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/** Human authentication identity (seller | risk_analyst | admin | investor). */
export const ACCOUNT_STATUSES = ["active", "inactive"] as const;
export const ACCOUNT_ROLES = ["seller", "risk_analyst", "admin", "investor"] as const;

export const accounts = pgTable(
  "accounts",
  {
    id: text("id").primaryKey(),
    status: text("status").notNull().default("active"),
    email: text("email").notNull().unique(),
    passwordHash: text("password_hash").notNull(),
    role: text("role").notNull(),
    refreshToken: text("refresh_token"),
    refreshTokenLookup: text("refresh_token_lookup"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    check(
      "accounts_status_check",
      sql`${t.status} IN ('active', 'inactive')`,
    ),
    check(
      "accounts_role_check",
      sql`${t.role} IN ('seller', 'risk_analyst', 'admin', 'investor')`,
    ),
    index("accounts_role_idx").on(t.role),
    index("accounts_refresh_token_lookup_idx").on(t.refreshTokenLookup),
  ],
);

export const rampQuotes = pgTable(
  "ramp_quotes",
  {
    id: text("id").primaryKey(),
    userId: text("user_id"),
    provider: text("provider").notNull().default("etherfuse"),
    externalQuoteId: text("external_quote_id").notNull(),
    requestJson: text("request_json").notNull(),
    responseJson: text("response_json").notNull(),
    expiresAtMs: text("expires_at_ms"),
    status: text("status").notNull().default("active"),
    createdAtMs: text("created_at_ms").notNull(),
  },
  (t) => [index("ramp_quotes_external_quote_id_idx").on(t.externalQuoteId)],
);

export const rampOrders = pgTable(
  "ramp_orders",
  {
    id: text("id").primaryKey(),
    userId: text("user_id"),
    rampQuoteId: text("ramp_quote_id")
      .notNull()
      .references(() => rampQuotes.id),
    externalOrderId: text("external_order_id").notNull(),
    status: text("status").notNull().default("created"),
    requestJson: text("request_json").notNull(),
    responseJson: text("response_json"),
    createdAtMs: text("created_at_ms").notNull(),
    updatedAtMs: text("updated_at_ms").notNull(),
  },
  (t) => [
    index("ramp_orders_external_order_id_idx").on(t.externalOrderId),
    index("ramp_orders_ramp_quote_id_idx").on(t.rampQuoteId),
  ],
);

export const tradeBillDrafts = pgTable("trade_bill_drafts", {
  id: text("id").primaryKey(),
  issuerPublicKey: text("issuer_public_key").notNull(),
  status: text("status").notNull().default("draft"),
  payloadJson: text("payload_json").notNull(),
  unsignedXdr: text("unsigned_xdr"),
  assembledJson: text("assembled_json"),
  simulationLedger: text("simulation_ledger"),
  predictedChainId: text("predicted_chain_id"),
  lastError: text("last_error"),
  createdAtMs: text("created_at_ms").notNull(),
  updatedAtMs: text("updated_at_ms").notNull(),
});

export const SELLER_STATUSES = ["created", "in_review", "active", "inactive"] as const;

export const sellers = pgTable(
  "sellers",
  {
    id: text("id").primaryKey(),
    status: text("status").notNull().default("created"),
    name: text("name").notNull(),
    companyMetaData: text("company_meta_data").notNull(),
    legalRepresentativeMetaData: text("legal_representative_meta_data").notNull(),
    businessRelationsMetaData: text("business_relations_meta_data").notNull(),
    accountId: text("account_id")
      .notNull()
      .unique()
      .references(() => accounts.id),
    walletId: text("wallet_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    check(
      "sellers_status_check",
      sql`${t.status} IN ('created', 'in_review', 'active', 'inactive')`,
    ),
    index("sellers_status_idx").on(t.status),
    index("sellers_account_id_idx").on(t.accountId),
  ],
);

export const WALLET_STATUSES = ["active", "inactive"] as const;
export const WALLET_NETWORKS = ["testnet", "mainnet"] as const;
export const WALLET_TYPES = ["smart_account", "classic_wallet"] as const;
export const WALLET_PARENT_TYPES = ["seller", "platform"] as const;

export const wallets = pgTable(
  "wallets",
  {
    id: text("id").primaryKey(),
    status: text("status").notNull().default("active"),
    network: text("network").notNull(),
    address: text("address").notNull(),
    type: text("type").notNull(),
    credentialId: text("credential_id"),
    secretEncrypted: text("secret_encrypted"),
    signerPublicKey: text("signer_public_key").notNull(),
    createdTxHash: text("created_tx_hash"),
    parentType: text("parent_type").notNull(),
    sellerId: text("seller_id").references(() => sellers.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    check("wallets_status_check", sql`${t.status} IN ('active', 'inactive')`),
    check("wallets_network_check", sql`${t.network} IN ('testnet', 'mainnet')`),
    check(
      "wallets_type_check",
      sql`${t.type} IN ('smart_account', 'classic_wallet')`,
    ),
    check(
      "wallets_parent_type_check",
      sql`${t.parentType} IN ('seller', 'platform')`,
    ),
    index("wallets_seller_id_idx").on(t.sellerId),
    index("wallets_address_network_idx").on(t.address, t.network),
    uniqueIndex("wallets_seller_network_active_unique")
      .on(t.sellerId, t.network)
      .where(
        sql`${t.status} = 'active' AND ${t.parentType} = 'seller' AND ${t.deletedAt} IS NULL`,
      ),
  ],
);

export const payers = pgTable("payers", {
  id: text("id").primaryKey(),
  status: text("status").notNull().default("active"),
  legalName: text("legal_name").notNull(),
  email: text("email").notNull(),
  cnpj: text("cnpj").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

export const receivables = pgTable(
  "receivables",
  {
    id: text("id").primaryKey(),
    status: text("status").notNull().default("draft"),
    sellerId: text("seller_id").notNull().references(() => sellers.id),
    payerId: text("payer_id").notNull().references(() => payers.id),
    receivableMetaData: text("receivable_meta_data"),
    canonicalBusinessKey: text("canonical_business_key"),
    aiReport: text("ai_report"),
    aiReportPdfUrl: text("ai_report_pdf_url"),
    aiRiskScore: integer("ai_risk_score"),
    normalizedBillNumber: text("normalized_bill_number"),
    normalizedFiscalDocumentKey: text("normalized_fiscal_document_key"),
    value: text("value").notNull(),
    proposedValue: text("proposed_value"),
    approvedDiscountBps: integer("approved_discount_bps"),
    netSellerValueCents: integer("net_seller_value_cents"),
    reviewedByAnalystId: text("reviewed_by_analyst_id"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    statusHistory: text("status_history"),
    /** @deprecated Will move to offers table in MAR-7 */
    fundedCents: integer("funded_cents").notNull().default(0),
    /** @deprecated Will move to offers table in MAR-7 */
    targetFundingCents: integer("target_funding_cents").notNull().default(0),
    /** @deprecated Will move to offers table in MAR-7 */
    yieldRateAnnual: real("yield_rate_annual").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    index("receivables_seller_id_idx").on(t.sellerId),
    index("receivables_payer_id_idx").on(t.payerId),
    index("receivables_status_idx").on(t.status),
    index("receivables_seller_bill_idx").on(t.sellerId, t.normalizedBillNumber),
    index("receivables_seller_fiscal_key_idx").on(t.sellerId, t.normalizedFiscalDocumentKey),
    index("receivables_canonical_business_key_idx").on(t.canonicalBusinessKey),
    uniqueIndex("receivables_seller_bill_active_unique")
      .on(t.sellerId, t.normalizedBillNumber)
      .where(
        sql`${t.deletedAt} IS NULL
          AND ${t.normalizedBillNumber} IS NOT NULL
          AND ${t.status} NOT IN ('reproved','seller_rejected','rejected')`,
      ),
    uniqueIndex("receivables_seller_fiscal_key_active_unique")
      .on(t.sellerId, t.normalizedFiscalDocumentKey)
      .where(
        sql`${t.deletedAt} IS NULL
          AND ${t.normalizedFiscalDocumentKey} IS NOT NULL
          AND ${t.status} NOT IN ('reproved','seller_rejected','rejected')`,
      ),
    uniqueIndex("receivables_canonical_business_key_active_unique")
      .on(t.canonicalBusinessKey)
      .where(
        sql`${t.deletedAt} IS NULL
          AND ${t.canonicalBusinessKey} IS NOT NULL
          AND ${t.status} NOT IN ('reproved','seller_rejected','rejected')`,
      ),
  ],
);

export const tradeBillChainRecords = pgTable(
  "trade_bill_chain_records",
  {
    id: text("id").primaryKey(),
    draftId: text("draft_id")
      .notNull()
      .references(() => tradeBillDrafts.id),
    network: text("network").notNull(),
    contractId: text("contract_id").notNull(),
    chainBillId: text("chain_bill_id").notNull(),
    txHash: text("tx_hash").notNull(),
    ledger: text("ledger"),
    issuedAtLedger: text("issued_at_ledger"),
    createdAtMs: text("created_at_ms").notNull(),
  },
  (t) => [
    uniqueIndex("trade_bill_chain_unique_on_chain_id").on(
      t.chainBillId,
      t.contractId,
      t.network,
    ),
    index("trade_bill_chain_tx_hash_idx").on(t.txHash),
    index("trade_bill_chain_draft_id_idx").on(t.draftId),
  ],
);

export const investors = pgTable(
  "investors",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    accountId: text("account_id")
      .notNull()
      .unique()
      .references(() => accounts.id),
    balanceCents: integer("balance_cents").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    index("investors_account_id_idx").on(t.accountId),
  ],
);

export const investorDeposits = pgTable(
  "investor_deposits",
  {
    id: text("id").primaryKey(),
    investorId: text("investor_id")
      .notNull()
      .references(() => investors.id),
    amountCents: integer("amount_cents").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    externalTxId: text("external_tx_id"),
    status: text("status").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("investor_deposits_idempotency_key_idx").on(t.investorId, t.idempotencyKey),
    index("investor_deposits_investor_id_idx").on(t.investorId),
  ],
);

export const investorWithdrawals = pgTable(
  "investor_withdrawals",
  {
    id: text("id").primaryKey(),
    investorId: text("investor_id")
      .notNull()
      .references(() => investors.id),
    amountCents: integer("amount_cents").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    pixKey: text("pix_key").notNull(),
    status: text("status").notNull().default("completed"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("investor_withdrawals_idempotency_key_idx").on(t.investorId, t.idempotencyKey),
    index("investor_withdrawals_investor_id_idx").on(t.investorId),
  ],
);

export const investorInvestments = pgTable(
  "investor_investments",
  {
    id: text("id").primaryKey(),
    investorId: text("investor_id")
      .notNull()
      .references(() => investors.id),
    receivableId: text("receivable_id")
      .notNull()
      .references(() => receivables.id),
    amountCents: integer("amount_cents").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    status: text("status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("investor_investments_idempotency_key_idx").on(t.investorId, t.idempotencyKey),
    index("investor_investments_investor_id_idx").on(t.investorId),
    index("investor_investments_receivable_id_idx").on(t.receivableId),
  ],
);

export const OFFER_STATUSES = [
  "created",
  "pending_onchain",
  "open",
  "closing_with_fidc",
  "funded",
  "failed",
  "settled",
] as const;

export const OFFER_RISK_LEVELS = ["low", "medium", "high"] as const;

export const offers = pgTable(
  "offers",
  {
    id: text("id").primaryKey(),
    receivableId: text("receivable_id")
      .notNull()
      .references(() => receivables.id),
    attemptNumber: integer("attempt_number").notNull().default(1),
    idempotencyKey: text("idempotency_key"),
    createdByAccountId: text("created_by_account_id").references(() => accounts.id),
    tradeBillChainRecordId: text("trade_bill_chain_record_id").references(
      () => tradeBillChainRecords.id,
    ),
    onchainTradeBillId: text("onchain_trade_bill_id"),
    onchainTxHash: text("onchain_tx_hash"),
    faceValueCents: integer("face_value_cents").notNull(),
    targetFundingCents: integer("target_funding_cents").notNull(),
    minRetailFundingCents: integer("min_retail_funding_cents").notNull().default(0),
    quotaPriceCents: integer("quota_price_cents").notNull(),
    totalQuotas: integer("total_quotas").notNull(),
    fundedCents: integer("funded_cents").notNull().default(0),
    fidcBackfillCents: integer("fidc_backfill_cents").notNull().default(0),
    totalDiscountBps: integer("total_discount_bps").notNull(),
    investorReturnBps: integer("investor_return_bps").notNull(),
    fidcReturnBps: integer("fidc_return_bps").notNull(),
    platformSpreadBps: integer("platform_spread_bps").notNull(),
    riskScoreSnapshot: integer("risk_score_snapshot"),
    riskLevel: text("risk_level").notNull().default("medium"),
    fundingStartsAt: timestamp("funding_starts_at", { withTimezone: true }),
    fundingDeadlineAt: timestamp("funding_deadline_at", { withTimezone: true }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    status: text("status").notNull().default("created"),
    statusHistory: text("status_history"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    check(
      "offers_status_check",
      sql`${t.status} IN ('created','pending_onchain','open','closing_with_fidc','funded','failed','settled')`,
    ),
    check("offers_risk_level_check", sql`${t.riskLevel} IN ('low','medium','high')`),
    check("offers_attempt_positive_check", sql`${t.attemptNumber} >= 1`),
    check(
      "offers_bps_non_negative_check",
      sql`${t.totalDiscountBps} > 0 AND ${t.investorReturnBps} >= 0 AND ${t.investorReturnBps} <= ${t.totalDiscountBps} AND ${t.fidcReturnBps} >= 0 AND ${t.fidcReturnBps} <= ${t.totalDiscountBps}`,
    ),
    index("offers_receivable_id_idx").on(t.receivableId),
    index("offers_status_idx").on(t.status),
    index("offers_funding_deadline_idx").on(t.fundingDeadlineAt),
    uniqueIndex("offers_onchain_trade_bill_id_unique")
      .on(t.onchainTradeBillId)
      .where(sql`${t.onchainTradeBillId} IS NOT NULL`),
    uniqueIndex("offers_idempotency_key_unique")
      .on(t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL`),
    uniqueIndex("offers_receivable_attempt_unique")
      .on(t.receivableId, t.attemptNumber)
      .where(sql`${t.deletedAt} IS NULL`),
    uniqueIndex("offers_one_active_per_receivable_unique")
      .on(t.receivableId)
      .where(
        sql`${t.deletedAt} IS NULL
          AND ${t.status} IN ('created','pending_onchain','open','closing_with_fidc')`,
      ),
  ],
);
