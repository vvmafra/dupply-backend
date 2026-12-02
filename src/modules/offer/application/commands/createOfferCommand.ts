import { createId } from "@paralleldrive/cuid2";
import { and, eq, isNull, sql } from "drizzle-orm";

import type { AppDeps } from "../../../../compose/deps.js";
import { offers } from "../../../../infra/database/schema.runtime.js";
import { runTransaction } from "../../../../infra/database/transaction.js";
import { toCents } from "../../../../shared/money.js";
import { RECEIVABLE_STATUS } from "../../../receivable/domain/transitions.js";
import {
  computeOfferStructureFromSpread,
  mapRiskScoreToLevel,
} from "../../domain/economics.js";
import { OFFER_ERROR_CODES, OfferError } from "../../domain/errors.js";
import { assertOfferTransition, OFFER_STATUS } from "../../domain/transitions.js";
import {
  appendOfferStatusHistory,
  enqueueReceivableSyncInTx,
  isOfferUniqueViolation,
  loadReceivableForOfferOrThrow,
  mapOfferRow,
  type OfferCommandResponse,
} from "../offerHelpers.js";

export type CreateOfferInput = {
  actorId: string;
  actorRole: string;
  receivableId: string;
  quotaPriceReais: number;
  minRetailFundingReais: number;
  fundingDeadlineAt: Date;
  platformSpreadBps: number;
  fidcReturnBps?: number;
  idempotencyKey?: string;
};

export async function executeCreateOffer(
  deps: AppDeps,
  input: CreateOfferInput,
): Promise<OfferCommandResponse> {
  // 1. Idempotency key replay check
  if (input.idempotencyKey) {
    const [existing] = await deps.db
      .select()
      .from(offers)
      .where(and(eq(offers.idempotencyKey, input.idempotencyKey), isNull(offers.deletedAt)))
      .limit(1);
    if (existing) {
      return {
        idempotentReplay: true,
        message:
          "Oferta já criada anteriormente para esta idempotencyKey; retornando estado atual salvo.",
        offer: mapOfferRow(existing),
      };
    }
  }

  assertOfferTransition(null, OFFER_STATUS.CREATED, {
    kind: "user",
    role: input.actorRole,
  });

  const now = new Date();
  if (
    !(input.fundingDeadlineAt instanceof Date) ||
    Number.isNaN(input.fundingDeadlineAt.getTime()) ||
    input.fundingDeadlineAt.getTime() <= now.getTime()
  ) {
    throw new OfferError(OFFER_ERROR_CODES.INVALID_FUNDING_DEADLINE);
  }

  const receivable = await loadReceivableForOfferOrThrow(deps, input.receivableId);
  if (receivable.status !== RECEIVABLE_STATUS.CONFIRMED) {
    if (receivable.status === RECEIVABLE_STATUS.IN_OFFERING) {
      throw new OfferError(OFFER_ERROR_CODES.ACTIVE_OFFER_ALREADY_EXISTS);
    }
    throw new OfferError(OFFER_ERROR_CODES.RECEIVABLE_NOT_CONFIRMED);
  }

  if (receivable.approvedDiscountBps == null || receivable.netSellerValueCents == null) {
    throw new OfferError(OFFER_ERROR_CODES.INVALID_OFFER_ECONOMICS);
  }

  const faceValueCents = Number.parseInt(receivable.value, 10);
  const targetFundingCents = receivable.netSellerValueCents;
  const quotaPriceCents = toCents(input.quotaPriceReais);
  const minRetailFundingCents = toCents(input.minRetailFundingReais);

  const structure = computeOfferStructureFromSpread({
    faceValueCents,
    targetFundingCents,
    minRetailFundingCents,
    quotaPriceCents,
    totalDiscountBps: receivable.approvedDiscountBps,
    platformSpreadBps: input.platformSpreadBps,
    fidcReturnBps: input.fidcReturnBps,
  });

  const [agg] = await deps.db
    .select({ maxAttempt: sql<number | null>`max(${offers.attemptNumber})` })
    .from(offers)
    .where(and(eq(offers.receivableId, receivable.id), isNull(offers.deletedAt)));
  const attemptNumber = Number(agg?.maxAttempt ?? 0) + 1;

  const offerId = createId();
  const riskLevel = mapRiskScoreToLevel(receivable.aiRiskScore);
  const statusHistory = appendOfferStatusHistory(null, {
    from: null,
    to: OFFER_STATUS.CREATED,
    actorKind: "user",
    actorId: input.actorId,
    actorRole: input.actorRole,
    timestamp: now.toISOString(),
    metadata: {
      attemptNumber,
      platformSpreadBps: structure.platformSpreadBps,
      investorReturnBps: structure.investorReturnBps,
      fidcReturnBps: structure.fidcReturnBps,
    },
  });

  try {
    await runTransaction(deps.db, deps.config.DATABASE_URL, (tx, exec) => {
      exec(
        tx.insert(offers).values({
          id: offerId,
          receivableId: receivable.id,
          attemptNumber,
          idempotencyKey: input.idempotencyKey ?? null,
          createdByAccountId: input.actorId,
          faceValueCents,
          targetFundingCents,
          minRetailFundingCents,
          quotaPriceCents,
          totalQuotas: structure.totalQuotas,
          fundedCents: 0,
          fidcBackfillCents: 0,
          totalDiscountBps: receivable.approvedDiscountBps!,
          investorReturnBps: structure.investorReturnBps,
          fidcReturnBps: structure.fidcReturnBps,
          platformSpreadBps: structure.platformSpreadBps,
          riskScoreSnapshot: receivable.aiRiskScore ?? null,
          riskLevel,
          fundingStartsAt: null,
          fundingDeadlineAt: input.fundingDeadlineAt,
          closedAt: null,
          status: OFFER_STATUS.CREATED,
          statusHistory,
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
        }),
      );

      enqueueReceivableSyncInTx(tx, exec, {
        receivable,
        toStatus: RECEIVABLE_STATUS.IN_OFFERING,
        now,
        metadata: { offerId, attemptNumber },
      });
    });
  } catch (error) {
    const violation = isOfferUniqueViolation(error);
    if (violation === "idempotency_key" && input.idempotencyKey) {
      const [existing] = await deps.db
        .select()
        .from(offers)
        .where(and(eq(offers.idempotencyKey, input.idempotencyKey), isNull(offers.deletedAt)))
        .limit(1);
      if (existing) {
        return {
          idempotentReplay: true,
          message:
            "Oferta já criada anteriormente para esta idempotencyKey; retornando estado atual salvo.",
          offer: mapOfferRow(existing),
        };
      }
    }
    if (violation === "active_offer") {
      throw new OfferError(OFFER_ERROR_CODES.ACTIVE_OFFER_ALREADY_EXISTS);
    }
    if (violation === "attempt_number") {
      throw new OfferError(OFFER_ERROR_CODES.DUPLICATE_ATTEMPT_NUMBER);
    }
    throw error;
  }

  const [created] = await deps.db.select().from(offers).where(eq(offers.id, offerId)).limit(1);
  return {
    idempotentReplay: false,
    offer: mapOfferRow(created!),
  };
}

