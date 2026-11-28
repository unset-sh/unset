// Elysia's official documentation routes, on the same internal listener as the API.
// https://next.elysiajs.com/patterns/openapi (Elysia 2.0.0-rc.6, @elysia/openapi 2.0.0-rc.1).
import { openapi } from "@elysia/openapi";
import type { AnyElysia } from "elysia";
import { PROBLEM_CONTENT_TYPE } from "./problem.ts";

type Content = Record<string, { schema?: { properties?: Record<string, unknown> } }>;
type Document = { paths: Record<string, Record<string, { responses?: Record<string, { content?: Content }> }>> };

/**
 * The pinned plugin's toResponseContent labels every object application/json, and its generated responses override
 * detail.responses. Preserve the former export's correction until upstream supports response media types:
 * @elysia/openapi 2.0.0-rc.1 dist/openapi.mjs: toResponseContent and toOpenAPISchema.
 * This changes documentation only; the route schemas and HTTP responses remain authoritative.
 */
function labelProblems(document: Document) {
  for (const operations of Object.values(document.paths)) {
    for (const operation of Object.values(operations)) {
      for (const response of Object.values(operation.responses ?? {})) {
        const json = response.content?.["application/json"];
        const properties = json?.schema?.properties;
        if (response.content && json && properties && "type" in properties && "code" in properties) {
          response.content = { [PROBLEM_CONTENT_TYPE]: json };
        }
      }
    }
  }
}

export function apiDocumentation() {
  // The v2 plugin captures the host passed to its function; register on the complete server, not a nested instance.
  return <const App extends AnyElysia>(app: App) =>
    app
      .onAfterHandle(({ path, responseValue }) => {
        if (path === "/openapi/json") labelProblems(responseValue as Document);
      })
      .use(
        openapi({
          openapiVersion: "3.1.2",
          documentation: {
            info: {
              title: "Unset backend internal API",
              version: "0.0.0",
              description: "Called only by web's server over the private network. Not a public API.",
            },
          },
          // Pin the plugin's default Scalar UI instead of loading latest.
          scalar: { version: "1.82.0", withDefaultFonts: false },
        }),
      );
}
