// OpenFGA, which decides every `may()`, shared as `openfga`. The seed is the store and model it asks, so an app that
// uses two (a test against a second model) keeps both.
import { Elysia } from "elysia";
import type { BackendConfig } from "../../config.ts";
import type { Logger } from "../../shared/log/index.ts";
import { createOpenFgaAuthz } from "./index.ts";

type OpenFgaConfig = Pick<
  BackendConfig,
  "OPENFGA_URL" | "OPENFGA_STORE_ID" | "OPENFGA_MODEL_ID" | "OPENFGA_KEY" | "OPENFGA_TIMEOUT_MS"
>;

export function createAuthz(config: OpenFgaConfig, log: Logger) {
  return createOpenFgaAuthz({
    url: config.OPENFGA_URL,
    storeId: config.OPENFGA_STORE_ID,
    modelId: config.OPENFGA_MODEL_ID,
    key: config.OPENFGA_KEY,
    timeoutMs: config.OPENFGA_TIMEOUT_MS,
    log,
  });
}

export type Authz = ReturnType<typeof createAuthz>;

export type AuthzSeed = { readonly url: string; readonly storeId: string; readonly modelId: string };

export const authzSeed = (config: OpenFgaConfig): AuthzSeed => ({
  url: config.OPENFGA_URL,
  storeId: config.OPENFGA_STORE_ID,
  modelId: config.OPENFGA_MODEL_ID,
});

export const openfga = (authz: Authz, seed: AuthzSeed) =>
  new Elysia({ name: "libs.openfga", seed }).decorate("openfga", authz);
