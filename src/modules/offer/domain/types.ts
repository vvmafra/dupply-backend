import type { OFFER_RISK_LEVELS, OFFER_STATUSES } from "../../../infra/database/schema.runtime.js";

export type OfferStatus = (typeof OFFER_STATUSES)[number];
export type OfferRiskLevel = (typeof OFFER_RISK_LEVELS)[number];

export type OfferStatusEvent = {
  from: string | null;
  to: string;
  actorKind: "user" | "system";
  actorId: string | null;
  actorRole: string | null;
  timestamp: string;
  metadata?: Record<string, unknown>;
};

export type OfferRow = {
  id: string;
  receivableId: string;
  attemptNumber: number;
  idempotencyKey: string | null;
  createdByAccountId: string | null;
  tradeBillChainRecordId: string | null;
  onchainTradeBillId: string | null;
  onchainTxHash: string | null;
  /** API response values in reais (converted from cents). */
  faceValue: number;
  targetFunding: number;
  minRetailFunding: number;
  quotaPrice: number;
  totalQuotas: number;
  quotasSold: number;
  remainingQuotas: number;
  subQuotaRemainder: number;
  funded: number;
  fidcBackfill: number;
  totalDiscountBps: number;
  investorReturnBps: number;
  fidcReturnBps: number;
  platformSpreadBps: number;
  riskScoreSnapshot: number | null;
  riskLevel: OfferRiskLevel;
  fundingStartsAt: Date | null;
  fundingDeadlineAt: Date;
  closedAt: Date | null;
  status: OfferStatus;
  statusHistory: OfferStatusEvent[];
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
};

/**
 * Investor-safe offer projection: strips internal audit & counterparty links.
 */
export type PublicOfferRow = {
  id: string;
  attemptNumber: number;
  onchainTradeBillId: string | null;
  faceValue: number;
  targetFunding: number;
  minRetailFunding: number;
  quotaPrice: number;
  totalQuotas: number;
  quotasSold: number;
  remainingQuotas: number;
  funded: number;
  fidcBackfill: number;
  estimatedInvestorReturnBps: number;
  riskScoreSnapshot: number | null;
  riskLevel: OfferRiskLevel;
  fundingStartsAt: Date | null;
  fundingDeadlineAt: Date;
  closedAt: Date | null;
  status: OfferStatus;
  createdAt: Date;
};

export type OfferSettlementDistribution = {
  totalPaidCents: number;
  retailPrincipalCents: number;
  retailYieldCents: number;
  retailTotalCents: number;
  fidcPrincipalCents: number;
  fidcYieldCents: number;
  fidcTotalCents: number;
  platformSpreadCents: number;
};
