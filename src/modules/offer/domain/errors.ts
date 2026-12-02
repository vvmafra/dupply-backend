export const OFFER_ERROR_CODES = {
  NOT_FOUND: "offer_not_found",
  FORBIDDEN: "forbidden",
  ACTIVE_OFFER_ALREADY_EXISTS: "active_offer_already_exists",
  DUPLICATE_ATTEMPT_NUMBER: "duplicate_offer_attempt_number",
  RECEIVABLE_NOT_CONFIRMED: "receivable_not_confirmed",
  INVALID_OFFER_ECONOMICS: "invalid_offer_economics",
  INVALID_QUOTA_CONFIGURATION: "invalid_quota_configuration",
  INVALID_FUNDING_DEADLINE: "invalid_funding_deadline",
  SOFT_DELETED: "offer_deleted",
} as const;

export type OfferErrorCode = (typeof OFFER_ERROR_CODES)[keyof typeof OFFER_ERROR_CODES];

export class OfferError extends Error {
  constructor(readonly code: OfferErrorCode) {
    super(code);
    this.name = "OfferError";
  }
}

