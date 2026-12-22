// The internal API's routes as a type, for Eden Treaty in web. `bun run generate` compiles this file to
// dist/scripts/app-type.d.ts, which the package exports as `@unset-sh/api/app`. The function is never called: its
// inferred return type makes tsc write every route out in full, so the declaration imports nothing.
import { internalApi } from "../src/server/http/internal-api.ts";

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- only its return type is used, by the emitter.
function routes() {
  return internalApi(undefined as never)["~Routes"];
}

/** Every route: its request schemas and every response by status. The caller puts it in its own `Elysia` type. */
export type Routes = ReturnType<typeof routes>;
