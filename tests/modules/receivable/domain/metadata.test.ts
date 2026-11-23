import assert from "node:assert/strict";
import test from "node:test";

import {
  assertReceivableMetaDataComplete,
  parseReceivableMetaData,
} from "../../../../src/modules/receivable/domain/metadata.js";
import { RECEIVABLE_ERROR_CODES, ReceivableError } from "../../../../src/modules/receivable/domain/errors.js";
import { completeReceivableMetaData } from "../../../helpers/receivableTestHelpers.js";

test("complete NF-e (44 digits) metadata passes validation", () => {
  const meta = assertReceivableMetaDataComplete(JSON.stringify(completeReceivableMetaData));
  assert.equal(meta.billNumber, "BILL-001");
});

test("NF-e with invalid length (<44 digits) throws INVALID_FISCAL_DOCUMENT_KEY", () => {
  const badKey = { ...completeReceivableMetaData, fiscalDocumentKey: "12345" };
  assert.throws(
    () => assertReceivableMetaDataComplete(JSON.stringify(badKey)),
    (e: unknown) => {
      assert.ok(e instanceof ReceivableError);
      assert.equal(e.code, RECEIVABLE_ERROR_CODES.INVALID_FISCAL_DOCUMENT_KEY);
      return true;
    },
  );
});

test("complete NFS-e National (50 digits) metadata passes validation", () => {
  const nfseNac = {
    ...completeReceivableMetaData,
    type: "service" as const,
    fiscalDocumentType: "nfse" as const,
    fiscalDocumentKey: "35503082212345678000195000000000000126011234567890",
  };
  const meta = assertReceivableMetaDataComplete(JSON.stringify(nfseNac));
  assert.equal(meta.fiscalDocumentType, "nfse");
});

test("complete NFS-e Municipal (IBGE + invoice + alphanumeric verificationCode) passes validation", () => {
  const nfseMun = {
    ...completeReceivableMetaData,
    type: "service" as const,
    fiscalDocumentType: "nfse" as const,
    fiscalDocumentKey: undefined,
    municipalityIbge: "3550308",
    verificationCode: "A9F2B10",
  };
  const meta = assertReceivableMetaDataComplete(JSON.stringify(nfseMun), "12345678000195");
  assert.equal(meta.verificationCode, "A9F2B10");
});

test("missing dueDate throws INCOMPLETE_METADATA", () => {
  const incomplete = { ...completeReceivableMetaData, dueDate: "" };
  assert.throws(
    () => assertReceivableMetaDataComplete(JSON.stringify(incomplete)),
    (e: unknown) => {
      assert.ok(e instanceof ReceivableError);
      assert.equal(e.code, RECEIVABLE_ERROR_CODES.INCOMPLETE_METADATA);
      return true;
    },
  );
});

test("antifraudDeclarationsAccepted false throws INCOMPLETE_METADATA", () => {
  const incomplete = { ...completeReceivableMetaData, antifraudDeclarationsAccepted: false };
  assert.throws(
    () => assertReceivableMetaDataComplete(JSON.stringify(incomplete)),
    ReceivableError,
  );
});

test("parseReceivableMetaData returns null for empty input", () => {
  assert.equal(parseReceivableMetaData(null), null);
});
