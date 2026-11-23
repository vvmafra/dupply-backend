/** Receivable lifecycle — canonical API / DB values (v3 - MAR-6). */
export const RECEIVABLE_STATUS = {
  DRAFT: "draft",
  UNDER_REVIEW: "under_review",
  REPROVED: "reproved",
  PROPOSAL_READY: "proposal_ready",
  SELLER_REJECTED: "seller_rejected",
  CONFIRMED: "confirmed",
  IN_OFFERING: "in_offering",
  FUNDED: "funded",
  SETTLED: "settled",
  OVERDUE: "overdue",
  SETTLED_BY_COOBLIGATION: "settled_by_coobligation",
} as const;

/** Historical DB values — no new transitions; still returned by GET. */
export const LEGACY_RECEIVABLE_STATUSES = {
  CREATED: "created",
  OFFER: "offer",
  REJECTED: "rejected",
  FUNDING: "funding",
  PROCESSING: "processing",
  COMPLETED: "completed",
  PAYER_SETTLED: "payer_settled",
  APPROVED: "approved",
  PAYER_REJECTED: "payer_rejected",
} as const;

export type ReceivableStatus = (typeof RECEIVABLE_STATUS)[keyof typeof RECEIVABLE_STATUS];

export const PLATFORM_ROLES = {
  SELLER: "seller",
  PAYER: "payer",
  ADMIN: "admin",
  RISK_ANALYST: "risk_analyst",
  RISK_ANALYST_AGENT: "risk_analyst_agent",
} as const;

export type PlatformRole = (typeof PLATFORM_ROLES)[keyof typeof PLATFORM_ROLES];

export type TransitionActor = { kind: "system" } | { kind: "user"; role: string };

export class ReceivableTransitionError extends Error {
  readonly code = "invalid_receivable_transition";

  constructor(message = "invalid_receivable_transition") {
    super(message);
    this.name = "ReceivableTransitionError";
  }
}

/**
 * Human-in-the-loop rule: Only human risk analysts (or admins) can approve or reprove a receivable.
 * The AI agent (`risk_analyst_agent`) can only attach preliminary scores/reports during `under_review`.
 */
export function isHumanRiskDecisionRole(role: string): boolean {
  return role === PLATFORM_ROLES.RISK_ANALYST || role === PLATFORM_ROLES.ADMIN;
}

function isSellerRole(role: string): boolean {
  return role === PLATFORM_ROLES.SELLER;
}

/**
 * Validates a single status change. Caller must enforce row-level ACL (e.g. seller ownership).
 */
export function assertReceivableTransition(
  from: ReceivableStatus | null,
  to: ReceivableStatus,
  actor: TransitionActor,
): void {
  if (from === null && to === RECEIVABLE_STATUS.DRAFT) {
    if (actor.kind !== "user" || !isSellerRole(actor.role)) {
      throw new ReceivableTransitionError("seller_role_required");
    }
    return;
  }

  if (from === null) {
    throw new ReceivableTransitionError("transition_not_allowed");
  }

  // System transitions (Offer module and Settlement module)
  if (
    to === RECEIVABLE_STATUS.IN_OFFERING ||
    to === RECEIVABLE_STATUS.FUNDED ||
    to === RECEIVABLE_STATUS.SETTLED ||
    to === RECEIVABLE_STATUS.OVERDUE ||
    to === RECEIVABLE_STATUS.SETTLED_BY_COOBLIGATION ||
    (from === RECEIVABLE_STATUS.IN_OFFERING && to === RECEIVABLE_STATUS.CONFIRMED)
  ) {
    if (actor.kind !== "system") {
      throw new ReceivableTransitionError("system_actor_required");
    }
    if (from === RECEIVABLE_STATUS.CONFIRMED && to === RECEIVABLE_STATUS.IN_OFFERING) {
      return;
    }
    // Rollback when an active offer fails or is canceled, freeing the receivable for a new offer attempt
    if (from === RECEIVABLE_STATUS.IN_OFFERING && to === RECEIVABLE_STATUS.CONFIRMED) {
      return;
    }
    if (from === RECEIVABLE_STATUS.IN_OFFERING && to === RECEIVABLE_STATUS.FUNDED) {
      return;
    }
    if (from === RECEIVABLE_STATUS.FUNDED && to === RECEIVABLE_STATUS.SETTLED) {
      return;
    }
    if (from === RECEIVABLE_STATUS.FUNDED && to === RECEIVABLE_STATUS.OVERDUE) {
      return;
    }
    if (from === RECEIVABLE_STATUS.OVERDUE && to === RECEIVABLE_STATUS.SETTLED) {
      return;
    }
    if (from === RECEIVABLE_STATUS.OVERDUE && to === RECEIVABLE_STATUS.SETTLED_BY_COOBLIGATION) {
      return;
    }
    throw new ReceivableTransitionError("invalid_system_transition");
  }

  if (actor.kind !== "user") {
    throw new ReceivableTransitionError("user_actor_required");
  }

  const { role } = actor;

  if (from === RECEIVABLE_STATUS.DRAFT && to === RECEIVABLE_STATUS.UNDER_REVIEW) {
    if (!isSellerRole(role)) {
      throw new ReceivableTransitionError("seller_role_required");
    }
    return;
  }

  if (from === RECEIVABLE_STATUS.UNDER_REVIEW) {
    if (to === RECEIVABLE_STATUS.PROPOSAL_READY || to === RECEIVABLE_STATUS.REPROVED) {
      if (!isHumanRiskDecisionRole(role)) {
        throw new ReceivableTransitionError("human_risk_analyst_role_required");
      }
      return;
    }
  }

  if (from === RECEIVABLE_STATUS.PROPOSAL_READY) {
    if (to === RECEIVABLE_STATUS.CONFIRMED || to === RECEIVABLE_STATUS.SELLER_REJECTED) {
      if (!isSellerRole(role)) {
        throw new ReceivableTransitionError("seller_role_required");
      }
      return;
    }
  }

  throw new ReceivableTransitionError("transition_not_allowed");
}

export function isReceivableStatus(value: string): value is ReceivableStatus {
  return (
    (Object.values(RECEIVABLE_STATUS) as string[]).includes(value) ||
    (Object.values(LEGACY_RECEIVABLE_STATUSES) as string[]).includes(value)
  );
}

export function isPlatformRole(value: string): value is PlatformRole {
  return (Object.values(PLATFORM_ROLES) as string[]).includes(value);
}
