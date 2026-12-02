import { and, desc, eq, inArray, isNull } from "drizzle-orm";

import type { AppDeps } from "../../../../compose/deps.js";
import { offers, receivables } from "../../../../infra/database/schema.runtime.js";
import type { AccountRole } from "../../../account/domain/types.js";
import { OFFER_ERROR_CODES, OfferError } from "../../domain/errors.js";
import { isOfferVisibleToInvestor } from "../../domain/policies.js";
import { OFFER_STATUS } from "../../domain/transitions.js";
import type { OfferRow, OfferStatus, PublicOfferRow } from "../../domain/types.js";
import { mapOfferRow, mapPublicOfferRow } from "../offerHelpers.js";

export type ListOffersInput = {
  actor: { profileId: string; role: AccountRole };
  status?: OfferStatus;
  receivableId?: string;
  limit?: number;
};

export async function executeListOffers(
  deps: AppDeps,
  input: ListOffersInput,
): Promise<Array<OfferRow | PublicOfferRow>> {
  const { actor, status, receivableId } = input;
  const limit = input.limit ?? 200;

  if (actor.role === "admin" || actor.role === "risk_analyst") {
    const conditions = [isNull(offers.deletedAt)];
    if (status) conditions.push(eq(offers.status, status));
    if (receivableId) conditions.push(eq(offers.receivableId, receivableId));

    const rows = await deps.db
      .select()
      .from(offers)
      .where(and(...conditions))
      .orderBy(desc(offers.createdAt))
      .limit(limit);
    return rows.map(mapOfferRow);
  }

  if (actor.role === "seller") {
    const conditions = [isNull(offers.deletedAt), eq(receivables.sellerId, actor.profileId)];
    if (status) conditions.push(eq(offers.status, status));
    if (receivableId) conditions.push(eq(offers.receivableId, receivableId));

    const rows = await deps.db
      .select({ offer: offers })
      .from(offers)
      .innerJoin(receivables, eq(offers.receivableId, receivables.id))
      .where(and(...conditions))
      .orderBy(desc(offers.createdAt))
      .limit(limit);
    return rows.map((r) => mapOfferRow(r.offer));
  }

  if (actor.role === "investor") {
    const allowedStatuses: OfferStatus[] = [
      OFFER_STATUS.OPEN,
      OFFER_STATUS.CLOSING_WITH_FIDC,
      OFFER_STATUS.FUNDED,
      OFFER_STATUS.SETTLED,
    ];
    if (status && !isOfferVisibleToInvestor(status)) {
      return [];
    }
    const conditions = [
      isNull(offers.deletedAt),
      status ? eq(offers.status, status) : inArray(offers.status, allowedStatuses),
    ];
    if (receivableId) conditions.push(eq(offers.receivableId, receivableId));

    const rows = await deps.db
      .select()
      .from(offers)
      .where(and(...conditions))
      .orderBy(desc(offers.createdAt))
      .limit(limit);
    return rows.map(mapPublicOfferRow);
  }

  throw new OfferError(OFFER_ERROR_CODES.FORBIDDEN);
}

