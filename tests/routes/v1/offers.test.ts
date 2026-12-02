import assert from "node:assert/strict";
import test from "node:test";

import { eq } from "drizzle-orm";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";

import { createAppDeps, type AppDeps } from "../../../src/compose/deps.js";
import { signAccessToken } from "../../../src/infra/auth/jwt.js";
import { createDb, runMigrations, type DbHandle } from "../../../src/infra/database/index.js";
import { offers, receivables } from "../../../src/infra/database/schema.runtime.js";
import { loadConfig } from "../../../src/infra/env/config.js";
import { createGateways } from "../../../src/infra/gateways/factories/createGateways.js";
import type { AccountRole } from "../../../src/modules/account/domain/types.js";
import { registerOfferInternalModule } from "../../../src/modules/offer/api/registerOfferInternalModule.js";
import { registerOfferModule } from "../../../src/modules/offer/api/registerOfferModule.js";
import { executeRiskDecision } from "../../../src/modules/receivable/application/commands/riskDecisionCommand.js";
import { executeSellerDecision } from "../../../src/modules/receivable/application/commands/sellerDecisionCommand.js";
import { executeSubmitReceivable } from "../../../src/modules/receivable/application/commands/submitReceivableCommand.js";
import { executeUpdateReceivableDraft } from "../../../src/modules/receivable/application/commands/updateReceivableDraftCommand.js";
import { registerCookie } from "../../../src/plugins/cookie.js";
import { requireDupplyApiKey } from "../../../src/plugins/dupply-auth.js";
import { requireJwt } from "../../../src/plugins/jwt-auth.js";
import {
  completeReceivableMetaData,
  createDraftReceivable,
  setupActiveSeller,
} from "../../helpers/receivableTestHelpers.js";
import { insertAccount } from "../../helpers/sellerTestHelpers.js";

const API_KEY = "test-dupply-api-key";

async function createOfferTestApp(opts?: {
  onRefundHook?: (offerId: string, reason: string) => void;
}) {
  const handle: DbHandle = createDb("file::memory:");
  await runMigrations(handle);
  const config = loadConfig({
    JWT_SECRET: "test-secret-min-16-chars",
    DATABASE_URL: "file::memory:",
    DUPPLY_API_KEY: API_KEY,
  });

  const deps: AppDeps = createAppDeps({
    db: handle.db,
    config,
    gateways: createGateways(config),
    refundOfferInvestments: opts?.onRefundHook
      ? (_tx, _exec, input) => opts.onRefundHook!(input.offerId, input.reason)
      : undefined,
  });

  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await registerCookie(app);

  await app.register(async (scope) => {
    scope.addHook("preHandler", requireJwt(config));
    await registerOfferModule(scope, deps);
  });

  await app.register(async (scope) => {
    scope.addHook("preHandler", requireDupplyApiKey(config));
    await registerOfferInternalModule(scope, deps);
  });

  await app.ready();
  return { app, deps, handle, config };
}

async function signToken(
  config: ReturnType<typeof loadConfig>,
  sub: string,
  role: AccountRole,
  profileId = `profile-${role}-${sub}`,
): Promise<string> {
  return signAccessToken(config, { sub, role, profileId });
}

async function createConfirmedReceivable(
  deps: AppDeps,
  sellerId: string,
  valueReais = 100,
  discountBps = 300,
): Promise<string> {
  const id = await createDraftReceivable(deps, sellerId, { value: valueReais });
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
    actorId: "analyst-1",
    actorRole: "risk_analyst",
    decision: "approve",
    approvedDiscountBps: discountBps,
  });
  await executeSellerDecision(deps, {
    receivableId: id,
    profileId: sellerId,
    actorRole: "seller",
    decision: "accept",
  });
  return id;
}

const FUTURE_DEADLINE = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

test("POST /v1/offers rejects non-admin roles with 403", async () => {
  const { app, deps, handle, config } = await createOfferTestApp();
  try {
    const { accountId, sellerId } = await setupActiveSeller(deps);
    const sellerToken = await signToken(config, accountId, "seller", sellerId);
    const res = await app.inject({
      method: "POST",
      url: "/v1/offers",
      headers: { authorization: `Bearer ${sellerToken}` },
      payload: {
        receivableId: "rec-1",
        quotaPrice: 1,
        minRetailFunding: 10,
        fundingDeadlineAt: FUTURE_DEADLINE,
        platformSpreadBps: 190,
      },
    });
    assert.equal(res.statusCode, 403);
  } finally {
    await app.close();
    await handle.close();
  }
});

