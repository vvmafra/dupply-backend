import assert from "node:assert/strict";
import test from "node:test";

import {
  appendStatusHistory,
  calculateDiscountFromBps,
  parseStatusHistory,
  prepareReceivableMetaDataForWrite,
} from "../../../../src/modules/receivable/application/receivableHelpers.js";

test("prepareReceivableMetaDataForWrite returns uppercase bill number and matching materialized keys", () => {
  const key44 = "35250112345678000195550010000000011234567890";
  const { receivableMetaData, materializedKeys } = prepareReceivableMetaDataForWrite({
    billNumber: " abc-1 ",
    fiscalDocumentType: "nfe",
    fiscalDocumentKey: key44,
  });
  assert.match(receivableMetaData, /"billNumber":"ABC-1"/);
  assert.equal(materializedKeys.normalizedBillNumber, "ABC-1");
  assert.equal(materializedKeys.normalizedFiscalDocumentKey, key44);
  assert.equal(materializedKeys.canonicalBusinessKey, `NFE:${key44}:ABC-1`);
});

test("prepareReceivableMetaDataForWrite yields null keys for incomplete metadata", () => {
  const { materializedKeys } = prepareReceivableMetaDataForWrite({ type: "commercial" });
  assert.equal(materializedKeys.normalizedBillNumber, null);
  assert.equal(materializedKeys.normalizedFiscalDocumentKey, null);
  assert.equal(materializedKeys.canonicalBusinessKey, null);
});

test("appendStatusHistory records chronological transitions with actor and preserves repeated statuses (rollback)", () => {
  let historyJson: string | null = null;
  historyJson = appendStatusHistory(historyJson, {
    from: null,
    to: "draft",
    actorKind: "user",
    actorId: "usr_seller_1",
    actorRole: "seller",
    timestamp: "2026-11-23T10:00:00.000Z",
  });
  historyJson = appendStatusHistory(historyJson, {
    from: "confirmed",
    to: "in_offering",
    actorKind: "system",
    timestamp: "2026-11-23T11:00:00.000Z",
  });
  historyJson = appendStatusHistory(historyJson, {
    from: "in_offering",
    to: "confirmed",
    actorKind: "system",
    timestamp: "2026-11-23T12:00:00.000Z",
    metadata: { reason: "offer_failed_rollback" },
  });

  const events = parseStatusHistory(historyJson);
  assert.equal(events.length, 3);
  assert.equal(events[0]?.to, "draft");
  assert.equal(events[0]?.actorId, "usr_seller_1");
  assert.equal(events[1]?.to, "in_offering");
  assert.equal(events[2]?.from, "in_offering");
  assert.equal(events[2]?.to, "confirmed");
  assert.deepEqual(events[2]?.metadata, { reason: "offer_failed_rollback" });
});

test("calculateDiscountFromBps computes deterministic discount and netSellerValueCents", () => {
  const { discountCents, netSellerValueCents } = calculateDiscountFromBps(10000, 300);
  assert.equal(discountCents, 300);
  assert.equal(netSellerValueCents, 9700);
});
