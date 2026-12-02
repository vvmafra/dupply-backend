import { and, eq, isNull } from "drizzle-orm";

import type { AppDeps } from "../../../compose/deps.js";
import type { Db } from "../../../infra/database/index.js";
import { offers, receivables } from "../../../infra/database/schema.runtime.js";
import type { TxExec } from "../../../infra/database/transaction.js";
import { toReais } from "../../../shared/money.js";
import { appendStatusHistory as appendReceivableStatusHistory } from "../../receivable/application/receivableHelpers.js";
import {
  assertReceivableTransition,
  type ReceivableStatus,
} from "../../receivable/domain/transitions.js";
import { OFFER_ERROR_CODES, OfferError } from "../domain/errors.js";
import type {
  OfferRiskLevel,
  OfferRow,
  OfferStatus,
  OfferStatusEvent,
  PublicOfferRow,
} from "../domain/types.js";

export type OfferDbRow = typeof offers.$inferSelect;
export type ReceivableForOfferRow = typeof receivables.$inferSelect;

export type OfferCommandResponse = {
  idempotentReplay: boolean;
  message?: string;
  offer: OfferRow;
};

export function parseOfferStatusHistory(raw: string | null): OfferStatusEvent[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed as OfferStatusEvent[];
    }
  } catch {
    // ignore malformed json
  }
  return [];
}

export type AppendOfferStatusEventInput = {
  from: string | null;
  to: string;
  actorKind?: "user" | "system";
  actorId?: string | null;
  actorRole?: string | null;
  timestamp?: string;
  metadata?: Record<string, unknown>;
};

export function appendOfferStatusHistory(
  currentHistoryJson: string | null,
  event: AppendOfferStatusEventInput,
): string {
  const history = parseOfferStatusHistory(currentHistoryJson);
  history.push({
    from: event.from,
    to: event.to,
    actorKind: event.actorKind ?? "user",
    actorId: event.actorId ?? null,
    actorRole: event.actorRole ?? null,
    timestamp: event.timestamp ?? new Date().toISOString(),
    ...(event.metadata ? { metadata: event.metadata } : {}),
  });
  return JSON.stringify(history);
}

export function mapOfferRow(row: OfferDbRow): OfferRow {
  const quotasSold = row.quotaPriceCents > 0 ? Math.floor(row.fundedCents / row.quotaPriceCents) : 0;
  const remainingQuotas = Math.max(0, row.totalQuotas - quotasSold);
  const subQuotaRemainderCents = Math.max(
    0,
    row.targetFundingCents - row.totalQuotas * row.quotaPriceCents,
  );

  return {
    id: row.id,
    receivableId: row.receivableId,
    attemptNumber: row.attemptNumber,
    idempotencyKey: row.idempotencyKey ?? null,
    createdByAccountId: row.createdByAccountId ?? null,
    tradeBillChainRecordId: row.tradeBillChainRecordId ?? null,
    onchainTradeBillId: row.onchainTradeBillId ?? null,
    onchainTxHash: row.onchainTxHash ?? null,
    faceValue: toReais(row.faceValueCents),
    targetFunding: toReais(row.targetFundingCents),
    minRetailFunding: toReais(row.minRetailFundingCents),
    quotaPrice: toReais(row.quotaPriceCents),
    totalQuotas: row.totalQuotas,
    quotasSold,
    remainingQuotas,
    subQuotaRemainder: toReais(subQuotaRemainderCents),
    funded: toReais(row.fundedCents),
    fidcBackfill: toReais(row.fidcBackfillCents),
    totalDiscountBps: row.totalDiscountBps,
    investorReturnBps: row.investorReturnBps,
    fidcReturnBps: row.fidcReturnBps,
    platformSpreadBps: row.platformSpreadBps,
    riskScoreSnapshot: row.riskScoreSnapshot ?? null,
    riskLevel: row.riskLevel as OfferRiskLevel,
    fundingStartsAt: row.fundingStartsAt ?? null,
    fundingDeadlineAt: row.fundingDeadlineAt,
    closedAt: row.closedAt ?? null,
    status: row.status as OfferStatus,
    statusHistory: parseOfferStatusHistory(row.statusHistory),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt ?? null,
  };
}

