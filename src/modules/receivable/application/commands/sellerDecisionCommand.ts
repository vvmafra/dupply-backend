import { eq } from "drizzle-orm";

import type { AppDeps } from "../../../../compose/deps.js";
import { receivables } from "../../../../infra/database/schema.runtime.js";
import { assertSellerOwnsReceivable } from "../../domain/policies.js";
import {
  assertReceivableTransition,
  RECEIVABLE_STATUS,
  type ReceivableStatus,
} from "../../domain/transitions.js";
import { loadReceivableOrThrow, appendStatusHistory } from "../receivableHelpers.js";

export type SellerDecisionInput = {
  receivableId: string;
  profileId: string;
  actorId?: string;
  actorRole: string;
  decision: "accept" | "reject";
};

export async function executeSellerDecision(
  deps: AppDeps,
  input: SellerDecisionInput,
): Promise<void> {
  const row = await loadReceivableOrThrow(deps, input.receivableId);
  assertSellerOwnsReceivable({ profileId: input.profileId }, row);

  const from = row.status as ReceivableStatus;
  const to =
    input.decision === "accept"
      ? RECEIVABLE_STATUS.CONFIRMED
      : RECEIVABLE_STATUS.SELLER_REJECTED;

  assertReceivableTransition(from, to, { kind: "user", role: input.actorRole });

  const now = new Date();
  await deps.db
    .update(receivables)
    .set({
      status: to,
      statusHistory: appendStatusHistory(row.statusHistory, {
        from,
        to,
        actorKind: "user",
        actorId: input.actorId ?? input.profileId,
        actorRole: input.actorRole,
        timestamp: now.toISOString(),
      }),
      updatedAt: now,
    })
    .where(eq(receivables.id, input.receivableId));

  if (to === RECEIVABLE_STATUS.CONFIRMED && deps.notifyPayerReceivableConfirmed) {
    try {
      await deps.notifyPayerReceivableConfirmed(deps, {
        receivableId: input.receivableId,
        payerId: row.payerId,
      });
    } catch (err) {
      deps.logger?.warn?.({ err, receivableId: input.receivableId }, "payer_notification_failed");
    }
  }
}
