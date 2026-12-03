// The declaration `bun scripts/app-types.ts` emits: the internal API's type, for Eden Treaty in web. The
// function is never called; it gives tsc a return type to write out in full, so the emitted file names no backend
// module and imports only `elysia`. The app's macros (server/authz.ts) are left out:
// they name backend types, and Eden needs only the routes and their errors.
import type { DefaultMetadata, DefaultSingleton, Elysia } from "elysia";
import { internalApi } from "../src/server/internal-api.ts";

/* eslint-disable @typescript-eslint/no-unused-vars -- only their return types are used, by the emitter. */
function routes() {
  return internalApi(undefined as never)["~Routes"];
}
function errors() {
  return internalApi(undefined as never)["~Definitions"];
}
/* eslint-enable @typescript-eslint/no-unused-vars */

/** The internal API: its routes, their request schemas and every response by status. */
export type App = Elysia<
  "",
  "local",
  DefaultSingleton,
  ReturnType<typeof errors>,
  DefaultMetadata,
  ReturnType<typeof routes>
>;