export function mapPublicOfferRow(row: OfferDbRow): PublicOfferRow {
  const mapped = mapOfferRow(row);
  return {
    id: mapped.id,
    attemptNumber: mapped.attemptNumber,
    onchainTradeBillId: mapped.onchainTradeBillId,
    faceValue: mapped.faceValue,
    targetFunding: mapped.targetFunding,
    minRetailFunding: mapped.minRetailFunding,
    quotaPrice: mapped.quotaPrice,
    totalQuotas: mapped.totalQuotas,
    quotasSold: mapped.quotasSold,
    remainingQuotas: mapped.remainingQuotas,
    funded: mapped.funded,
    fidcBackfill: mapped.fidcBackfill,
    estimatedInvestorReturnBps: mapped.investorReturnBps,
    riskScoreSnapshot: mapped.riskScoreSnapshot,
    riskLevel: mapped.riskLevel,
    fundingStartsAt: mapped.fundingStartsAt,
    fundingDeadlineAt: mapped.fundingDeadlineAt,
    closedAt: mapped.closedAt,
    status: mapped.status,
    createdAt: mapped.createdAt,
  };
}

export async function loadOfferOrThrow(deps: AppDeps, offerId: string): Promise<OfferDbRow> {
  const [row] = await deps.db
    .select()
    .from(offers)
    .where(and(eq(offers.id, offerId), isNull(offers.deletedAt)))
    .limit(1);
  if (!row) {
    throw new OfferError(OFFER_ERROR_CODES.NOT_FOUND);
  }
  return row;
}

export async function loadReceivableForOfferOrThrow(
  deps: AppDeps,
  receivableId: string,
): Promise<ReceivableForOfferRow> {
  const [row] = await deps.db
    .select()
    .from(receivables)
    .where(and(eq(receivables.id, receivableId), isNull(receivables.deletedAt)))
    .limit(1);
  if (!row) {
    throw new OfferError(OFFER_ERROR_CODES.RECEIVABLE_NOT_FOUND);
  }
  return row;
}

/**
 * Enqueues a validated receivable status sync + immutable audit log event inside an Offer transaction.
 */
export function enqueueReceivableSyncInTx(
  tx: Db,
  exec: TxExec,
  input: {
    receivable: ReceivableForOfferRow;
    toStatus: ReceivableStatus;
    now: Date;
    metadata?: Record<string, unknown>;
  },
): void {
  const fromStatus = input.receivable.status as ReceivableStatus;
  assertReceivableTransition(fromStatus, input.toStatus, { kind: "system" });

  exec(
    tx
      .update(receivables)
      .set({
        status: input.toStatus,
        statusHistory: appendReceivableStatusHistory(input.receivable.statusHistory, {
          from: fromStatus,
          to: input.toStatus,
          actorKind: "system",
          actorId: null,
          actorRole: null,
          timestamp: input.now.toISOString(),
          metadata: input.metadata,
        }),
        updatedAt: input.now,
      })
      .where(eq(receivables.id, input.receivable.id)),
  );
}

export function isOfferUniqueViolation(
  error: unknown,
): "active_offer" | "attempt_number" | "onchain_id" | "idempotency_key" | null {
  if (!(error instanceof Error)) return null;
  const causeMsg = error.cause instanceof Error ? error.cause.message.toLowerCase() : "";
  const msg = `${error.message.toLowerCase()} ${causeMsg}`;
  if (!msg.includes("unique") && !msg.includes("constraint")) return null;
  if (
    msg.includes("offers_idempotency_key_unique") ||
    msg.includes("offers.idempotency_key")
  ) {
    return "idempotency_key";
  }
  if (
    msg.includes("offers_receivable_attempt_unique") ||
    msg.includes("offers.attempt_number")
  ) {
    return "attempt_number";
  }
  if (
    msg.includes("offers_onchain_trade_bill_id_unique") ||
    msg.includes("offers.onchain_trade_bill_id")
  ) {
    return "onchain_id";
  }
  if (
    msg.includes("offers_one_active_per_receivable_unique") ||
    msg.includes("offers.receivable_id")
  ) {
    return "active_offer";
  }
  return "active_offer";
}
