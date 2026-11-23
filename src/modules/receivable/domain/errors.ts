export const RECEIVABLE_ERROR_CODES = {
  NOT_FOUND: "receivable_not_found",
  FORBIDDEN: "forbidden",
  NOT_OWNER: "not_owner",
  METADATA_LOCKED: "metadata_locked",
  INCOMPLETE_METADATA: "incomplete_metadata",
  INVALID_FISCAL_DOCUMENT_KEY: "invalid_fiscal_document_key",
  SELLER_PAYER_MUST_DIFFER: "seller_and_payer_must_differ",
  PROPOSED_VALUE_REQUIRED: "proposed_value_required_for_offer",
  PROPOSED_VALUE_FORBIDDEN: "proposed_value_not_allowed_for_reprove",
  INVALID_DISCOUNT_BPS: "invalid_discount_bps",
  SOFT_DELETED: "receivable_deleted",
  DUPLICATE_BILL_NUMBER: "duplicate_bill_number",
  DUPLICATE_FISCAL_KEY: "duplicate_fiscal_document_key",
} as const;

export type ReceivableErrorCode =
  (typeof RECEIVABLE_ERROR_CODES)[keyof typeof RECEIVABLE_ERROR_CODES];

export class ReceivableError extends Error {
  constructor(readonly code: ReceivableErrorCode) {
    super(code);
    this.name = "ReceivableError";
  }
}
