import { eq } from "drizzle-orm";

import type { AppDeps } from "../../../../compose/deps.js";
import { receivables } from "../../../../infra/database/schema.runtime.js";
import { loadSellerOrThrow, parseJson } from "../../../seller/application/sellerHelpers.js";
import type { CompanyMetaData } from "../../../seller/domain/types.js";
import { assertReceivableMetaDataComplete } from "../../domain/metadata.js";
import { assertSellerOwnsReceivable } from "../../domain/policies.js";
import { deriveMaterializedBusinessKeys } from "../../domain/businessKey.js";
import {
  assertReceivableTransition,
  RECEIVABLE_STATUS,
  type ReceivableStatus,
} from "../../domain/transitions.js";
import { assertNoActiveReceivableDuplicate } from "../duplicateGuard.js";
import { loadReceivableOrThrow, appendStatusHistory } from "../receivableHelpers.js";

export type SubmitReceivableInput = {
  receivableId: string;
  profileId: string;
  actorId?: string;
  actorRole: string;
};

export async function executeSubmitReceivable(
  deps: AppDeps,
  input: SubmitReceivableInput,
): Promise<void> {
  const row = await loadReceivableOrThrow(deps, input.receivableId);
  assertSellerOwnsReceivable({ profileId: input.profileId }, row);

  const seller = await loadSellerOrThrow(deps, row.sellerId);
  const sellerCnpj = parseJson<CompanyMetaData>(seller.companyMetaData).cnpj ?? "";

  const meta = assertReceivableMetaDataComplete(row.receivableMetaData, sellerCnpj);
  const keys = deriveMaterializedBusinessKeys(meta, sellerCnpj);

  await assertNoActiveReceivableDuplicate(deps, {
    sellerId: row.sellerId,
    keys,
    excludeReceivableId: input.receivableId,
  });

  const from = row.status as ReceivableStatus;
  assertReceivableTransition(from, RECEIVABLE_STATUS.UNDER_REVIEW, {
    kind: "user",
    role: input.actorRole,
  });

  const now = new Date();
  await deps.db
    .update(receivables)
    .set({
      status: RECEIVABLE_STATUS.UNDER_REVIEW,
      canonicalBusinessKey: keys.canonicalBusinessKey,
      normalizedBillNumber: keys.normalizedBillNumber,
      normalizedFiscalDocumentKey: keys.normalizedFiscalDocumentKey,
      statusHistory: appendStatusHistory(row.statusHistory, {
        from,
        to: RECEIVABLE_STATUS.UNDER_REVIEW,
        actorKind: "user",
        actorId: input.actorId ?? input.profileId,
        actorRole: input.actorRole,
        timestamp: now.toISOString(),
      }),
      updatedAt: now,
    })
    .where(eq(receivables.id, input.receivableId));
}
