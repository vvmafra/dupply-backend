import type { FastifyInstance, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";

import type { AppDeps } from "../../../compose/deps.js";
import { OFFER_STATUSES } from "../../../infra/database/schema.runtime.js";
import { requireRoles } from "../../../plugins/require-roles.js";
import type { AccountRole } from "../../account/domain/types.js";
import { ReceivableTransitionError } from "../../receivable/domain/transitions.js";
import { executeCancelOffer } from "../application/commands/cancelOfferCommand.js";
import { executeCloseOffer } from "../application/commands/closeOfferCommand.js";
import { executeCreateOffer } from "../application/commands/createOfferCommand.js";
import { executeOpenOfferDirect } from "../application/commands/openOfferCommand.js";
import { executeSubmitOfferOnchain } from "../application/commands/submitOfferOnchainCommand.js";
import { executeGetOffer } from "../application/queries/getOfferQuery.js";
import { executeListOffers } from "../application/queries/listOffersQuery.js";
import {
  OFFER_ERROR_CODES,
  OfferError,
  type OfferErrorCode,
} from "../domain/errors.js";
import { OfferTransitionError } from "../domain/transitions.js";

const OFFER_ERROR_HTTP: Partial<Record<OfferErrorCode, number>> = {
  [OFFER_ERROR_CODES.NOT_FOUND]: 404,
  [OFFER_ERROR_CODES.RECEIVABLE_NOT_FOUND]: 404,
  [OFFER_ERROR_CODES.FORBIDDEN]: 403,
  [OFFER_ERROR_CODES.INVALID_OFFER_ECONOMICS]: 400,
  [OFFER_ERROR_CODES.INVALID_PLATFORM_SPREAD]: 400,
  [OFFER_ERROR_CODES.INVALID_QUOTA_CONFIGURATION]: 400,
  [OFFER_ERROR_CODES.INVALID_FUNDING_DEADLINE]: 400,
  [OFFER_ERROR_CODES.RECEIVABLE_NOT_CONFIRMED]: 409,
  [OFFER_ERROR_CODES.ACTIVE_OFFER_ALREADY_EXISTS]: 409,
  [OFFER_ERROR_CODES.DUPLICATE_ATTEMPT_NUMBER]: 409,
  [OFFER_ERROR_CODES.ONCHAIN_ID_CONFLICT]: 409,
  [OFFER_ERROR_CODES.SOFT_DELETED]: 409,
};

export function handleOfferRouteError(reply: FastifyReply, error: unknown): unknown {
  if (error instanceof OfferTransitionError || error instanceof ReceivableTransitionError) {
    return reply.code(409).send({ error: error.message });
  }
  if (error instanceof OfferError) {
    const status = OFFER_ERROR_HTTP[error.code] ?? 400;
    return reply.code(status).send({ error: error.code });
  }
  throw error;
}

const idParamsSchema = z.object({ id: z.string().min(1) });

const listQuerySchema = z.object({
  status: z.enum(OFFER_STATUSES).optional(),
  receivableId: z.string().min(1).optional(),
});

const createOfferBodySchema = z.object({
  receivableId: z.string().min(1),
  quotaPrice: z.number().positive().multipleOf(0.01),
  minRetailFunding: z.number().nonnegative().multipleOf(0.01),
  fundingDeadlineAt: z.string().datetime(),
  platformSpreadBps: z.number().int().min(0).max(9999),
  fidcReturnBps: z.number().int().min(0).max(9999).optional(),
  idempotencyKey: z.string().min(1).optional(),
});

const submitOnchainBodySchema = z
  .object({
    tradeBillChainRecordId: z.string().min(1).optional(),
    onchainTxHash: z.string().min(1).optional(),
  })
  .nullish();

const openOfferBodySchema = z
  .object({
    onchainTradeBillId: z.string().min(1).optional(),
    onchainTxHash: z.string().min(1).optional(),
    tradeBillChainRecordId: z.string().min(1).optional(),
  })
  .nullish();

const reasonBodySchema = z
  .object({
    reason: z.string().min(1).optional(),
  })
  .nullish();

export async function registerOfferRoutes(
  app: FastifyInstance,
  deps: AppDeps,
): Promise<void> {
  const api = app.withTypeProvider<ZodTypeProvider>();

  api.post(
    "/v1/offers",
    {
      preHandler: requireRoles("admin"),
      schema: {
        tags: ["Offers"],
        summary: "Create offer from confirmed receivable (admin)",
        body: createOfferBodySchema,
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      try {
        const result = await executeCreateOffer(deps, {
          actorId: auth.sub,
          actorRole: auth.role,
          receivableId: request.body.receivableId,
          quotaPriceReais: request.body.quotaPrice,
          minRetailFundingReais: request.body.minRetailFunding,
          fundingDeadlineAt: new Date(request.body.fundingDeadlineAt),
          platformSpreadBps: request.body.platformSpreadBps,
          fidcReturnBps: request.body.fidcReturnBps,
          idempotencyKey: request.body.idempotencyKey,
        });
        return reply.code(result.idempotentReplay ? 200 : 201).send(result);
      } catch (e) {
        return handleOfferRouteError(reply, e);
      }
    },
  );

  api.get(
    "/v1/offers",
    {
      schema: {
        tags: ["Offers"],
        summary: "List offers scoped by caller role",
        querystring: listQuerySchema,
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      if (!request.auth) return reply.code(401).send({ error: "unauthorized" });
      try {
        const rows = await executeListOffers(deps, {
          actor: {
            profileId: request.auth.profileId,
            role: request.auth.role as AccountRole,
          },
          status: request.query.status,
          receivableId: request.query.receivableId,
        });
        return { offers: rows };
      } catch (e) {
        return handleOfferRouteError(reply, e);
      }
    },
  );

  api.get(
    "/v1/offers/:id",
    {
      schema: {
        tags: ["Offers"],
        summary: "Get offer details scoped by caller role",
        params: idParamsSchema,
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      if (!request.auth) return reply.code(401).send({ error: "unauthorized" });
      try {
        const offer = await executeGetOffer(deps, {
          offerId: request.params.id,
          actor: {
            profileId: request.auth.profileId,
            role: request.auth.role as AccountRole,
          },
        });
        return { offer };
      } catch (e) {
        return handleOfferRouteError(reply, e);
      }
    },
  );

  api.post(
    "/v1/offers/:id/submit-onchain",
    {
      preHandler: requireRoles("admin"),
      schema: {
        tags: ["Offers"],
        summary: "Submit offer for Soroban issuance (created -> pending_onchain)",
        params: idParamsSchema,
        body: submitOnchainBodySchema,
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      try {
        return await executeSubmitOfferOnchain(deps, {
          offerId: request.params.id,
          actorId: auth.sub,
          actorRole: auth.role,
          tradeBillChainRecordId: request.body?.tradeBillChainRecordId,
          onchainTxHash: request.body?.onchainTxHash,
        });
      } catch (e) {
        return handleOfferRouteError(reply, e);
      }
    },
  );

  api.post(
    "/v1/offers/:id/open",
    {
      preHandler: requireRoles("admin"),
      schema: {
        tags: ["Offers"],
        summary: "Direct admin open for fundraising (dev/demo or synchronous confirmation)",
        params: idParamsSchema,
        body: openOfferBodySchema,
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      try {
        return await executeOpenOfferDirect(deps, {
          offerId: request.params.id,
          actorId: auth.sub,
          actorRole: auth.role,
          onchainTradeBillId: request.body?.onchainTradeBillId,
          onchainTxHash: request.body?.onchainTxHash,
          tradeBillChainRecordId: request.body?.tradeBillChainRecordId,
        });
      } catch (e) {
        return handleOfferRouteError(reply, e);
      }
    },
  );

  api.post(
    "/v1/offers/:id/close",
    {
      preHandler: requireRoles("admin"),
      schema: {
        tags: ["Offers"],
        summary: "Close offer applying hybrid retail/FIDC rules (admin)",
        params: idParamsSchema,
        body: reasonBodySchema,
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      try {
        return await executeCloseOffer(deps, {
          offerId: request.params.id,
          actor: { kind: "user", actorId: auth.sub, role: auth.role },
          reason: request.body?.reason,
        });
      } catch (e) {
        return handleOfferRouteError(reply, e);
      }
    },
  );

  api.post(
    "/v1/offers/:id/cancel",
    {
      preHandler: requireRoles("admin"),
      schema: {
        tags: ["Offers"],
        summary: "Cancel offer and rollback receivable to confirmed (admin)",
        params: idParamsSchema,
        body: reasonBodySchema,
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const auth = request.auth!;
      try {
        return await executeCancelOffer(deps, {
          offerId: request.params.id,
          actorId: auth.sub,
          actorRole: auth.role,
          reason: request.body?.reason,
        });
      } catch (e) {
        return handleOfferRouteError(reply, e);
      }
    },
  );
}
