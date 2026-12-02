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

export type OpenOfferDirectInput = {
  offerId: string;
  actorId: string;
  actorRole: string;
  onchainTradeBillId?: string;
  onchainTxHash?: string;
  tradeBillChainRecordId?: string;
};

/**
 * Direct admin open endpoint (`POST /v1/offers/:id/open`):
 * Transitions `created -> pending_onchain -> open` (or `pending_onchain -> open`)
 * with deterministic fallback ID in dev/demo when external worker is not running.
 */
export async function executeOpenOfferDirect(
  deps: AppDeps,
  input: OpenOfferDirectInput,
): Promise<OfferCommandResponse> {
  const offer = await loadOfferOrThrow(deps, input.offerId);
  const from = offer.status as OfferStatus;

  if (from === OFFER_STATUS.OPEN) {
    if (
      input.onchainTradeBillId &&
      offer.onchainTradeBillId &&
      offer.onchainTradeBillId !== input.onchainTradeBillId
    ) {
      throw new OfferError(OFFER_ERROR_CODES.ONCHAIN_ID_CONFLICT);
    }
    return {
      idempotentReplay: true,
      message: "Oferta já está aberta para captação; retornando estado atual salvo.",
      offer: mapOfferRow(offer),
    };
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const resolvedChainId = input.onchainTradeBillId ?? offer.onchainTradeBillId ?? `OFFER-CHAIN-${offer.id}`;
  let nextHistory = offer.statusHistory;

  if (from === OFFER_STATUS.CREATED) {
    assertOfferTransition(OFFER_STATUS.CREATED, OFFER_STATUS.PENDING_ONCHAIN, {
      kind: "user",
      role: input.actorRole,
    });
    assertOfferTransition(OFFER_STATUS.PENDING_ONCHAIN, OFFER_STATUS.OPEN, {
      kind: "system",
    });

    nextHistory = appendOfferStatusHistory(nextHistory, {
      from: OFFER_STATUS.CREATED,
      to: OFFER_STATUS.PENDING_ONCHAIN,
      actorKind: "user",
      actorId: input.actorId,
      actorRole: input.actorRole,
      timestamp: nowIso,
      metadata: { mode: "admin_direct_open" },
    });
    nextHistory = appendOfferStatusHistory(nextHistory, {
      from: OFFER_STATUS.PENDING_ONCHAIN,
      to: OFFER_STATUS.OPEN,
      actorKind: "system",
      actorId: null,
      actorRole: null,
      timestamp: nowIso,
      metadata: { onchainTradeBillId: resolvedChainId },
    });
  } else if (from === OFFER_STATUS.PENDING_ONCHAIN) {
    if (input.actorRole !== "admin") {
      // Trigger permission guard consistent with offer transitions
      assertOfferTransition(OFFER_STATUS.CREATED, OFFER_STATUS.PENDING_ONCHAIN, {
        kind: "user",
        role: input.actorRole,
      });
    }
    assertOfferTransition(OFFER_STATUS.PENDING_ONCHAIN, OFFER_STATUS.OPEN, {
      kind: "system",
    });
    nextHistory = appendOfferStatusHistory(nextHistory, {
      from: OFFER_STATUS.PENDING_ONCHAIN,
      to: OFFER_STATUS.OPEN,
      actorKind: "system",
      actorId: null,
      actorRole: null,
      timestamp: nowIso,
      metadata: { onchainTradeBillId: resolvedChainId, triggeredByAdminId: input.actorId },
    });
  } else {
    // Reject invalid transitions (e.g. failed / funded / settled)
    assertOfferTransition(from, OFFER_STATUS.OPEN, { kind: "user", role: input.actorRole });
  }

  try {
    await deps.db
      .update(offers)
      .set({
        status: OFFER_STATUS.OPEN,
        onchainTradeBillId: resolvedChainId,
        onchainTxHash: input.onchainTxHash ?? offer.onchainTxHash,
        tradeBillChainRecordId: input.tradeBillChainRecordId ?? offer.tradeBillChainRecordId,
        fundingStartsAt: now,
        statusHistory: nextHistory,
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

