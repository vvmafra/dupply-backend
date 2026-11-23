import { createId } from "@paralleldrive/cuid2";

import type { AppDeps } from "../../../../compose/deps.js";
import { receivables } from "../../../../infra/database/schema.runtime.js";
import { parseJson, loadSellerOrThrow } from "../../../seller/application/sellerHelpers.js";
import { upsertPayerByCnpj } from "../../../payer/application/commands/upsertPayerByCnpj.js";
import type { CompanyMetaData } from "../../../seller/domain/types.js";
import { assertSellerCanCreateReceivable } from "../../../seller/domain/policies.js";
import { assertSellerPayerCnpjDiffer } from "../../domain/policies.js";
import { deriveMaterializedBusinessKeys } from "../../domain/businessKey.js";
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

export type CreateReceivableInput = {
  profileId: string;
  actorId?: string;
  payerCnpj: string;
  payerLegalName?: string;
  payerFinancialEmail?: string;
  value?: number;
  receivableMetaData?: Partial<ReceivableMetaData>;
};

export async function executeCreateReceivable(
  deps: AppDeps,
  input: CreateReceivableInput,
): Promise<{ id: string }> {
  const seller = await loadSellerOrThrow(deps, input.profileId);
  assertSellerCanCreateReceivable({
    status: seller.status as "created" | "in_review" | "active" | "inactive",
    deletedAt: seller.deletedAt,
  });

  const company = parseJson<CompanyMetaData>(seller.companyMetaData);
  const sellerCnpj = company.cnpj ?? "";
  assertSellerPayerCnpjDiffer(sellerCnpj, input.payerCnpj);

  const meta = input.receivableMetaData ?? {};
  const payerLegalName = input.payerLegalName ?? meta.payerLegalName ?? "";
  const payerFinancialEmail = input.payerFinancialEmail ?? meta.payerFinancialEmail ?? "";

  const { payerId } = await upsertPayerByCnpj(deps, {
    cnpj: input.payerCnpj,
    legalName: payerLegalName,
    email: payerFinancialEmail,
  });

  assertReceivableTransition(null, RECEIVABLE_STATUS.DRAFT, {
    kind: "user",
    role: "seller",
  });

  const { receivableMetaData, materializedKeys } =
    input.receivableMetaData !== undefined
      ? prepareReceivableMetaDataForWrite(
          {
            ...meta,
            payerCnpj: input.payerCnpj.replace(/\D/g, ""),
          },
          sellerCnpj,
        )
      : {
          receivableMetaData: null,
          materializedKeys: deriveMaterializedBusinessKeys(null, sellerCnpj),
        };

  await assertNoActiveReceivableDuplicate(deps, {
    sellerId: seller.id,
    keys: materializedKeys,
  });

  const id = createId();
  const now = new Date();
  const statusHistory = appendStatusHistory(null, {
    from: null,
    to: RECEIVABLE_STATUS.DRAFT,
    actorKind: "user",
    actorId: input.actorId ?? input.profileId,
    actorRole: "seller",
    timestamp: now.toISOString(),
  });

  try {
    await deps.db.insert(receivables).values({
      id,
      sellerId: seller.id,
      payerId,
      status: RECEIVABLE_STATUS.DRAFT,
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

  return { id };
}
