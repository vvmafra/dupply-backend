import type { Db } from "../../../../infra/database/index.js";
import type { TxExec } from "../../../../infra/database/transaction.js";

export type RefundOfferInvestmentsInput = {
  offerId: string;
  reason: string;
  refundedAt: Date;
};

/**
 * Stub port for MAR-9: when offer_investments exists, MAR-9 wires the concrete atomic
 * balance refund into AppDeps.refundOfferInvestments inside the same DB transaction.
 */
export function defaultRefundOfferInvestments(
  _tx: Db,
  _exec: TxExec,
  _input: RefundOfferInvestmentsInput,
): void {
  // No-op until MAR-9 wires offer_investments refund logic
}

