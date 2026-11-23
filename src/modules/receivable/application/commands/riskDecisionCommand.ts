import { eq } from "drizzle-orm";

import type { AppDeps } from "../../../../compose/deps.js";
import { receivables } from "../../../../infra/database/schema.runtime.js";
import { toCents } from "../../../../shared/money.js";
import { RECEIVABLE_ERROR_CODES, ReceivableError } from "../../domain/errors.js";
import {
  assertReceivableTransition,
  RECEIVABLE_STATUS,
  type ReceivableStatus,
} from "../../domain/transitions.js";
import {
  appendStatusHistory,
  calculateDiscountFromBps,
  deriveDiscountBpsFromNetValue,
  loadReceivableOrThrow,
  valueDbCentsTextToCents,
} from "../receivableHelpers.js";

export type RiskDecisionInput = {
  receivableId: string;
  actorId?: string;
  actorRole: string;
  decision: "approve" | "offer" | "reprove";
  approvedDiscountBps?: number;
  proposedValue?: number;
};

export async function executeRiskDecision(deps: AppDeps, input: RiskDecisionInput): Promise<void> {
  const row = await loadReceivableOrThrow(deps, input.receivableId);
  const from = row.status as ReceivableStatus;

  const isApprove = input.decision === "approve" || input.decision === "offer";
  const to = isApprove ? RECEIVABLE_STATUS.PROPOSAL_READY : RECEIVABLE_STATUS.REPROVED;

  // Enforce human-in-the-loop before computing or saving
  assertReceivableTransition(from, to, { kind: "user", role: input.actorRole });

  const faceValueCents = valueDbCentsTextToCents(row.value);
  let approvedDiscountBps: number | null = null;
  let netSellerValueCents: number | null = null;

  if (to === RECEIVABLE_STATUS.PROPOSAL_READY) {
    if (input.approvedDiscountBps !== undefined) {
      if (
        !Number.isInteger(input.approvedDiscountBps) ||
        input.approvedDiscountBps <= 0 ||
        input.approvedDiscountBps >= 10000
      ) {
        throw new ReceivableError(RECEIVABLE_ERROR_CODES.INVALID_DISCOUNT_BPS);
      }
      approvedDiscountBps = input.approvedDiscountBps;
      const calc = calculateDiscountFromBps(faceValueCents, approvedDiscountBps);
      netSellerValueCents = calc.netSellerValueCents;
    } else if (input.proposedValue !== undefined && input.proposedValue > 0) {
      netSellerValueCents = toCents(input.proposedValue);
      approvedDiscountBps = deriveDiscountBpsFromNetValue(faceValueCents, netSellerValueCents);
    } else {
      throw new ReceivableError(RECEIVABLE_ERROR_CODES.PROPOSED_VALUE_REQUIRED);
    }
  } else {
    if (input.proposedValue !== undefined || input.approvedDiscountBps !== undefined) {
      throw new ReceivableError(RECEIVABLE_ERROR_CODES.PROPOSED_VALUE_FORBIDDEN);
    }
  }

  const now = new Date();
  const analystId = input.actorId ?? null;

  await deps.db
    .update(receivables)
    .set({
      status: to,
      approvedDiscountBps,
      netSellerValueCents,
      proposedValue: netSellerValueCents != null ? String(netSellerValueCents) : null,
      reviewedByAnalystId: analystId,
      reviewedAt: now,
      statusHistory: appendStatusHistory(row.statusHistory, {
        from,
        to,
        actorKind: "user",
        actorId: analystId,
        actorRole: input.actorRole,
        timestamp: now.toISOString(),
        ...(to === RECEIVABLE_STATUS.PROPOSAL_READY
          ? {
              metadata: {
                approvedDiscountBps,
                netSellerValueCents,
              },
            }
          : {}),
      }),
      updatedAt: now,
    })
    .where(eq(receivables.id, input.receivableId));
}
