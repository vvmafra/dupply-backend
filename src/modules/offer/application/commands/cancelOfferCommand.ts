import { eq } from "drizzle-orm";

import type { AppDeps } from "../../../../compose/deps.js";
import { offers } from "../../../../infra/database/schema.runtime.js";
import { runTransaction } from "../../../../infra/database/transaction.js";
import { RECEIVABLE_STATUS } from "../../../receivable/domain/transitions.js";
import { assertOfferTransition, OFFER_STATUS } from "../../domain/transitions.js";
import type { OfferStatus } from "../../domain/types.js";
import {
  appendOfferStatusHistory,
  enqueueReceivableSyncInTx,
  loadOfferOrThrow,
  loadReceivableForOfferOrThrow,
  mapOfferRow,
  type OfferCommandResponse,
} from "../offerHelpers.js";

export type CancelOfferInput = {
  offerId: string;
  actorId: string;
  actorRole: string;
  reason?: string;
};

export async function executeCancelOffer(
  deps: AppDeps,
  input: CancelOfferInput,
): Promise<OfferCommandResponse> {
  const offer = await loadOfferOrThrow(deps, input.offerId);
  const from = offer.status as OfferStatus;

  if (from === OFFER_STATUS.FAILED) {
    return {
      idempotentReplay: true,
      message: "Oferta já cancelada anteriormente; retornando estado atual salvo.",
      offer: mapOfferRow(offer),
    };
  }

  assertOfferTransition(from, OFFER_STATUS.FAILED, {
    kind: "user",
    role: input.actorRole,
  });

  const receivable = await loadReceivableForOfferOrThrow(deps, offer.receivableId);
  const now = new Date();
  const reason = input.reason ?? "canceled_by_admin";

  const nextHistory = appendOfferStatusHistory(offer.statusHistory, {
    from,
    to: OFFER_STATUS.FAILED,
    actorKind: "user",
    actorId: input.actorId,
    actorRole: input.actorRole,
    timestamp: now.toISOString(),
    metadata: { reason },
  });

  await runTransaction(deps.db, deps.config.DATABASE_URL, (tx, exec) => {
    exec(
      tx
        .update(offers)
        .set({
          status: OFFER_STATUS.FAILED,
          closedAt: now,
          statusHistory: nextHistory,
          updatedAt: now,
        })
        .where(eq(offers.id, offer.id)),
    );

    deps.refundOfferInvestments?.(tx, exec, {
      offerId: offer.id,
      reason,
      refundedAt: now,
    });

    enqueueReceivableSyncInTx(tx, exec, {
      receivable,
      toStatus: RECEIVABLE_STATUS.CONFIRMED,
      now,
      metadata: { reason: "offer_canceled_rollback", offerId: offer.id },
    });
  });

  const updated = await loadOfferOrThrow(deps, offer.id);
  return {
    idempotentReplay: false,
    offer: mapOfferRow(updated),
  };
}

