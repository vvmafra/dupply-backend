import type { OfferStatus } from "./types.js";

/** Offer lifecycle — canonical API / DB values (MAR-7). */
export const OFFER_STATUS = {
  CREATED: "created",
  PENDING_ONCHAIN: "pending_onchain",
  OPEN: "open",
  CLOSING_WITH_FIDC: "closing_with_fidc",
  FUNDED: "funded",
  FAILED: "failed",
  SETTLED: "settled",
} as const;

/** Statuses considered active for the single-active-offer-per-receivable constraint. */
export const OFFER_ACTIVE_STATUSES: readonly OfferStatus[] = [
  OFFER_STATUS.CREATED,
  OFFER_STATUS.PENDING_ONCHAIN,
  OFFER_STATUS.OPEN,
  OFFER_STATUS.CLOSING_WITH_FIDC,
] as const;

export type OfferTransitionActor = { kind: "system" } | { kind: "user"; role: string };

export class OfferTransitionError extends Error {
  readonly code = "invalid_offer_transition";

  constructor(message = "invalid_offer_transition") {
    super(message);
    this.name = "OfferTransitionError";
  }
}

function isAdminOrSystem(actor: OfferTransitionActor): boolean {
  return actor.kind === "system" || (actor.kind === "user" && actor.role === "admin");
}

/**
 * Validates a single state transition in the Offer lifecycle.
 */
export function assertOfferTransition(
  from: OfferStatus | null,
  to: OfferStatus,
  actor: OfferTransitionActor,
): void {
  if (from === null && to === OFFER_STATUS.CREATED) {
    if (!isAdminOrSystem(actor)) {
      throw new OfferTransitionError("admin_or_system_required");
    }
    return;
  }

  if (from === null) {
    throw new OfferTransitionError("transition_not_allowed");
  }

  if (from === OFFER_STATUS.CREATED) {
    if (to === OFFER_STATUS.PENDING_ONCHAIN || to === OFFER_STATUS.FAILED) {
      if (!isAdminOrSystem(actor)) {
        throw new OfferTransitionError("admin_or_system_required");
      }
      return;
    }
  }

  if (from === OFFER_STATUS.PENDING_ONCHAIN) {
    if (to === OFFER_STATUS.OPEN) {
      if (actor.kind !== "system") {
        throw new OfferTransitionError("system_actor_required");
      }
      return;
    }
    if (to === OFFER_STATUS.FAILED) {
      if (!isAdminOrSystem(actor)) {
        throw new OfferTransitionError("admin_or_system_required");
      }
      return;
    }
  }

  if (from === OFFER_STATUS.OPEN) {
    if (to === OFFER_STATUS.FUNDED) {
      if (actor.kind !== "system") {
        throw new OfferTransitionError("system_actor_required");
      }
      return;
    }
    if (to === OFFER_STATUS.CLOSING_WITH_FIDC || to === OFFER_STATUS.FAILED) {
      if (!isAdminOrSystem(actor)) {
        throw new OfferTransitionError("admin_or_system_required");
      }
      return;
    }
  }

  if (from === OFFER_STATUS.CLOSING_WITH_FIDC) {
    if (to === OFFER_STATUS.FUNDED || to === OFFER_STATUS.FAILED) {
      if (actor.kind !== "system") {
        throw new OfferTransitionError("system_actor_required");
      }
      return;
    }
  }

  if (from === OFFER_STATUS.FUNDED && to === OFFER_STATUS.SETTLED) {
    if (actor.kind !== "system") {
      throw new OfferTransitionError("system_actor_required");
    }
    return;
  }

  throw new OfferTransitionError("transition_not_allowed");
}

export function isOfferStatus(value: string): value is OfferStatus {
  return (Object.values(OFFER_STATUS) as string[]).includes(value);
}

export function isOfferActiveStatus(status: string): boolean {
  return (OFFER_ACTIVE_STATUSES as readonly string[]).includes(status);
}

