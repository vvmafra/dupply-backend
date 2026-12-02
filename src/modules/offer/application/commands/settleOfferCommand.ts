import { eq } from "drizzle-orm";

import type { AppDeps } from "../../../../compose/deps.js";
import { offers } from "../../../../infra/database/schema.runtime.js";
import { runTransaction } from "../../../../infra/database/transaction.js";
import { RECEIVABLE_STATUS } from "../../../receivable/domain/transitions.js";
import { calculateSettlementDistribution } from "../../domain/economics.js";
import { assertOfferTransition, OFFER_STATUS } from "../../domain/transitions.js";
import type { OfferSettlementDistribution, OfferStatus } from "../../domain/types.js";
import {
  appendOfferStatusHistory,
  enqueueReceivableSyncInTx,
  loadOfferOrThrow,
  loadReceivableForOfferOrThrow,
  mapOfferRow,
  type OfferCommandResponse,
} from "../offerHelpers.js";

export type SettleOfferInput = {
  offerId: string;
  outcome: "settled" | "settled_by_coobligation";
};

export type SettleOfferResponse = OfferCommandResponse & {
  distribution: OfferSettlementDistribution;
};

export async function executeSettleOffer(
  deps: AppDeps,
  input: SettleOfferInput,
): Promise<SettleOfferResponse> {
  const offer = await loadOfferOrThrow(deps, input.offerId);
  const from = offer.status as OfferStatus;

  const distribution = calculateSettlementDistribution({
    faceValueCents: offer.faceValueCents,
    targetFundingCents: offer.targetFundingCents,
    fundedCents: offer.fundedCents,
    fidcBackfillCents: offer.fidcBackfillCents,
    investorReturnBps: offer.investorReturnBps,
    fidcReturnBps: offer.fidcReturnBps,
  });

  if (from === OFFER_STATUS.SETTLED) {
    return {
      idempotentReplay: true,
      message: "Oferta já foi liquidada anteriormente; retornando estado atual e rateio salvo.",
      offer: mapOfferRow(offer),
      distribution,
    };
  }

  assertOfferTransition(from, OFFER_STATUS.SETTLED, { kind: "system" });

  const receivable = await loadReceivableForOfferOrThrow(deps, offer.receivableId);
  const targetReceivableStatus =
    input.outcome === "settled_by_coobligation"
      ? RECEIVABLE_STATUS.SETTLED_BY_COOBLIGATION
      : RECEIVABLE_STATUS.SETTLED;

  const now = new Date();
  const nextHistory = appendOfferStatusHistory(offer.statusHistory, {
    from,
    to: OFFER_STATUS.SETTLED,
    actorKind: "system",
    actorId: null,
    actorRole: null,
    timestamp: now.toISOString(),
    metadata: {
      outcome: input.outcome,
      distribution,
    },
  });

  await runTransaction(deps.db, deps.config.DATABASE_URL, (tx, exec) => {
    exec(
      tx
        .update(offers)
        .set({
          status: OFFER_STATUS.SETTLED,
          statusHistory: nextHistory,
          updatedAt: now,
        })
        .where(eq(offers.id, offer.id)),
    );

    enqueueReceivableSyncInTx(tx, exec, {
      receivable,
      toStatus: targetReceivableStatus,
      now,
      metadata: { offerId: offer.id, outcome: input.outcome },
    });
  });

  const updated = await loadOfferOrThrow(deps, offer.id);
  return {
    idempotentReplay: false,
    offer: mapOfferRow(updated),
    distribution,
  };
}

