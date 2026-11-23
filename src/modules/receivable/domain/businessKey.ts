import type { ReceivableMetaData } from "./types.js";
import { RECEIVABLE_STATUS, type ReceivableStatus } from "./transitions.js";

/**
 * Statuses that block a duplicate for the same business key.
 * Settled receivables (`settled`, `settled_by_coobligation`) are permanently blocked from resubmission.
 */
export const DUPLICATE_BLOCKING_STATUSES: readonly ReceivableStatus[] = [
  RECEIVABLE_STATUS.DRAFT,
  RECEIVABLE_STATUS.UNDER_REVIEW,
  RECEIVABLE_STATUS.PROPOSAL_READY,
  RECEIVABLE_STATUS.CONFIRMED,
  RECEIVABLE_STATUS.IN_OFFERING,
  RECEIVABLE_STATUS.FUNDED,
  RECEIVABLE_STATUS.OVERDUE,
  RECEIVABLE_STATUS.SETTLED,
  RECEIVABLE_STATUS.SETTLED_BY_COOBLIGATION,
] as const;

/**
 * Terminal statuses where the operation never funded/settled — resubmission is allowed.
 */
export const DUPLICATE_TERMINAL_STATUSES: readonly ReceivableStatus[] = [
  RECEIVABLE_STATUS.REPROVED,
  RECEIVABLE_STATUS.SELLER_REJECTED,
] as const;

export function isDuplicateBlockingStatus(status: string): boolean {
  return (DUPLICATE_BLOCKING_STATUSES as readonly string[]).includes(status);
}

/** Trim + uppercase — avoids casing/whitespace bypass. */
export function normalizeBillNumber(raw: string): string {
  return raw.trim().toUpperCase();
}

export function normalizeInstallmentNumber(raw?: string): string {
  if (!raw || raw.trim() === "") return "001";
  return raw.trim().toUpperCase();
}

/**
 * Preserves alphanumeric verification codes (for municipal NFS-e) in uppercase,
 * removing only non-alphanumeric separators (spaces, hyphens, dots).
 */
export function normalizeAlphanumericCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * NF-e / NFC-e / CT-e / NFS-e National access keys → digits-only.
 * If municipal NFS-e or 'other' has alphanumeric characters, preserves uppercase alphanumeric.
 */
export function normalizeFiscalDocumentKey(
  raw: string,
  fiscalDocumentType?: ReceivableMetaData["fiscalDocumentType"],
): string {
  const trimmed = raw.trim();
  if (fiscalDocumentType === "other") return trimmed;
  if (fiscalDocumentType === "nfse") {
    const digitsOnly = trimmed.replace(/\D/g, "");
    const alnumOnly = normalizeAlphanumericCode(trimmed);
    // If it contains letters (e.g., municipal verification/key), keep alphanumeric; otherwise digits
    return /[A-Z]/.test(alnumOnly) ? alnumOnly : digitsOnly;
  }
  return trimmed.replace(/\D/g, "");
}

export type MaterializedBusinessKeys = {
  normalizedBillNumber: string | null;
  normalizedFiscalDocumentKey: string | null;
  canonicalBusinessKey: string | null;
};

/**
 * Builds the canonical business key covering:
 * - NF-e / NFC-e (44 numeric digits): `NFE:{key44}:{installment}`
 * - CT-e (44 numeric digits): `CTE:{key44}:{installment}`
 * - NFS-e National ADN (50 numeric digits): `NFSE_NAC:{key50}:{installment}`
 * - NFS-e Municipal: `NFSE_MUN:{sellerCnpj}:{municipalityIbge7}:{invoiceNumber}:{verificationCode}:{installment}`
 */
