import { OFFER_STATUS } from "./transitions.js";
import type { OfferStatus } from "./types.js";

const INVESTOR_VISIBLE_OFFER_STATUSES: ReadonlySet<OfferStatus> = new Set([
  OFFER_STATUS.OPEN,
  OFFER_STATUS.CLOSING_WITH_FIDC,
  OFFER_STATUS.FUNDED,
  OFFER_STATUS.SETTLED,
]);

export function isOfferVisibleToInvestor(status: string): boolean {
  return INVESTOR_VISIBLE_OFFER_STATUSES.has(status as OfferStatus);
}

export function assertCanViewOffer(
  actor: { profileId: string; role: string },
  offer: { status: string; receivableSellerId: string },
): boolean {
  if (actor.role === "admin" || actor.role === "risk_analyst") {
    return true;
  }
  if (actor.role === "seller") {
    return offer.receivableSellerId === actor.profileId;
  }
  if (actor.role === "investor") {
    return isOfferVisibleToInvestor(offer.status);
  }
  return false;
}

