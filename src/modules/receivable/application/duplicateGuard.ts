import { and, eq, inArray, isNull, ne, or } from "drizzle-orm";

import type { AppDeps } from "../../../compose/deps.js";
import { receivables } from "../../../infra/database/schema.runtime.js";
import type { MaterializedBusinessKeys } from "../domain/businessKey.js";
import { DUPLICATE_BLOCKING_STATUSES } from "../domain/businessKey.js";
import { RECEIVABLE_ERROR_CODES, ReceivableError } from "../domain/errors.js";

export type AssertNoDuplicateInput = {
  sellerId: string;
  keys: Pick<MaterializedBusinessKeys, "normalizedBillNumber" | "normalizedFiscalDocumentKey"> & {
    canonicalBusinessKey?: string | null;
  };
  excludeReceivableId?: string;
};

export async function assertNoActiveReceivableDuplicate(
  deps: AppDeps,
  input: AssertNoDuplicateInput,
): Promise<void> {
  const { normalizedBillNumber, normalizedFiscalDocumentKey, canonicalBusinessKey } = input.keys;
  if (!normalizedBillNumber && !normalizedFiscalDocumentKey && !canonicalBusinessKey) return;

  const conditions = [
    eq(receivables.sellerId, input.sellerId),
    isNull(receivables.deletedAt),
    inArray(receivables.status, [...DUPLICATE_BLOCKING_STATUSES]),
  ];
  if (input.excludeReceivableId) {
    conditions.push(ne(receivables.id, input.excludeReceivableId));
  }

  const keyMatch = or(
    normalizedBillNumber
      ? eq(receivables.normalizedBillNumber, normalizedBillNumber)
      : undefined,
    normalizedFiscalDocumentKey
      ? eq(receivables.normalizedFiscalDocumentKey, normalizedFiscalDocumentKey)
      : undefined,
    canonicalBusinessKey
      ? eq(receivables.canonicalBusinessKey, canonicalBusinessKey)
      : undefined,
  );
  if (!keyMatch) return;

  const [collision] = await deps.db
    .select()
    .from(receivables)
    .where(and(...conditions, keyMatch))
    .limit(1);

  if (!collision) return;

  if (
    normalizedBillNumber &&
    collision.normalizedBillNumber === normalizedBillNumber
  ) {
    throw new ReceivableError(RECEIVABLE_ERROR_CODES.DUPLICATE_BILL_NUMBER);
  }
  throw new ReceivableError(RECEIVABLE_ERROR_CODES.DUPLICATE_FISCAL_KEY);
}

export function isReceivableUniqueViolation(error: unknown): "bill" | "fiscal" | null {
  if (!(error instanceof Error)) return null;
  const msg = error.message.toLowerCase();
  if (!msg.includes("unique") && !msg.includes("constraint")) return null;
  if (msg.includes("receivables_seller_bill_active_unique")) return "bill";
  if (msg.includes("receivables_seller_fiscal_key_active_unique")) return "fiscal";
  if (msg.includes("receivables_canonical_business_key_active_unique")) return "fiscal";
  return "bill";
}
