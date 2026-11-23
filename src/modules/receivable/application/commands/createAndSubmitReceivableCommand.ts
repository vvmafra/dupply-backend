import { createId } from "@paralleldrive/cuid2";

import type { AppDeps } from "../../../../compose/deps.js";
import { receivables } from "../../../../infra/database/schema.runtime.js";
import { upsertPayerByCnpj } from "../../../payer/application/commands/upsertPayerByCnpj.js";
import { parseJson, loadSellerOrThrow } from "../../../seller/application/sellerHelpers.js";
import { assertReceivableMetaDataComplete } from "../../domain/metadata.js";
import { assertSellerPayerCnpjDiffer } from "../../domain/policies.js";
import { RECEIVABLE_ERROR_CODES, ReceivableError } from "../../domain/errors.js";
import {
  assertReceivableTransition,
  RECEIVABLE_STATUS,
} from "../../domain/transitions.js";
import type { ReceivableMetaData } from "../../domain/types.js";
import {
  assertNoActiveReceivableDuplicate,
  isReceivableUniqueViolation,
} from "../duplicateGuard.js";
import {
  appendStatusHistory,
  prepareReceivableMetaDataForWrite,
  valueReaisToDbCentsText,
} from "../receivableHelpers.js";
import { assertSellerCanCreateReceivable } from "../../../seller/domain/policies.js";
import type { CompanyMetaData } from "../../../seller/domain/types.js";

export type CreateAndSubmitReceivableInput = {
  profileId: string;
  actorId?: string;
  payerCnpj: string;
  payerLegalName?: string;
  payerFinancialEmail?: string;
  value?: number;
  receivableMetaData?: Partial<ReceivableMetaData>;
  actorRole?: string;
};

export async function executeCreateAndSubmitReceivable(
  deps: AppDeps,
  input: CreateAndSubmitReceivableInput,
): Promise<{ id: string; status: typeof RECEIVABLE_STATUS.UNDER_REVIEW }> {
  const seller = await loadSellerOrThrow(deps, input.profileId);
  assertSellerCanCreateReceivable({
    status: seller.status as "created" | "in_review" | "active" | "inactive",
    deletedAt: seller.deletedAt,
  });

  const company = parseJson<CompanyMetaData>(seller.companyMetaData);
  const sellerCnpj = company.cnpj ?? "";
  assertSellerPayerCnpjDiffer(sellerCnpj, input.payerCnpj);

  const meta = input.receivableMetaData ?? {};
  const mergedMeta = {
    ...meta,
    payerCnpj: input.payerCnpj.replace(/\D/g, ""),
    payerLegalName: input.payerLegalName ?? meta.payerLegalName,
    payerFinancialEmail: input.payerFinancialEmail ?? meta.payerFinancialEmail,
  };
  const { receivableMetaData, materializedKeys } = prepareReceivableMetaDataForWrite(
    mergedMeta,
    sellerCnpj,
  );
  const validated = assertReceivableMetaDataComplete(receivableMetaData, sellerCnpj);

  const actorRole = input.actorRole ?? "seller";
  assertReceivableTransition(null, RECEIVABLE_STATUS.DRAFT, {
    kind: "user",
    role: actorRole,
  });
  assertReceivableTransition(RECEIVABLE_STATUS.DRAFT, RECEIVABLE_STATUS.UNDER_REVIEW, {
    kind: "user",
    role: actorRole,
  });

  await assertNoActiveReceivableDuplicate(deps, {
    sellerId: seller.id,
    keys: materializedKeys,
  });

  const { payerId } = await upsertPayerByCnpj(deps, {
    cnpj: input.payerCnpj,
    legalName: validated.payerLegalName,
    email: validated.payerFinancialEmail,
  });

  const id = createId();
  const now = new Date();
  const nowIso = now.toISOString();
  const actorId = input.actorId ?? input.profileId;

  const historyDraft = appendStatusHistory(null, {
    from: null,
    to: RECEIVABLE_STATUS.DRAFT,
    actorKind: "user",
    actorId,
    actorRole,
    timestamp: nowIso,
  });
  const statusHistory = appendStatusHistory(historyDraft, {
    from: RECEIVABLE_STATUS.DRAFT,
    to: RECEIVABLE_STATUS.UNDER_REVIEW,
    actorKind: "user",
    actorId,
    actorRole,
    timestamp: nowIso,
  });

  try {
    await deps.db.insert(receivables).values({
      id,
      sellerId: seller.id,
      payerId,
      status: RECEIVABLE_STATUS.UNDER_REVIEW,
      value: valueReaisToDbCentsText(input.value),
      receivableMetaData,
      canonicalBusinessKey: materializedKeys.canonicalBusinessKey,
      normalizedBillNumber: materializedKeys.normalizedBillNumber,
      normalizedFiscalDocumentKey: materializedKeys.normalizedFiscalDocumentKey,
      proposedValue: null,
      approvedDiscountBps: null,
      netSellerValueCents: null,
      statusHistory,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    });
  } catch (error) {
    const violation = isReceivableUniqueViolation(error);
    if (violation === "bill") {
      throw new ReceivableError(RECEIVABLE_ERROR_CODES.DUPLICATE_BILL_NUMBER);
    }
    if (violation === "fiscal") {
      throw new ReceivableError(RECEIVABLE_ERROR_CODES.DUPLICATE_FISCAL_KEY);
    }
    throw error;
  }

  return { id, status: RECEIVABLE_STATUS.UNDER_REVIEW };
}
