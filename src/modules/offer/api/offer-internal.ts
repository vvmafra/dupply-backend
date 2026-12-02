import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";

import type { AppDeps } from "../../../compose/deps.js";
import { executeCloseOffer } from "../application/commands/closeOfferCommand.js";
import { executeConfirmFidcBackfill } from "../application/commands/confirmFidcBackfillCommand.js";
import { executeConfirmOfferOpen } from "../application/commands/confirmOfferOpenCommand.js";
import { executeSettleOffer } from "../application/commands/settleOfferCommand.js";
import { handleOfferRouteError } from "./offers.js";

const idParamsSchema = z.object({ id: z.string().min(1) });

const confirmOnchainBodySchema = z.object({
  onchainTradeBillId: z.string().min(1),
  onchainTxHash: z.string().min(1).optional(),
  tradeBillChainRecordId: z.string().min(1).optional(),
});

const closeBodySchema = z
  .object({
    reason: z.string().min(1).optional(),
  })
  .nullish();

const confirmFidcBodySchema = z
  .object({
    externalTxId: z.string().min(1).optional(),
  })
  .nullish();

const settleBodySchema = z.object({
  outcome: z.enum(["settled", "settled_by_coobligation"]).default("settled"),
});

/**
 * Internal Offer worker / cron / Soroban callback routes — protected by **Dupply API key**.
 */
export async function registerOfferInternalRoutes(
  app: FastifyInstance,
  deps: AppDeps,
): Promise<void> {
  const api = app.withTypeProvider<ZodTypeProvider>();

  api.post(
    "/v1/internal/offers/:id/confirm-onchain",
    {
      schema: {
        tags: ["Internal"],
        summary: "Confirm on-chain issuance and open offer for fundraising (worker)",
        hide: true,
        params: idParamsSchema,
        body: confirmOnchainBodySchema,
        security: [{ dupplyApiKey: [] }],
      },
    },
    async (request, reply) => {
      try {
        return await executeConfirmOfferOpen(deps, {
          offerId: request.params.id,
          onchainTradeBillId: request.body.onchainTradeBillId,
          onchainTxHash: request.body.onchainTxHash,
          tradeBillChainRecordId: request.body.tradeBillChainRecordId,
        });
      } catch (e) {
        return handleOfferRouteError(reply, e);
      }
    },
  );

  api.post(
    "/v1/internal/offers/:id/close",
    {
      schema: {
        tags: ["Internal"],
        summary: "Close offer at D-x cutoff via system worker",
        hide: true,
        params: idParamsSchema,
        body: closeBodySchema,
        security: [{ dupplyApiKey: [] }],
      },
    },
    async (request, reply) => {
      try {
        return await executeCloseOffer(deps, {
          offerId: request.params.id,
          actor: { kind: "system" },
          reason: request.body?.reason,
        });
      } catch (e) {
        return handleOfferRouteError(reply, e);
      }
    },
  );

  api.post(
    "/v1/internal/offers/:id/confirm-fidc-backfill",
    {
      schema: {
        tags: ["Internal"],
        summary: "Confirm FIDC backfill allocation and fund offer (worker)",
        hide: true,
        params: idParamsSchema,
        body: confirmFidcBodySchema,
        security: [{ dupplyApiKey: [] }],
      },
    },
    async (request, reply) => {
      try {
        return await executeConfirmFidcBackfill(deps, {
          offerId: request.params.id,
          externalTxId: request.body?.externalTxId,
        });
      } catch (e) {
        return handleOfferRouteError(reply, e);
      }
    },
  );

  api.post(
    "/v1/internal/offers/:id/settle",
    {
      schema: {
        tags: ["Internal"],
        summary: "Settle funded offer and compute Jeito A distribution (worker)",
        hide: true,
        params: idParamsSchema,
        body: settleBodySchema,
        security: [{ dupplyApiKey: [] }],
      },
    },
    async (request, reply) => {
      try {
        return await executeSettleOffer(deps, {
          offerId: request.params.id,
          outcome: request.body.outcome,
        });
      } catch (e) {
        return handleOfferRouteError(reply, e);
      }
    },
  );
}
