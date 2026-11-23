import assert from "node:assert/strict";
import test from "node:test";

import { eq } from "drizzle-orm";

import { executeRiskDecision } from "../../../../src/modules/receivable/application/commands/riskDecisionCommand.js";
import { executeSellerDecision } from "../../../../src/modules/receivable/application/commands/sellerDecisionCommand.js";
import { executeSubmitReceivable } from "../../../../src/modules/receivable/application/commands/submitReceivableCommand.js";
import { executeUpdateReceivableDraft } from "../../../../src/modules/receivable/application/commands/updateReceivableDraftCommand.js";
import { receivables } from "../../../../src/infra/database/schema.runtime.js";
import { RECEIVABLE_ERROR_CODES, ReceivableError } from "../../../../src/modules/receivable/domain/errors.js";
import { RECEIVABLE_STATUS } from "../../../../src/modules/receivable/domain/transitions.js";
import {
  completeReceivableMetaData,
  createDraftReceivable,
  createTestContext,
  setupActiveSeller,
} from "../../../helpers/receivableTestHelpers.js";

async function proposalReadyDraft(deps: Awaited<ReturnType<typeof createTestContext>>["deps"], sellerId: string) {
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
  return id;
}

test("seller reject transitions proposal_ready -> seller_rejected", async () => {
  const { deps, handle } = await createTestContext();
  try {
    const { sellerId } = await setupActiveSeller(deps);
    const id = await proposalReadyDraft(deps, sellerId);
    await executeSellerDecision(deps, {
      receivableId: id,
      profileId: sellerId,
      actorRole: "seller",
      decision: "reject",
    });
    const [row] = await deps.db.select().from(receivables).where(eq(receivables.id, id));
    assert.equal(row?.status, RECEIVABLE_STATUS.SELLER_REJECTED);
  } finally {
    await handle.close();
  }
});

test("seller accept transitions proposal_ready -> confirmed", async () => {
  const { deps, handle } = await createTestContext();
  try {
    const { sellerId } = await setupActiveSeller(deps);
    const id = await proposalReadyDraft(deps, sellerId);
    await executeSellerDecision(deps, {
      receivableId: id,
      profileId: sellerId,
      actorRole: "seller",
      decision: "accept",
    });
    const [row] = await deps.db.select().from(receivables).where(eq(receivables.id, id));
    assert.equal(row?.status, RECEIVABLE_STATUS.CONFIRMED);
  } finally {
    await handle.close();
  }
});

test("notification failure does not fail seller accept", async () => {
  const { deps, handle } = await createTestContext();
  try {
    const { sellerId } = await setupActiveSeller(deps);
    const id = await proposalReadyDraft(deps, sellerId);
    let warnCalled = false;
    await executeSellerDecision(
      {
        ...deps,
        notifyPayerReceivableConfirmed: async () => {
          throw new Error("notification failed");
        },
        logger: {
          warn: () => {
            warnCalled = true;
          },
        },
      },
      {
        receivableId: id,
        profileId: sellerId,
        actorRole: "seller",
        decision: "accept",
      },
    );
    const [row] = await deps.db.select().from(receivables).where(eq(receivables.id, id));
    assert.equal(row?.status, RECEIVABLE_STATUS.CONFIRMED);
    assert.equal(warnCalled, true);
  } finally {
    await handle.close();
  }
});

test("seller decision on non-owner receivable throws NOT_OWNER", async () => {
  const { deps, handle } = await createTestContext();
  try {
    const { sellerId } = await setupActiveSeller(deps);
    const other = await setupActiveSeller(deps);
    const id = await proposalReadyDraft(deps, sellerId);
    await assert.rejects(
      () =>
        executeSellerDecision(deps, {
          receivableId: id,
          profileId: other.sellerId,
          actorRole: "seller",
          decision: "accept",
        }),
      (e: unknown) => {
        assert.ok(e instanceof ReceivableError);
        assert.equal(e.code, RECEIVABLE_ERROR_CODES.NOT_OWNER);
        return true;
      },
    );
  } finally {
    await handle.close();
  }
});
