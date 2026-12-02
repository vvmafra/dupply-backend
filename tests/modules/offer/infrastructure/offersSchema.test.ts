import assert from "node:assert/strict";
import test from "node:test";

import { createId } from "@paralleldrive/cuid2";
import { eq } from "drizzle-orm";

import { offers } from "../../../../src/infra/database/schema.runtime.js";
import {
  appendOfferStatusHistory,
  isOfferUniqueViolation,
  mapOfferRow,
} from "../../../../src/modules/offer/application/offerHelpers.js";
import { OFFER_STATUS } from "../../../../src/modules/offer/domain/transitions.js";
import {
  createDraftReceivable,
  createTestContext,
  setupActiveSeller,
} from "../../../helpers/receivableTestHelpers.js";

test("offers table enforces single active offer per receivable and allows attempt 2 after failed", async () => {
  const { deps, handle } = await createTestContext();
  try {
    const { sellerId, accountId } = await setupActiveSeller(deps);
    const receivableId = await createDraftReceivable(deps, sellerId, { value: 100 });
    const now = new Date();
    const deadline = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    const offer1Id = createId();
    const history1 = appendOfferStatusHistory(null, {
      from: null,
      to: OFFER_STATUS.CREATED,
      actorKind: "user",
      actorId: accountId,
      actorRole: "admin",
      timestamp: now.toISOString(),
    });

    await deps.db.insert(offers).values({
      id: offer1Id,
      receivableId,
      attemptNumber: 1,
      createdByAccountId: accountId,
      faceValueCents: 10000,
      targetFundingCents: 9700,
      minRetailFundingCents: 0,
      quotaPriceCents: 1000,
      totalQuotas: 9,
      fundedCents: 0,
      fidcBackfillCents: 0,
      totalDiscountBps: 300,
      investorReturnBps: 110,
      fidcReturnBps: 150,
      platformSpreadBps: 190,
      riskScoreSnapshot: 82,
      riskLevel: "low",
      fundingDeadlineAt: deadline,
      status: OFFER_STATUS.OPEN,
      statusHistory: history1,
      createdAt: now,
      updatedAt: now,
    });

    // Attempting to insert a second active offer for the same receivable must fail via DB partial unique index
    await assert.rejects(
      () =>
        deps.db.insert(offers).values({
          id: createId(),
          receivableId,
          attemptNumber: 2,
          createdByAccountId: accountId,
          faceValueCents: 10000,
          targetFundingCents: 9700,
          minRetailFundingCents: 0,
          quotaPriceCents: 1000,
          totalQuotas: 9,
          totalDiscountBps: 300,
          investorReturnBps: 110,
          fidcReturnBps: 150,
          platformSpreadBps: 190,
          riskLevel: "low",
          fundingDeadlineAt: deadline,
          status: OFFER_STATUS.CREATED,
          createdAt: now,
          updatedAt: now,
        }),
      (err: unknown) => {
        assert.equal(isOfferUniqueViolation(err), "active_offer");
        return true;
      },
    );

    // Move offer 1 to failed
    await deps.db
      .update(offers)
      .set({
        status: OFFER_STATUS.FAILED,
        closedAt: new Date(),
        statusHistory: appendOfferStatusHistory(history1, {
          from: OFFER_STATUS.OPEN,
          to: OFFER_STATUS.FAILED,
          actorKind: "system",
          timestamp: now.toISOString(),
        }),
      })
      .where(eq(offers.id, offer1Id));

    // Duplicate attemptNumber (1) must still be blocked
    await assert.rejects(
      () =>
        deps.db.insert(offers).values({
          id: createId(),
          receivableId,
          attemptNumber: 1,
          faceValueCents: 10000,
          targetFundingCents: 9700,
          minRetailFundingCents: 0,
          quotaPriceCents: 1000,
          totalQuotas: 9,
          totalDiscountBps: 300,
          investorReturnBps: 110,
          fidcReturnBps: 150,
          platformSpreadBps: 190,
          riskLevel: "low",
          fundingDeadlineAt: deadline,
          status: OFFER_STATUS.CREATED,
          createdAt: now,
          updatedAt: now,
        }),
      (err: unknown) => {
        assert.equal(isOfferUniqueViolation(err), "attempt_number");
        return true;
      },
    );

    // Attempt 2 succeeds after offer 1 failed
    const offer2Id = createId();
    await deps.db.insert(offers).values({
      id: offer2Id,
      receivableId,
      attemptNumber: 2,
      createdByAccountId: accountId,
      faceValueCents: 10000,
      targetFundingCents: 9700,
      minRetailFundingCents: 0,
      quotaPriceCents: 1000,
      totalQuotas: 9,
      totalDiscountBps: 300,
      investorReturnBps: 110,
      fidcReturnBps: 150,
      platformSpreadBps: 190,
      riskLevel: "low",
      fundingDeadlineAt: deadline,
      status: OFFER_STATUS.CREATED,
      createdAt: now,
      updatedAt: now,
    });

    const [row1] = await deps.db.select().from(offers).where(eq(offers.id, offer1Id));
    assert.ok(row1);
    const mapped = mapOfferRow(row1);
    assert.equal(mapped.faceValue, 100);
    assert.equal(mapped.targetFunding, 97);
    assert.equal(mapped.quotaPrice, 10);
    assert.equal(mapped.totalQuotas, 9);
    assert.equal(mapped.subQuotaRemainder, 7);
    assert.equal(mapped.statusHistory.length, 2);
  } finally {
    await handle.close();
  }
});

test("offers table CHECK constraint rejects investorReturnBps > totalDiscountBps", async () => {
  const { deps, handle } = await createTestContext();
  try {
    const { sellerId } = await setupActiveSeller(deps);
    const receivableId = await createDraftReceivable(deps, sellerId, { value: 100 });
    const now = new Date();

    await assert.rejects(() =>
      deps.db.insert(offers).values({
        id: createId(),
        receivableId,
        attemptNumber: 1,
        faceValueCents: 10000,
        targetFundingCents: 9700,
        minRetailFundingCents: 0,
        quotaPriceCents: 1000,
        totalQuotas: 9,
        totalDiscountBps: 300,
        investorReturnBps: 400,
        fidcReturnBps: 150,
        platformSpreadBps: -100,
        riskLevel: "medium",
        fundingDeadlineAt: new Date(now.getTime() + 86400000),
        status: OFFER_STATUS.CREATED,
        createdAt: now,
        updatedAt: now,
      }),
    );
  } finally {
    await handle.close();
  }
});