test("POST /v1/offers creates offer from spread, syncs receivable to in_offering, supports idempotency replay and conflict 409", async () => {
  const { app, deps, handle, config } = await createOfferTestApp();
  try {
    const { sellerId } = await setupActiveSeller(deps);
    const receivableId = await createConfirmedReceivable(deps, sellerId, 100, 300);
    const { id: adminId } = await insertAccount(deps, { role: "admin" });
    const adminToken = await signToken(config, adminId, "admin");

    const createPayload = {
      receivableId,
      quotaPrice: 1,
      minRetailFunding: 30,
      fundingDeadlineAt: FUTURE_DEADLINE,
      platformSpreadBps: 190,
      fidcReturnBps: 150,
      idempotencyKey: "offer-create-idem-1",
    };

    const res1 = await app.inject({
      method: "POST",
      url: "/v1/offers",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: createPayload,
    });
    assert.equal(res1.statusCode, 201);
    const body1 = res1.json() as {
      idempotentReplay: boolean;
      offer: {
        id: string;
        status: string;
        attemptNumber: number;
        targetFunding: number;
        platformSpreadBps: number;
        investorReturnBps: number;
        fidcReturnBps: number;
        totalQuotas: number;
      };
    };
    assert.equal(body1.idempotentReplay, false);
    assert.equal(body1.offer.status, "created");
    assert.equal(body1.offer.attemptNumber, 1);
    assert.equal(body1.offer.targetFunding, 97);
    assert.equal(body1.offer.platformSpreadBps, 190);
    assert.equal(body1.offer.investorReturnBps, 110);
    assert.equal(body1.offer.fidcReturnBps, 150);
    assert.equal(body1.offer.totalQuotas, 97);

    const [recRow] = await deps.db.select().from(receivables).where(eq(receivables.id, receivableId));
    assert.equal(recRow?.status, "in_offering");

    // Replay with same idempotencyKey -> 200 OK + idempotentReplay: true + message
    const replayRes = await app.inject({
      method: "POST",
      url: "/v1/offers",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: createPayload,
    });
    assert.equal(replayRes.statusCode, 200);
    const replayBody = replayRes.json() as { idempotentReplay: boolean; message: string; offer: { id: string } };
    assert.equal(replayBody.idempotentReplay, true);
    assert.ok(replayBody.message.length > 0);
    assert.equal(replayBody.offer.id, body1.offer.id);

    // Second request with DIFFERENT idempotencyKey -> 409 active_offer_already_exists
    const conflictRes = await app.inject({
      method: "POST",
      url: "/v1/offers",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { ...createPayload, idempotencyKey: "offer-create-idem-2" },
    });
    assert.equal(conflictRes.statusCode, 409);
    assert.deepEqual(conflictRes.json(), { error: "active_offer_already_exists" });
  } finally {
    await app.close();
    await handle.close();
  }
});

