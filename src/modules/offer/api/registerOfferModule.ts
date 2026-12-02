import type { FastifyInstance } from "fastify";

import type { AppDeps } from "../../../compose/deps.js";
import { registerOfferRoutes } from "./offers.js";

export async function registerOfferModule(
  app: FastifyInstance,
  deps: AppDeps,
): Promise<void> {
  await registerOfferRoutes(app, deps);
}