export function buildCanonicalBusinessKey(
  meta: Partial<ReceivableMetaData> | null | undefined,
  sellerCnpj?: string | null,
): string | null {
  if (!meta || !meta.fiscalDocumentType) return null;

  const installment = normalizeInstallmentNumber(meta.installmentNumber ?? meta.billNumber);
  const docType = meta.fiscalDocumentType;

  if (docType === "nfe" || docType === "nfce" || docType === "cte") {
    const digits = (meta.fiscalDocumentKey ?? "").replace(/\D/g, "");
    if (digits.length !== 44) return null;
    const prefix = docType === "cte" ? "CTE" : "NFE";
    return `${prefix}:${digits}:${installment}`;
  }

  if (docType === "nfse") {
    const rawKey = (meta.fiscalDocumentKey ?? "").trim();
    const digitsOnly = rawKey.replace(/\D/g, "");
    // 50-digit National NFS-e key
    if (digitsOnly.length === 50 && !/[A-Za-z]/.test(rawKey)) {
      return `NFSE_NAC:${digitsOnly}:${installment}`;
    }
    // Municipal NFS-e: requires IBGE (7 digits), invoiceNumber, and verificationCode (or fiscalDocumentKey as fallback)
    const ibge = (meta.municipalityIbge ?? "").replace(/\D/g, "");
    const invoiceNum = (meta.invoiceNumber ?? "").trim().toUpperCase();
    const verifCode = normalizeAlphanumericCode(meta.verificationCode ?? meta.fiscalDocumentKey ?? "");
    const cleanSellerCnpj = (sellerCnpj ?? "").replace(/\D/g, "");
    if (ibge.length === 7 && invoiceNum !== "" && verifCode !== "") {
      const cnpjPart = cleanSellerCnpj !== "" ? cleanSellerCnpj : "SELLER";
      return `NFSE_MUN:${cnpjPart}:${ibge}:${invoiceNum}:${verifCode}:${installment}`;
    }
    // Fallback if a 44-digit key was provided on an NFS-e
    if (digitsOnly.length === 44 && !/[A-Za-z]/.test(rawKey)) {
      return `NFSE_NAC:${digitsOnly}:${installment}`;
    }
    return null;
  }

  if (docType === "other" && meta.fiscalDocumentKey && meta.fiscalDocumentKey.trim() !== "") {
    return `OTHER:${meta.fiscalDocumentKey.trim().toUpperCase()}:${installment}`;
  }

  return null;
}

/** Returns null for each key when source field is missing or empty after normalization. */
export function deriveMaterializedBusinessKeys(
  meta: Partial<ReceivableMetaData> | null | undefined,
  sellerCnpj?: string | null,
): MaterializedBusinessKeys {
  if (!meta) {
    return {
      normalizedBillNumber: null,
      normalizedFiscalDocumentKey: null,
      canonicalBusinessKey: null,
    };
  }

  let normalizedBillNumber: string | null = null;
  if (meta.billNumber && meta.billNumber.trim() !== "") {
    normalizedBillNumber = normalizeBillNumber(meta.billNumber);
  }

  let normalizedFiscalDocumentKey: string | null = null;
  if (meta.fiscalDocumentKey && meta.fiscalDocumentKey.trim() !== "") {
    normalizedFiscalDocumentKey = normalizeFiscalDocumentKey(
      meta.fiscalDocumentKey,
      meta.fiscalDocumentType,
    );
  } else if (
    meta.fiscalDocumentType === "nfse" &&
    meta.municipalityIbge &&
    meta.invoiceNumber &&
    meta.verificationCode
  ) {
    const ibge = meta.municipalityIbge.replace(/\D/g, "");
    const inv = meta.invoiceNumber.trim().toUpperCase();
    const verif = normalizeAlphanumericCode(meta.verificationCode);
    normalizedFiscalDocumentKey = `${ibge}:${inv}:${verif}`;
  }

  const canonicalBusinessKey = buildCanonicalBusinessKey(meta, sellerCnpj);

  return { normalizedBillNumber, normalizedFiscalDocumentKey, canonicalBusinessKey };
}

/** Apply normalization into metadata before JSON persistence. */
export function normalizeReceivableMetaDataForStorage(
  meta: Partial<ReceivableMetaData>,
): Partial<ReceivableMetaData> {
  const out = { ...meta };
  if (out.billNumber !== undefined && out.billNumber.trim() !== "") {
    out.billNumber = normalizeBillNumber(out.billNumber);
  }
  if (out.installmentNumber !== undefined && out.installmentNumber.trim() !== "") {
    out.installmentNumber = normalizeInstallmentNumber(out.installmentNumber);
  }
  if (out.fiscalDocumentKey !== undefined && out.fiscalDocumentKey.trim() !== "") {
    out.fiscalDocumentKey = normalizeFiscalDocumentKey(
      out.fiscalDocumentKey,
      out.fiscalDocumentType,
    );
  }
  if (out.municipalityIbge !== undefined && out.municipalityIbge.trim() !== "") {
    out.municipalityIbge = out.municipalityIbge.replace(/\D/g, "");
  }
  if (out.verificationCode !== undefined && out.verificationCode.trim() !== "") {
    out.verificationCode = normalizeAlphanumericCode(out.verificationCode);
  }
  if (out.payerCnpj !== undefined) {
    out.payerCnpj = out.payerCnpj.replace(/\D/g, "");
  }
  return out;
}
