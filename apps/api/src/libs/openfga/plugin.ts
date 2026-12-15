// OpenFGA, which decides every `may()`, shared as `openfga`. The seed is the store and model it asks, so an app that
// uses two (a test against a second model) keeps both.
import { Elysia } from "elysia";
import type { Authz, AuthzSeed } from "./create.ts";

export const openfga = (authz: Authz, seed: AuthzSeed) =>
  new Elysia({ name: "libs.openfga", seed }).decorate("openfga", authz);
