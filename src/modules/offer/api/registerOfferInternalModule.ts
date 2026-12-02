import type { FastifyInstance } from "fastify";

import type { AppDeps } from "../../../compose/deps.js";
import { registerOfferInternalRoutes } from "./offer-internal.js";

export async function registerOfferInternalModule(
  app: FastifyInstance,
  deps: AppDeps,
): Promise<void> {
  await registerOfferInternalRoutes(app, deps);
}

