import assert from "node:assert/strict";
import test from "node:test";

import {
  buildCanonicalBusinessKey,
  deriveMaterializedBusinessKeys,
  DUPLICATE_BLOCKING_STATUSES,
  DUPLICATE_TERMINAL_STATUSES,
  isDuplicateBlockingStatus,
  normalizeBillNumber,
  normalizeFiscalDocumentKey,
  normalizeReceivableMetaDataForStorage,
} from "../../../../src/modules/receivable/domain/businessKey.js";
import {
  LEGACY_RECEIVABLE_STATUSES,
  RECEIVABLE_STATUS,
} from "../../../../src/modules/receivable/domain/transitions.js";

test("normalizeBillNumber trims and uppercases", () => {
  assert.equal(normalizeBillNumber(" dup-001 "), "DUP-001");
});

test("normalizeFiscalDocumentKey strips non-digits for nfe", () => {
  const raw = "3521.2345.6789-0123456789012345678901234567890123456789012345-55";
  const normalized = normalizeFiscalDocumentKey(raw, "nfe");
  assert.equal(normalized, "352123456789012345678901234567890123456789012345678901234555");
  assert.match(normalized, /^\d+$/);
});

test("normalizeFiscalDocumentKey preserves alphanumeric for municipal nfse and other", () => {
  assert.equal(normalizeFiscalDocumentKey(" a9f2-b10 ", "nfse"), "A9F2B10");
  assert.equal(normalizeFiscalDocumentKey(" DOC-99/x ", "other"), "DOC-99/x");
});

test("buildCanonicalBusinessKey builds NFE key for 44 digits", () => {
  const key44 = "35250112345678000195550010000000011234567890";
  const canonical = buildCanonicalBusinessKey({
    fiscalDocumentType: "nfe",
    fiscalDocumentKey: key44,
    installmentNumber: "002",
  });
  assert.equal(canonical, `NFE:${key44}:002`);
});

test("buildCanonicalBusinessKey builds NFSE_NAC key for 50-digit national NFS-e", () => {
  const key50 = "35503082212345678000195000000000000126011234567890";
  const canonical = buildCanonicalBusinessKey({
    fiscalDocumentType: "nfse",
    fiscalDocumentKey: key50,
    installmentNumber: "001",
  });
  assert.equal(canonical, `NFSE_NAC:${key50}:001`);
});

test("buildCanonicalBusinessKey builds NFSE_MUN key for municipal NFS-e preserving alphanumeric verificationCode", () => {
  const canonical = buildCanonicalBusinessKey(
    {
      fiscalDocumentType: "nfse",
      municipalityIbge: "3550308",
      invoiceNumber: " 1420 ",
      verificationCode: " a9f2-x1 ",
      installmentNumber: "001",
    },
    "12.345.678/0001-95",
  );
  assert.equal(canonical, "NFSE_MUN:12345678000195:3550308:1420:A9F2X1:001");
});

test("deriveMaterializedBusinessKeys returns null for empty billNumber", () => {
  assert.deepEqual(deriveMaterializedBusinessKeys({ billNumber: "" }), {
    normalizedBillNumber: null,
    normalizedFiscalDocumentKey: null,
    canonicalBusinessKey: null,
  });
});

test("deriveMaterializedBusinessKeys returns null for missing metadata", () => {
  assert.deepEqual(deriveMaterializedBusinessKeys(null), {
    normalizedBillNumber: null,
    normalizedFiscalDocumentKey: null,
    canonicalBusinessKey: null,
  });
});

test("deriveMaterializedBusinessKeys derives all three keys when valid 44-digit NF-e is present", () => {
  const key44 = "35250112345678000195550010000000011234567890";
  const keys = deriveMaterializedBusinessKeys({
    billNumber: " abc-1 ",
    fiscalDocumentKey: key44,
    fiscalDocumentType: "nfe",
  });
  assert.equal(keys.normalizedBillNumber, "ABC-1");
  assert.equal(keys.normalizedFiscalDocumentKey, key44);
  assert.equal(keys.canonicalBusinessKey, `NFE:${key44}:ABC-1`);
});

test("isDuplicateBlockingStatus true for active and settled statuses", () => {
  assert.equal(isDuplicateBlockingStatus(RECEIVABLE_STATUS.DRAFT), true);
  assert.equal(isDuplicateBlockingStatus(RECEIVABLE_STATUS.UNDER_REVIEW), true);
  assert.equal(isDuplicateBlockingStatus(RECEIVABLE_STATUS.PROPOSAL_READY), true);
  assert.equal(isDuplicateBlockingStatus(RECEIVABLE_STATUS.CONFIRMED), true);
  assert.equal(isDuplicateBlockingStatus(RECEIVABLE_STATUS.IN_OFFERING), true);
  assert.equal(isDuplicateBlockingStatus(RECEIVABLE_STATUS.FUNDED), true);
  assert.equal(isDuplicateBlockingStatus(RECEIVABLE_STATUS.OVERDUE), true);
  // Settled receivables must permanently block resubmission
  assert.equal(isDuplicateBlockingStatus(RECEIVABLE_STATUS.SETTLED), true);
  assert.equal(isDuplicateBlockingStatus(RECEIVABLE_STATUS.SETTLED_BY_COOBLIGATION), true);
});

test("isDuplicateBlockingStatus false only for reproved and seller_rejected", () => {
  assert.equal(isDuplicateBlockingStatus(RECEIVABLE_STATUS.REPROVED), false);
  assert.equal(isDuplicateBlockingStatus(RECEIVABLE_STATUS.SELLER_REJECTED), false);
  assert.deepEqual(DUPLICATE_TERMINAL_STATUSES, [
    RECEIVABLE_STATUS.REPROVED,
    RECEIVABLE_STATUS.SELLER_REJECTED,
  ]);
});

test("DUPLICATE_BLOCKING_STATUSES does not include legacy approved", () => {
  assert.equal(
    (DUPLICATE_BLOCKING_STATUSES as readonly string[]).includes(
      LEGACY_RECEIVABLE_STATUSES.APPROVED,
    ),
    false,
  );
});

test("normalizeReceivableMetaDataForStorage normalizes identifying fields", () => {
  const normalized = normalizeReceivableMetaDataForStorage({
    billNumber: " dup-001 ",
    fiscalDocumentKey: "12.34-56",
    fiscalDocumentType: "nfe",
    municipalityIbge: "3550-308",
    verificationCode: " ab-12 ",
    payerCnpj: "12.345.678/0001-90",
  });
  assert.equal(normalized.billNumber, "DUP-001");
  assert.equal(normalized.fiscalDocumentKey, "123456");
  assert.equal(normalized.municipalityIbge, "3550308");
  assert.equal(normalized.verificationCode, "AB12");
  assert.equal(normalized.payerCnpj, "12345678000190");
});