test("async on-chain open, investor privacy projection, cancel rollback + refund hook, and attempt 2 with FIDC close + Jeito A settlement", async () => {
  const refundedCalls: Array<{ offerId: string; reason: string }> = [];
  const { app, deps, handle, config } = await createOfferTestApp({
    onRefundHook: (offerId, reason) => refundedCalls.push({ offerId, reason }),
  });

  try {
    const sellerA = await setupActiveSeller(deps);
    const sellerB = await setupActiveSeller(deps);
    const receivableId = await createConfirmedReceivable(deps, sellerA.sellerId, 100, 300);

    const { id: adminId } = await insertAccount(deps, { role: "admin" });
    const { id: investorId } = await insertAccount(deps, { role: "investor" });
    const adminToken = await signToken(config, adminId, "admin");
    const investorToken = await signToken(config, investorId, "investor");
    const sellerAToken = await signToken(config, sellerA.accountId, "seller", sellerA.sellerId);
    const sellerBToken = await signToken(config, sellerB.accountId, "seller", sellerB.sellerId);

    // 1. Create Attempt 1
    const c1 = await app.inject({
      method: "POST",
      url: "/v1/offers",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        receivableId,
        quotaPrice: 1,
        minRetailFunding: 30,
        fundingDeadlineAt: FUTURE_DEADLINE,
        platformSpreadBps: 190,
      },
    });
    assert.equal(c1.statusCode, 201);
    const offer1Id = (c1.json() as { offer: { id: string } }).offer.id;

    // Investor must NOT see offer while it is in 'created'
    const invBeforeOpen = await app.inject({
      method: "GET",
      url: `/v1/offers/${offer1Id}`,
      headers: { authorization: `Bearer ${investorToken}` },
    });
    assert.equal(invBeforeOpen.statusCode, 403);

    // 2. Async on-chain submit -> pending_onchain -> internal confirm -> open
    const subRes = await app.inject({
      method: "POST",
      url: `/v1/offers/${offer1Id}/submit-onchain`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { onchainTxHash: "0xabc123" },
    });
    assert.equal(subRes.statusCode, 200);
    assert.equal((subRes.json() as { offer: { status: string } }).offer.status, "pending_onchain");

    const confRes = await app.inject({
      method: "POST",
      url: `/v1/internal/offers/${offer1Id}/confirm-onchain`,
      headers: { "x-dupply-api-key": API_KEY },
      payload: { onchainTradeBillId: "STELLAR-BILL-1", onchainTxHash: "0xabc123" },
    });
    assert.equal(confRes.statusCode, 200);
    assert.equal((confRes.json() as { offer: { status: string } }).offer.status, "open");

    // Replay confirm-onchain with SAME ID -> 200 idempotentReplay: true
    const confReplay = await app.inject({
      method: "POST",
      url: `/v1/internal/offers/${offer1Id}/confirm-onchain`,
      headers: { "x-dupply-api-key": API_KEY },
      payload: { onchainTradeBillId: "STELLAR-BILL-1" },
    });
    assert.equal(confReplay.statusCode, 200);
    assert.equal((confReplay.json() as { idempotentReplay: boolean }).idempotentReplay, true);

    // Replay with DIFFERENT ID -> 409 onchain_id_conflict
    const confConflict = await app.inject({
      method: "POST",
      url: `/v1/internal/offers/${offer1Id}/confirm-onchain`,
      headers: { "x-dupply-api-key": API_KEY },
      payload: { onchainTradeBillId: "STELLAR-BILL-OTHER" },
    });
    assert.equal(confConflict.statusCode, 409);

    // Investor GET /v1/offers/:id exposes public fields without receivableId/sellerId/statusHistory
    const invView = await app.inject({
      method: "GET",
      url: `/v1/offers/${offer1Id}`,
      headers: { authorization: `Bearer ${investorToken}` },
    });
    assert.equal(invView.statusCode, 200);
    const invOfferJson = (invView.json() as { offer: Record<string, unknown> }).offer;
    assert.equal(invOfferJson.status, "open");
    assert.equal(invOfferJson.estimatedInvestorReturnBps, 110);
    assert.equal("receivableId" in invOfferJson, false);
    assert.equal("createdByAccountId" in invOfferJson, false);
    assert.equal("statusHistory" in invOfferJson, false);

    // Seller A can view, Seller B is forbidden (403)
    const sellerAView = await app.inject({
      method: "GET",
      url: `/v1/offers/${offer1Id}`,
      headers: { authorization: `Bearer ${sellerAToken}` },
    });
    assert.equal(sellerAView.statusCode, 200);
    const sellerBView = await app.inject({
      method: "GET",
      url: `/v1/offers/${offer1Id}`,
      headers: { authorization: `Bearer ${sellerBToken}` },
    });
    assert.equal(sellerBView.statusCode, 403);

    // 3. Admin cancels Attempt 1 -> triggers refund hook + rollback receivable in_offering -> confirmed
    const cancelRes = await app.inject({
      method: "POST",
      url: `/v1/offers/${offer1Id}/cancel`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { reason: "repricing_requested" },
    });
    assert.equal(cancelRes.statusCode, 200);
    assert.equal((cancelRes.json() as { offer: { status: string } }).offer.status, "failed");
    assert.equal(refundedCalls.length, 1);
    assert.equal(refundedCalls[0]?.offerId, offer1Id);

    const [recAfterCancel] = await deps.db
      .select()
      .from(receivables)
      .where(eq(receivables.id, receivableId));
    assert.equal(recAfterCancel?.status, "confirmed");

    // 4. Create Attempt 2 and use Admin direct open (POST /v1/offers/:id/open)
    const c2 = await app.inject({
      method: "POST",
      url: "/v1/offers",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        receivableId,
        quotaPrice: 1,
        minRetailFunding: 30,
        fundingDeadlineAt: FUTURE_DEADLINE,
        platformSpreadBps: 190,
        fidcReturnBps: 150,
      },
    });
    assert.equal(c2.statusCode, 201);
    const offer2 = (c2.json() as { offer: { id: string; attemptNumber: number } }).offer;
    assert.equal(offer2.attemptNumber, 2);

    const directOpen = await app.inject({
      method: "POST",
      url: `/v1/offers/${offer2.id}/open`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal(directOpen.statusCode, 200);
    assert.equal((directOpen.json() as { offer: { status: string } }).offer.status, "open");

    // Simulate R$ 48,50 retail funding (4850 cents >= R$ 30 min, < R$ 97 target)
    await deps.db
      .update(offers)
      .set({ fundedCents: 4850 })
      .where(eq(offers.id, offer2.id));

    // 5. Close -> closing_with_fidc (FIDC backfill = 4850 cents)
    const closeRes = await app.inject({
      method: "POST",
      url: `/v1/offers/${offer2.id}/close`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal(closeRes.statusCode, 200);
    const closedOffer = (closeRes.json() as { offer: { status: string; fidcBackfill: number } }).offer;
    assert.equal(closedOffer.status, "closing_with_fidc");
    assert.equal(closedOffer.fidcBackfill, 48.5);

    // Close replay -> 200 idempotentReplay: true
    const closeReplay = await app.inject({
      method: "POST",
      url: `/v1/offers/${offer2.id}/close`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal(closeReplay.statusCode, 200);
    assert.equal((closeReplay.json() as { idempotentReplay: boolean }).idempotentReplay, true);

    // 6. Confirm FIDC backfill -> offer funded + receivable funded
    const fidcRes = await app.inject({
      method: "POST",
      url: `/v1/internal/offers/${offer2.id}/confirm-fidc-backfill`,
      headers: { "x-dupply-api-key": API_KEY },
      payload: { externalTxId: "FIDC-PIX-01" },
    });
    assert.equal(fidcRes.statusCode, 200);
    assert.equal((fidcRes.json() as { offer: { status: string } }).offer.status, "funded");

    const [recFunded] = await deps.db.select().from(receivables).where(eq(receivables.id, receivableId));
    assert.equal(recFunded?.status, "funded");

    // 7. Settle offer ("Jeito A") -> offer settled, receivable settled, exact cents breakdown
    const settleRes = await app.inject({
      method: "POST",
      url: `/v1/internal/offers/${offer2.id}/settle`,
      headers: { "x-dupply-api-key": API_KEY },
      payload: { outcome: "settled" },
    });
    assert.equal(settleRes.statusCode, 200);
    const settleBody = settleRes.json() as {
      idempotentReplay: boolean;
      offer: { status: string };
      distribution: {
        totalPaidCents: number;
        retailTotalCents: number;
        fidcTotalCents: number;
        platformSpreadCents: number;
      };
    };
    assert.equal(settleBody.idempotentReplay, false);
    assert.equal(settleBody.offer.status, "settled");
    assert.equal(settleBody.distribution.totalPaidCents, 10000);
    assert.equal(
      settleBody.distribution.retailTotalCents +
        settleBody.distribution.fidcTotalCents +
        settleBody.distribution.platformSpreadCents,
      10000,
    );

    const [recSettled] = await deps.db
      .select()
      .from(receivables)
      .where(eq(receivables.id, receivableId));
    assert.equal(recSettled?.status, "settled");

    // Replay settle -> 200 idempotentReplay: true
    const settleReplay = await app.inject({
      method: "POST",
      url: `/v1/internal/offers/${offer2.id}/settle`,
      headers: { "x-dupply-api-key": API_KEY },
      payload: { outcome: "settled" },
    });
    assert.equal(settleReplay.statusCode, 200);
    assert.equal((settleReplay.json() as { idempotentReplay: boolean }).idempotentReplay, true);
  } finally {
    await app.close();
    await handle.close();
  }
});

test("internal offer routes without API key return 401", async () => {
  const { app, handle } = await createOfferTestApp();
  try {
    const res = await app.inject({
      method: "POST",
      url: "/v1/internal/offers/x/confirm-onchain",
      payload: { onchainTradeBillId: "BILL-1" },
    });
    assert.equal(res.statusCode, 401);
  } finally {
    await app.close();
    await handle.close();
  }
});

