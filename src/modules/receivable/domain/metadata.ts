import { buildCanonicalBusinessKey } from "./businessKey.js";
import { RECEIVABLE_ERROR_CODES, ReceivableError } from "./errors.js";
import type { ReceivableMetaData } from "./types.js";

const REQUIRED_BASE_STRING_FIELDS: (keyof ReceivableMetaData)[] = [
  "type",
  "billNumber",
  "invoiceNumber",
  "issuedAt",
  "dueDate",
  "payerCnpj",
  "payerLegalName",
  "payerFinancialEmail",
  "fiscalDocumentType",
  "proofType",
  "payerAcceptanceStatus",
];

export function parseReceivableMetaData(raw: string | null): ReceivableMetaData | null {
  if (!raw) return null;
  return JSON.parse(raw) as ReceivableMetaData;
}

export function assertReceivableMetaDataComplete(
  raw: string | null,
  sellerCnpj?: string | null,
): ReceivableMetaData {
  const meta = parseReceivableMetaData(raw);
  if (!meta) {
    throw new ReceivableError(RECEIVABLE_ERROR_CODES.INCOMPLETE_METADATA);
  }
  for (const field of REQUIRED_BASE_STRING_FIELDS) {
    if (!meta[field] || String(meta[field]).trim() === "") {
      throw new ReceivableError(RECEIVABLE_ERROR_CODES.INCOMPLETE_METADATA);
    }
  }

  // Validate fiscal document requirements according to document type
  const docType = meta.fiscalDocumentType;
  if (docType === "nfe" || docType === "nfce" || docType === "cte") {
    if (!meta.fiscalDocumentKey || String(meta.fiscalDocumentKey).trim() === "") {
      throw new ReceivableError(RECEIVABLE_ERROR_CODES.INCOMPLETE_METADATA);
    }
    const digits = meta.fiscalDocumentKey.replace(/\D/g, "");
    if (digits.length !== 44) {
      throw new ReceivableError(RECEIVABLE_ERROR_CODES.INVALID_FISCAL_DOCUMENT_KEY);
    }
  } else if (docType === "nfse") {
    const hasMunicipalFields =
      Boolean(meta.municipalityIbge && meta.municipalityIbge.replace(/\D/g, "").length === 7) &&
      Boolean(meta.verificationCode && meta.verificationCode.trim() !== "");
    const hasAccessKey = Boolean(meta.fiscalDocumentKey && meta.fiscalDocumentKey.trim() !== "");

    if (!hasMunicipalFields && !hasAccessKey) {
      throw new ReceivableError(RECEIVABLE_ERROR_CODES.INCOMPLETE_METADATA);
    }
    const canonical = buildCanonicalBusinessKey(meta, sellerCnpj);
    if (!canonical) {
      throw new ReceivableError(RECEIVABLE_ERROR_CODES.INVALID_FISCAL_DOCUMENT_KEY);
    }
  } else {
    if (!meta.fiscalDocumentKey || String(meta.fiscalDocumentKey).trim() === "") {
      throw new ReceivableError(RECEIVABLE_ERROR_CODES.INCOMPLETE_METADATA);
    }
  }

  if (meta.antifraudDeclarationsAccepted !== true) {
    throw new ReceivableError(RECEIVABLE_ERROR_CODES.INCOMPLETE_METADATA);
  }
  if (typeof meta.desiredAnticipationValue !== "number" || meta.desiredAnticipationValue <= 0) {
    throw new ReceivableError(RECEIVABLE_ERROR_CODES.INCOMPLETE_METADATA);
  }
  return meta;
}
