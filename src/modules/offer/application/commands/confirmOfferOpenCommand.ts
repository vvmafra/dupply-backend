import { eq } from "drizzle-orm";

import type { AppDeps } from "../../../../compose/deps.js";
import { offers } from "../../../../infra/database/schema.runtime.js";
import { OFFER_ERROR_CODES, OfferError } from "../../domain/errors.js";
import { assertOfferTransition, OFFER_STATUS } from "../../domain/transitions.js";
import type { OfferStatus } from "../../domain/types.js";
import {
  appendOfferStatusHistory,
  isOfferUniqueViolation,
  loadOfferOrThrow,
  mapOfferRow,
  type OfferCommandResponse,
} from "../offerHelpers.js";

export type ConfirmOfferOpenInput = {
  offerId: string;
  onchainTradeBillId: string;
  onchainTxHash?: string;
  tradeBillChainRecordId?: string;
};

export async function executeConfirmOfferOpen(
  deps: AppDeps,
  input: ConfirmOfferOpenInput,
): Promise<OfferCommandResponse> {
  const offer = await loadOfferOrThrow(deps, input.offerId);
  const from = offer.status as OfferStatus;

  if (from === OFFER_STATUS.OPEN) {
    if (offer.onchainTradeBillId === input.onchainTradeBillId) {
      return {
        idempotentReplay: true,
        message:
          "Emissão on-chain já confirmada anteriormente para este onchainTradeBillId; retornando estado atual salvo.",
        offer: mapOfferRow(offer),
      };
    }
    throw new OfferError(OFFER_ERROR_CODES.ONCHAIN_ID_CONFLICT);
  }

  assertOfferTransition(from, OFFER_STATUS.OPEN, { kind: "system" });

  const now = new Date();
  try {
    await deps.db
      .update(offers)
      .set({
        status: OFFER_STATUS.OPEN,
        onchainTradeBillId: input.onchainTradeBillId,
        onchainTxHash: input.onchainTxHash ?? offer.onchainTxHash,
        tradeBillChainRecordId: input.tradeBillChainRecordId ?? offer.tradeBillChainRecordId,
        fundingStartsAt: now,
        statusHistory: appendOfferStatusHistory(offer.statusHistory, {
          from,
          to: OFFER_STATUS.OPEN,
          actorKind: "system",
          actorId: null,
          actorRole: null,
          timestamp: now.toISOString(),
          metadata: {
            onchainTradeBillId: input.onchainTradeBillId,
            ...(input.onchainTxHash ? { onchainTxHash: input.onchainTxHash } : {}),
          },
        }),
        updatedAt: now,
      })
      .where(eq(offers.id, offer.id));
  } catch (error) {
    if (isOfferUniqueViolation(error) === "onchain_id") {
      throw new OfferError(OFFER_ERROR_CODES.ONCHAIN_ID_CONFLICT);
    }
    throw error;
  }

  const updated = await loadOfferOrThrow(deps, offer.id);
  return {
    idempotentReplay: false,
    offer: mapOfferRow(updated),
  };
}

