import { OFFER_ERROR_CODES, OfferError } from "./errors.js";
import { OFFER_STATUS } from "./transitions.js";
import type { OfferRiskLevel, OfferStatus } from "./types.js";

export type OfferStructureInput = {
  faceValueCents: number;
  targetFundingCents: number;
  minRetailFundingCents: number;
  quotaPriceCents: number;
  totalDiscountBps: number;
  investorReturnBps: number;
  fidcReturnBps: number;
};

export type OfferStructureResult = {
  totalQuotas: number;
  retailCapCents: number;
  subQuotaRemainderCents: number;
  platformSpreadBps: number;
};

/**
 * Computes exact integer quota count and validates offer economics in cents & bps:
 * - `targetFundingCents` is never rounded up; it equals the seller's net payout.
 * - `totalQuotas = Math.floor(targetFundingCents / quotaPriceCents)` exposes whole retail quotas.
 * - `subQuotaRemainderCents` (< 1 quota) is absorbed by the FIDC on offer close.
 * - Investor and FIDC bps cannot exceed `totalDiscountBps` (preventing negative platform spread).
 */
export function computeOfferStructure(input: OfferStructureInput): OfferStructureResult {
  const {
    faceValueCents,
    targetFundingCents,
    minRetailFundingCents,
    quotaPriceCents,
    totalDiscountBps,
    investorReturnBps,
    fidcReturnBps,
  } = input;

  if (
    !Number.isInteger(faceValueCents) ||
    !Number.isInteger(targetFundingCents) ||
    !Number.isInteger(minRetailFundingCents) ||
    faceValueCents <= 0 ||
    targetFundingCents <= 0 ||
    targetFundingCents >= faceValueCents ||
    minRetailFundingCents < 0 ||
    minRetailFundingCents > targetFundingCents
  ) {
    throw new OfferError(OFFER_ERROR_CODES.INVALID_OFFER_ECONOMICS);
  }

  if (
    !Number.isInteger(totalDiscountBps) ||
    !Number.isInteger(investorReturnBps) ||
    !Number.isInteger(fidcReturnBps) ||
    totalDiscountBps <= 0 ||
    totalDiscountBps >= 10000 ||
    investorReturnBps < 0 ||
    investorReturnBps > totalDiscountBps ||
    fidcReturnBps < 0 ||
    fidcReturnBps > totalDiscountBps
  ) {
    throw new OfferError(OFFER_ERROR_CODES.INVALID_OFFER_ECONOMICS);
  }

  if (
    !Number.isInteger(quotaPriceCents) ||
    quotaPriceCents <= 0 ||
    quotaPriceCents > targetFundingCents
  ) {
    throw new OfferError(OFFER_ERROR_CODES.INVALID_QUOTA_CONFIGURATION);
  }

  const totalQuotas = Math.floor(targetFundingCents / quotaPriceCents);
  const retailCapCents = totalQuotas * quotaPriceCents;
  const subQuotaRemainderCents = targetFundingCents - retailCapCents;
  const platformSpreadBps = totalDiscountBps - investorReturnBps;

  return {
    totalQuotas,
    retailCapCents,
    subQuotaRemainderCents,
    platformSpreadBps,
  };
}

export function mapRiskScoreToLevel(score?: number | null): OfferRiskLevel {
  if (score == null || Number.isNaN(score)) return "medium";
  if (score >= 75) return "low";
  if (score >= 50) return "medium";
  return "high";
}

export type OfferCloseResolution =
  | {
      outcome: "failed";
      nextStatus: typeof OFFER_STATUS.FAILED;
      fidcBackfillCents: 0;
    }
  | {
      outcome: "full";
      nextStatus: typeof OFFER_STATUS.FUNDED;
      fidcBackfillCents: 0;
    }
  | {
      outcome: "partial_with_fidc";
      nextStatus: typeof OFFER_STATUS.CLOSING_WITH_FIDC;
      fidcBackfillCents: number;
    };

/**
 * Deterministic closing resolution at deadline D-x (or manual close):
 * - Below `minRetailFundingCents` -> failed (refund retail investors, rollback receivable).
 * - `fundedCents >= targetFundingCents` -> full without FIDC backfill.
 * - Otherwise -> partial_with_fidc covering the exact remaining cents (including sub-quota remainder).
 */
export function resolveOfferClose(input: {
  fundedCents: number;
  minRetailFundingCents: number;
  targetFundingCents: number;
}): OfferCloseResolution {
  const { fundedCents, minRetailFundingCents, targetFundingCents } = input;

  if (fundedCents < minRetailFundingCents) {
    return {
      outcome: "failed",
      nextStatus: OFFER_STATUS.FAILED,
      fidcBackfillCents: 0,
    };
  }

  if (fundedCents >= targetFundingCents) {
    return {
      outcome: "full",
      nextStatus: OFFER_STATUS.FUNDED,
      fidcBackfillCents: 0,
    };
  }

  return {
    outcome: "partial_with_fidc",
    nextStatus: OFFER_STATUS.CLOSING_WITH_FIDC,
    fidcBackfillCents: targetFundingCents - fundedCents,
  };
}

export function isClosingOutcomeStatus(status: OfferStatus): boolean {
  return status === OFFER_STATUS.FAILED || status === OFFER_STATUS.FUNDED;
}

