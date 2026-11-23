import assert from "node:assert/strict";
import test from "node:test";

import { eq } from "drizzle-orm";

import { executeRiskDecision } from "../../../../src/modules/receivable/application/commands/riskDecisionCommand.js";
import { executeSubmitReceivable } from "../../../../src/modules/receivable/application/commands/submitReceivableCommand.js";
import { executeUpdateReceivableDraft } from "../../../../src/modules/receivable/application/commands/updateReceivableDraftCommand.js";
import { parseStatusHistory } from "../../../../src/modules/receivable/application/receivableHelpers.js";
import { receivables } from "../../../../src/infra/database/schema.runtime.js";
import { RECEIVABLE_ERROR_CODES, ReceivableError } from "../../../../src/modules/receivable/domain/errors.js";
import { RECEIVABLE_STATUS, ReceivableTransitionError } from "../../../../src/modules/receivable/domain/transitions.js";
import {
  completeReceivableMetaData,
  createDraftReceivable,
  createTestContext,
  setupActiveSeller,
} from "../../../helpers/receivableTestHelpers.js";

async function submitDraft(deps: Awaited<ReturnType<typeof createTestContext>>["deps"], sellerId: string) {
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
  return id;
}

test("human risk analyst approval with approvedDiscountBps sets proposal_ready, netSellerValueCents, and analyst attribution", async () => {
  const { deps, handle } = await createTestContext();
  try {
    const { sellerId } = await setupActiveSeller(deps);
    const id = await submitDraft(deps, sellerId);
    await executeRiskDecision(deps, {
      receivableId: id,
      actorId: "analyst-human-1",
      actorRole: "risk_analyst",
      decision: "approve",
      approvedDiscountBps: 300, // 3% of R$ 500,00 (50000 cents) -> R$ 485,00 (48500 cents)
    });
    const [row] = await deps.db.select().from(receivables).where(eq(receivables.id, id));
    assert.equal(row?.status, RECEIVABLE_STATUS.PROPOSAL_READY);
    assert.equal(row?.approvedDiscountBps, 300);
    assert.equal(row?.netSellerValueCents, 48500);
    assert.equal(row?.proposedValue, "48500");
    assert.equal(row?.reviewedByAnalystId, "analyst-human-1");
    assert.ok(row?.reviewedAt);

    const history = parseStatusHistory(row?.statusHistory ?? null);
    const lastEvent = history[history.length - 1];
    assert.equal(lastEvent?.from, RECEIVABLE_STATUS.UNDER_REVIEW);
    assert.equal(lastEvent?.to, RECEIVABLE_STATUS.PROPOSAL_READY);
    assert.equal(lastEvent?.actorId, "analyst-human-1");
    assert.equal(lastEvent?.actorRole, "risk_analyst");
  } finally {
    await handle.close();
  }
});

test("AI agent (risk_analyst_agent) is rejected by executeRiskDecision", async () => {
  const { deps, handle } = await createTestContext();
  try {
    const { sellerId } = await setupActiveSeller(deps);
    const id = await submitDraft(deps, sellerId);
    await assert.rejects(
      () =>
        executeRiskDecision(deps, {
          receivableId: id,
          actorId: "ai-agent",
          actorRole: "risk_analyst_agent",
          decision: "approve",
          approvedDiscountBps: 300,
        }),
      ReceivableTransitionError,
    );
  } finally {
    await handle.close();
  }
});

test("approval without discount or proposedValue throws", async () => {
  const { deps, handle } = await createTestContext();
  try {
    const { sellerId } = await setupActiveSeller(deps);
    const id = await submitDraft(deps, sellerId);
    await assert.rejects(
      () =>
        executeRiskDecision(deps, {
          receivableId: id,
          actorRole: "risk_analyst",
          decision: "approve",
        }),
      (e: unknown) => {
        assert.ok(e instanceof ReceivableError);
        assert.equal(e.code, RECEIVABLE_ERROR_CODES.PROPOSED_VALUE_REQUIRED);
        return true;
      },
    );
  } finally {
    await handle.close();
  }
});

test("reprove with discount or proposedValue throws", async () => {
  const { deps, handle } = await createTestContext();
  try {
    const { sellerId } = await setupActiveSeller(deps);
    const id = await submitDraft(deps, sellerId);
    await assert.rejects(
      () =>
        executeRiskDecision(deps, {
          receivableId: id,
          actorRole: "risk_analyst",
          decision: "reprove",
          proposedValue: 0.01,
        }),
      (e: unknown) => {
        assert.ok(e instanceof ReceivableError);
        assert.equal(e.code, RECEIVABLE_ERROR_CODES.PROPOSED_VALUE_FORBIDDEN);
        return true;
      },
    );
  } finally {
    await handle.close();
  }
});
