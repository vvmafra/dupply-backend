import type { AppDeps } from "../../../../compose/deps.js";
import type { AccountRole } from "../../../account/domain/types.js";
import { OFFER_ERROR_CODES, OfferError } from "../../domain/errors.js";
import { assertCanViewOffer } from "../../domain/policies.js";
import type { OfferRow, PublicOfferRow } from "../../domain/types.js";
import {
  loadOfferOrThrow,
  loadReceivableForOfferOrThrow,
  mapOfferRow,
  mapPublicOfferRow,
} from "../offerHelpers.js";

export type GetOfferInput = {
  offerId: string;
  actor: { profileId: string; role: AccountRole };
};

export async function executeGetOffer(
  deps: AppDeps,
  input: GetOfferInput,
): Promise<OfferRow | PublicOfferRow> {
  const offer = await loadOfferOrThrow(deps, input.offerId);
  const receivable = await loadReceivableForOfferOrThrow(deps, offer.receivableId);

  if (
    !assertCanViewOffer(
      { profileId: input.actor.profileId, role: input.actor.role },
      { status: offer.status, receivableSellerId: receivable.sellerId },
    )
  ) {
    throw new OfferError(OFFER_ERROR_CODES.FORBIDDEN);
  }

  if (input.actor.role === "investor") {
    return mapPublicOfferRow(offer);
  }
  return mapOfferRow(offer);
}

