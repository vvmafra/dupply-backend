import assert from "node:assert/strict";
import test from "node:test";

import { eq } from "drizzle-orm";

import { executeSystemAdvanceSettlement } from "../../../../src/modules/receivable/application/commands/systemAdvanceSettlementCommand.js";
import { executeRiskDecision } from "../../../../src/modules/receivable/application/commands/riskDecisionCommand.js";
import { executeSellerDecision } from "../../../../src/modules/receivable/application/commands/sellerDecisionCommand.js";
import { executeSubmitReceivable } from "../../../../src/modules/receivable/application/commands/submitReceivableCommand.js";
import { executeUpdateReceivableDraft } from "../../../../src/modules/receivable/application/commands/updateReceivableDraftCommand.js";
import { parseStatusHistory } from "../../../../src/modules/receivable/application/receivableHelpers.js";
import { receivables } from "../../../../src/infra/database/schema.runtime.js";
import { RECEIVABLE_STATUS } from "../../../../src/modules/receivable/domain/transitions.js";
import {
  completeReceivableMetaData,
  createDraftReceivable,
  createTestContext,
  setupActiveSeller,
} from "../../../helpers/receivableTestHelpers.js";

async function confirmedReceivable(deps: Awaited<ReturnType<typeof createTestContext>>["deps"], sellerId: string) {
  const id = await createDraftReceivable(deps, sellerId);
  await executeUpdateReceivableDraft(deps, {
    receivableId: id,
    profileId: sellerId,
    receivableMetaData: completeReceivableMetaData,
  });
  await executeSubmitReceivable(deps, {
    receivableId: id,
    profileId: sellerId,
    actorRole: "seller",
  });
  await executeRiskDecision(deps, {
    receivableId: id,
    actorRole: "risk_analyst",
    decision: "approve",
    approvedDiscountBps: 300,
  });
  await executeSellerDecision(deps, {
    receivableId: id,
    profileId: sellerId,
    actorRole: "seller",
    decision: "accept",
  });
  return id;
}

test("system advance confirmed -> in_offering -> confirmed (rollback) -> in_offering -> funded", async () => {
  const { deps, handle } = await createTestContext();
  try {
    const { sellerId } = await setupActiveSeller(deps);
    const id = await confirmedReceivable(deps, sellerId);
    const [confirmedRow] = await deps.db.select().from(receivables).where(eq(receivables.id, id));
    assert.equal(confirmedRow?.status, RECEIVABLE_STATUS.CONFIRMED);

    await executeSystemAdvanceSettlement(deps, {
      receivableId: id,
      targetStatus: RECEIVABLE_STATUS.IN_OFFERING,
    });
    // Rollback to confirmed (e.g., offer 1 failed)
    await executeSystemAdvanceSettlement(deps, {
      receivableId: id,
      targetStatus: RECEIVABLE_STATUS.CONFIRMED,
    });
    // Offer 2 opens and funds
    await executeSystemAdvanceSettlement(deps, {
      receivableId: id,
      targetStatus: RECEIVABLE_STATUS.IN_OFFERING,
    });
    await executeSystemAdvanceSettlement(deps, {
      receivableId: id,
      targetStatus: RECEIVABLE_STATUS.FUNDED,
    });

    const [row] = await deps.db.select().from(receivables).where(eq(receivables.id, id));
    assert.equal(row?.status, RECEIVABLE_STATUS.FUNDED);
    const history = parseStatusHistory(row?.statusHistory ?? null);
    assert.equal(history.filter((e) => e.to === RECEIVABLE_STATUS.CONFIRMED).length, 2);
  } finally {
    await handle.close();
  }
});
