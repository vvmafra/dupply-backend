import assert from "node:assert/strict";
import test from "node:test";

import {
  computeOfferStructure,
  mapRiskScoreToLevel,
  resolveOfferClose,
} from "../../../../src/modules/offer/domain/economics.js";
import { OFFER_ERROR_CODES, OfferError } from "../../../../src/modules/offer/domain/errors.js";
import { OFFER_STATUS } from "../../../../src/modules/offer/domain/transitions.js";

test("computeOfferStructure keeps exact targetFundingCents and splits sub-quota remainder", () => {
  // Face value R$ 154,20 (15420 cents), 3% discount (300 bps) -> target R$ 149,57 (14957 cents)
  // Quota price R$ 100,00 (10000 cents) -> 1 whole quota (R$ 100,00) + R$ 49,57 sub-quota remainder for FIDC
  const structure = computeOfferStructure({
    faceValueCents: 15420,
    targetFundingCents: 14957,
    minRetailFundingCents: 0,
    quotaPriceCents: 10000,
    totalDiscountBps: 300,
    investorReturnBps: 110,
    fidcReturnBps: 150,
  });

  assert.equal(structure.totalQuotas, 1);
  assert.equal(structure.retailCapCents, 10000);
  assert.equal(structure.subQuotaRemainderCents, 4957);
  assert.equal(structure.platformSpreadBps, 190);
});

test("computeOfferStructure rejects investorReturnBps > totalDiscountBps (negative spread protection)", () => {
  assert.throws(
    () =>
      computeOfferStructure({
        faceValueCents: 10000,
        targetFundingCents: 9700,
        minRetailFundingCents: 0,
        quotaPriceCents: 100,
        totalDiscountBps: 300,
        investorReturnBps: 301,
        fidcReturnBps: 150,
      }),
    (e: unknown) => {
      assert.ok(e instanceof OfferError);
      assert.equal(e.code, OFFER_ERROR_CODES.INVALID_OFFER_ECONOMICS);
      return true;
    },
  );
});

test("computeOfferStructure rejects fidcReturnBps > totalDiscountBps", () => {
  assert.throws(
    () =>
      computeOfferStructure({
        faceValueCents: 10000,
        targetFundingCents: 9700,
        minRetailFundingCents: 0,
        quotaPriceCents: 100,
        totalDiscountBps: 300,
        investorReturnBps: 110,
        fidcReturnBps: 350,
      }),
    (e: unknown) => {
      assert.ok(e instanceof OfferError);
      assert.equal(e.code, OFFER_ERROR_CODES.INVALID_OFFER_ECONOMICS);
      return true;
    },
  );
});

test("computeOfferStructure rejects quotaPriceCents larger than targetFundingCents", () => {
  assert.throws(
    () =>
      computeOfferStructure({
        faceValueCents: 10000,
        targetFundingCents: 9700,
        minRetailFundingCents: 0,
        quotaPriceCents: 10000,
        totalDiscountBps: 300,
        investorReturnBps: 110,
        fidcReturnBps: 150,
      }),
    (e: unknown) => {
      assert.ok(e instanceof OfferError);
      assert.equal(e.code, OFFER_ERROR_CODES.INVALID_QUOTA_CONFIGURATION);
      return true;
    },
  );
});

test("resolveOfferClose resolves failed, full, and partial_with_fidc deterministically", () => {
  // Below min retail funding -> failed
  assert.deepEqual(
    resolveOfferClose({ fundedCents: 2000, minRetailFundingCents: 3000, targetFundingCents: 9700 }),
    { outcome: "failed", nextStatus: OFFER_STATUS.FAILED, fidcBackfillCents: 0 },
  );

  // Full funding -> funded without FIDC backfill
  assert.deepEqual(
    resolveOfferClose({ fundedCents: 9700, minRetailFundingCents: 3000, targetFundingCents: 9700 }),
    { outcome: "full", nextStatus: OFFER_STATUS.FUNDED, fidcBackfillCents: 0 },
  );

  // Above min but < target (includes sub-quota remainder) -> closing_with_fidc
  assert.deepEqual(
    resolveOfferClose({ fundedCents: 5000, minRetailFundingCents: 3000, targetFundingCents: 9700 }),
    { outcome: "partial_with_fidc", nextStatus: OFFER_STATUS.CLOSING_WITH_FIDC, fidcBackfillCents: 4700 },
  );
});

test("mapRiskScoreToLevel maps score thresholds consistently", () => {
  assert.equal(mapRiskScoreToLevel(85), "low");
  assert.equal(mapRiskScoreToLevel(75), "low");
  assert.equal(mapRiskScoreToLevel(60), "medium");
  assert.equal(mapRiskScoreToLevel(49), "high");
  assert.equal(mapRiskScoreToLevel(null), "medium");
});

