import assert from "node:assert/strict";
import test from "node:test";

import { eq } from "drizzle-orm";

import { executeSystemAdvanceSettlement } from "../../../../src/modules/receivable/application/commands/systemAdvanceSettlementCommand.js";
import { executeSystemPayerSettlement } from "../../../../src/modules/receivable/application/commands/systemPayerSettlementCommand.js";
import { executeRiskDecision } from "../../../../src/modules/receivable/application/commands/riskDecisionCommand.js";
import { executeSellerDecision } from "../../../../src/modules/receivable/application/commands/sellerDecisionCommand.js";
import { executeSubmitReceivable } from "../../../../src/modules/receivable/application/commands/submitReceivableCommand.js";
import { executeUpdateReceivableDraft } from "../../../../src/modules/receivable/application/commands/updateReceivableDraftCommand.js";
import { executeInvest } from "../../../../src/modules/investor/application/commands/executeInvestCommand.js";
import { insertInvestor } from "../../../helpers/investorTestHelpers.js";
import {
  investors,
  investorInvestments,
  receivables,
} from "../../../../src/infra/database/schema.runtime.js";
import { RECEIVABLE_STATUS } from "../../../../src/modules/receivable/domain/transitions.js";
import {
  completeReceivableMetaData,
  createDraftReceivable,
  createTestContext,
  setupActiveSeller,
} from "../../../helpers/receivableTestHelpers.js";

async function fundedReceivable(
  deps: Awaited<ReturnType<typeof createTestContext>>["deps"],
  sellerId: string,
) {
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
  await executeSystemAdvanceSettlement(deps, {
    receivableId: id,
    targetStatus: RECEIVABLE_STATUS.IN_OFFERING,
  });
  await executeSystemAdvanceSettlement(deps, {
    receivableId: id,
    targetStatus: RECEIVABLE_STATUS.FUNDED,
  });
  return id;
}

test("funded + overdue -> overdue, then overdue + settled -> settled", async () => {
  const { deps, handle } = await createTestContext();
  try {
    const { sellerId } = await setupActiveSeller(deps);
    const id = await fundedReceivable(deps, sellerId);
    await executeSystemPayerSettlement(deps, { receivableId: id, outcome: "overdue" });
    let [row] = await deps.db.select().from(receivables).where(eq(receivables.id, id));
    assert.equal(row?.status, RECEIVABLE_STATUS.OVERDUE);
    await executeSystemPayerSettlement(deps, { receivableId: id, outcome: "settled" });
    [row] = await deps.db.select().from(receivables).where(eq(receivables.id, id));
    assert.equal(row?.status, RECEIVABLE_STATUS.SETTLED);
  } finally {
    await handle.close();
  }
});

test("overdue + settled_by_coobligation -> settled_by_coobligation", async () => {
  const { deps, handle } = await createTestContext();
  try {
    const { sellerId } = await setupActiveSeller(deps);
    const id = await fundedReceivable(deps, sellerId);
    await executeSystemPayerSettlement(deps, { receivableId: id, outcome: "overdue" });
    await executeSystemPayerSettlement(deps, {
      receivableId: id,
      outcome: "settled_by_coobligation",
    });
    const [row] = await deps.db.select().from(receivables).where(eq(receivables.id, id));
    assert.equal(row?.status, RECEIVABLE_STATUS.SETTLED_BY_COOBLIGATION);
  } finally {
    await handle.close();
  }
});

test("payer settlement payout - credits investor balances and marks active investments settled", async () => {
  const { deps, handle } = await createTestContext();
  try {
    const { sellerId } = await setupActiveSeller(deps);
    const receivableId = await createDraftReceivable(deps, sellerId, { value: 500 });

    await deps.db
      .update(receivables)
      .set({
        status: "funding",
        targetFundingCents: 40000,
        yieldRateAnnual: 0.1,
        updatedAt: new Date(),
      })
      .where(eq(receivables.id, receivableId));

    const invA = await insertInvestor(deps, { name: "Investor A" });
    const invB = await insertInvestor(deps, { name: "Investor B" });

    await deps.db
      .update(investors)
      .set({ balanceCents: 50000 })
      .where(eq(investors.id, invA.investorId));
    await deps.db
      .update(investors)
      .set({ balanceCents: 30000 })
      .where(eq(investors.id, invB.investorId));

    await executeInvest(deps, {
      accountId: invA.accountId,
      receivableId,
      amountReais: 250.0,
      idempotencyKey: "key-a",
    });

    await executeInvest(deps, {
      accountId: invB.accountId,
      receivableId,
      amountReais: 150.0,
      idempotencyKey: "key-b",
    });

    let [recRow] = await deps.db.select().from(receivables).where(eq(receivables.id, receivableId));
    assert.equal(recRow.status, RECEIVABLE_STATUS.FUNDED);

    const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
    await deps.db
      .update(investorInvestments)
      .set({ createdAt: fifteenDaysAgo })
      .where(eq(investorInvestments.receivableId, receivableId));

    await executeSystemPayerSettlement(deps, {
      receivableId,
      outcome: "settled",
    });

    [recRow] = await deps.db.select().from(receivables).where(eq(receivables.id, receivableId));
    assert.equal(recRow.status, RECEIVABLE_STATUS.SETTLED);

    const investments = await deps.db
      .select()
      .from(investorInvestments)
      .where(eq(investorInvestments.receivableId, receivableId));
    assert.equal(investments.length, 2);
    assert.ok(investments.every((i) => i.status === "settled"));

    const [invARow] = await deps.db.select().from(investors).where(eq(investors.id, invA.investorId));
    assert.equal(invARow.balanceCents, 50103);

    const [invBRow] = await deps.db.select().from(investors).where(eq(investors.id, invB.investorId));
    assert.equal(invBRow.balanceCents, 30062);
  } finally {
    await handle.close();
  }
});
