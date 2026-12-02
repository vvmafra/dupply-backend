import { eq } from "drizzle-orm";

import type { AppDeps } from "../../../../compose/deps.js";
import { offers } from "../../../../infra/database/schema.runtime.js";
import { runTransaction } from "../../../../infra/database/transaction.js";
import { RECEIVABLE_STATUS } from "../../../receivable/domain/transitions.js";
import { resolveOfferClose } from "../../domain/economics.js";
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

export type CloseOfferInput = {
  offerId: string;
  actor: { kind: "system" } | { kind: "user"; actorId: string; role: string };
  reason?: string;
};

export async function executeCloseOffer(
  deps: AppDeps,
  input: CloseOfferInput,
): Promise<OfferCommandResponse> {
  const offer = await loadOfferOrThrow(deps, input.offerId);
  const from = offer.status as OfferStatus;

  if (
    from === OFFER_STATUS.CLOSING_WITH_FIDC ||
    from === OFFER_STATUS.FUNDED ||
    from === OFFER_STATUS.FAILED ||
    from === OFFER_STATUS.SETTLED
  ) {
    return {
      idempotentReplay: true,
      message: "Oferta já foi encerrada anteriormente; retornando estado atual salvo.",
      offer: mapOfferRow(offer),
    };
  }

  const resolution = resolveOfferClose({
    fundedCents: offer.fundedCents,
    minRetailFundingCents: offer.minRetailFundingCents,
    targetFundingCents: offer.targetFundingCents,
  });

  const transitionActor =
    input.actor.kind === "system"
      ? { kind: "system" as const }
      : { kind: "user" as const, role: input.actor.role };

  // `open -> funded` strictly requires system actor at domain transition layer
  assertOfferTransition(
    from,
    resolution.nextStatus,
    resolution.nextStatus === OFFER_STATUS.FUNDED ? { kind: "system" } : transitionActor,
  );
  if (input.actor.kind === "user" && input.actor.role !== "admin") {
    assertOfferTransition(from, OFFER_STATUS.CLOSING_WITH_FIDC, transitionActor);
  }

  const receivable = await loadReceivableForOfferOrThrow(deps, offer.receivableId);
  const now = new Date();
  const actorId = input.actor.kind === "user" ? input.actor.actorId : null;
  const actorRole = input.actor.kind === "user" ? input.actor.role : null;

  const nextHistory = appendOfferStatusHistory(offer.statusHistory, {
    from,
    to: resolution.nextStatus,
    actorKind: input.actor.kind,
    actorId,
    actorRole,
    timestamp: now.toISOString(),
    metadata: {
      outcome: resolution.outcome,
      fundedCents: offer.fundedCents,
      fidcBackfillCents: resolution.fidcBackfillCents,
      ...(input.reason ? { reason: input.reason } : {}),
    },
  });

  await runTransaction(deps.db, deps.config.DATABASE_URL, (tx, exec) => {
    exec(
      tx
        .update(offers)
        .set({
          status: resolution.nextStatus,
          fidcBackfillCents: resolution.fidcBackfillCents,
          closedAt: resolution.nextStatus === OFFER_STATUS.CLOSING_WITH_FIDC ? null : now,
          statusHistory: nextHistory,
          updatedAt: now,
        })
        .where(eq(offers.id, offer.id)),
    );

    if (resolution.outcome === "failed") {
      deps.refundOfferInvestments?.(tx, exec, {
        offerId: offer.id,
        reason: input.reason ?? "below_minimum_funding",
        refundedAt: now,
      });
      enqueueReceivableSyncInTx(tx, exec, {
        receivable,
        toStatus: RECEIVABLE_STATUS.CONFIRMED,
        now,
        metadata: { reason: "offer_failed_rollback", offerId: offer.id },
      });
    } else if (resolution.outcome === "full") {
      enqueueReceivableSyncInTx(tx, exec, {
        receivable,
        toStatus: RECEIVABLE_STATUS.FUNDED,
        now,
        metadata: { offerId: offer.id },
      });
    }
  });

  const updated = await loadOfferOrThrow(deps, offer.id);
  return {
    idempotentReplay: false,
    offer: mapOfferRow(updated),
  };
}

