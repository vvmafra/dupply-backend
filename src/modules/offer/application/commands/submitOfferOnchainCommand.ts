import { eq } from "drizzle-orm";

import type { AppDeps } from "../../../../compose/deps.js";
import { offers } from "../../../../infra/database/schema.runtime.js";
import { assertOfferTransition, OFFER_STATUS } from "../../domain/transitions.js";
import type { OfferStatus } from "../../domain/types.js";
import {
  appendOfferStatusHistory,
  loadOfferOrThrow,
  mapOfferRow,
  type OfferCommandResponse,
} from "../offerHelpers.js";

export type SubmitOfferOnchainInput = {
  offerId: string;
  actorId: string;
  actorRole: string;
  tradeBillChainRecordId?: string;
  onchainTxHash?: string;
};

export async function executeSubmitOfferOnchain(
  deps: AppDeps,
  input: SubmitOfferOnchainInput,
): Promise<OfferCommandResponse> {
  const offer = await loadOfferOrThrow(deps, input.offerId);
  const from = offer.status as OfferStatus;

  if (from === OFFER_STATUS.PENDING_ONCHAIN) {
    return {
      idempotentReplay: true,
      message:
        "Oferta já submetida para emissão on-chain anteriormente; aguardando confirmação.",
      offer: mapOfferRow(offer),
    };
  }

  assertOfferTransition(from, OFFER_STATUS.PENDING_ONCHAIN, {
    kind: "user",
    role: input.actorRole,
  });

  const now = new Date();
  await deps.db
    .update(offers)
    .set({
      status: OFFER_STATUS.PENDING_ONCHAIN,
      tradeBillChainRecordId: input.tradeBillChainRecordId ?? offer.tradeBillChainRecordId,
      onchainTxHash: input.onchainTxHash ?? offer.onchainTxHash,
      statusHistory: appendOfferStatusHistory(offer.statusHistory, {
        from,
        to: OFFER_STATUS.PENDING_ONCHAIN,
        actorKind: "user",
        actorId: input.actorId,
        actorRole: input.actorRole,
        timestamp: now.toISOString(),
        ...(input.onchainTxHash ? { metadata: { onchainTxHash: input.onchainTxHash } } : {}),
      }),
      updatedAt: now,
    })
    .where(eq(offers.id, offer.id));

  const updated = await loadOfferOrThrow(deps, offer.id);
  return {
    idempotentReplay: false,
    offer: mapOfferRow(updated),
  };
}

