import { describe, expect, test } from "bun:test";
import { createLogger } from "./shared/log/index.ts";
import { routeAuthz } from "./shared/http/route-guards.ts";
import { internalApi } from "./app.ts";
import { createServer } from "./serve.ts";
import { testDeps } from "./app-tests/test-deps/index.ts";

type Schema = {
  const?: unknown;
  enum?: readonly unknown[];
  anyOf?: readonly Schema[];
  oneOf?: readonly Schema[];
  properties?: Record<string, Schema | undefined>;
};

/** Problem `code` values a response schema can carry, including a union of problem documents. */
function codesIn(schema: Schema | undefined): string[] {
  if (schema === undefined) return [];
  const codes = [
    ...codesIn(schema.properties?.code),
    ...(schema.anyOf ?? []).flatMap(codesIn),
    ...(schema.oneOf ?? []).flatMap(codesIn),
  ];
  if (Array.isArray(schema.enum)) {
    for (const code of schema.enum) if (typeof code === "string") codes.push(code);
  }
  if (typeof schema.const === "string") codes.push(schema.const);
  return codes;
}

/** Whether `schema` is a problem document for `status`, or a union of them. */
function declaresStatus(schema: Schema | undefined, status: number): boolean {
  if (schema === undefined) return false;
  if (schema.properties?.status?.const === status) return true;
  return [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])].some((branch) => declaresStatus(branch, status));
}

type Operation = { responses: Record<string, { content?: Record<string, { schema: Schema }> }> };
type Document = { openapi: string; info: { title: string }; paths: Record<string, Record<string, Operation>> };

function server() {
  const log = createLogger({ service: "test", commit: "a".repeat(40), env: "test", write: () => {} });
  // All operations throw if called: documenting a route must not call its services.
  return createServer(testDeps(), log);
}

async function document(app = server()): Promise<Document> {
  const response = await app.handle(new Request("http://backend/openapi/json"));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("application/json");
  return (await response.json()) as Document;
}

describe("live OpenAPI documentation", () => {
  test("serves the official documentation page with a pinned Scalar bundle", async () => {
    const response = await server().handle(new Request("http://backend/openapi"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    expect(html).toContain("@scalar/api-reference@1.82.0/");
    expect(html).toContain("openapi/json");
    expect(html).not.toContain("@latest");
  });

  test("documents every product route and its responses without invoking the services", async () => {
    const spec = await document();
    expect(spec.openapi).toBe("3.1.2");
    expect(spec.info.title).toBe("Unset backend internal API");
    const routes = Object.entries(spec.paths).flatMap(([path, methods]) =>
      Object.entries(methods).map(([method, operation]) => {
        expect(Object.keys(operation.responses)).not.toHaveLength(0);
        return `${method.toUpperCase()} ${path}`;
      }),
    );
    const expected = Object.keys(routeAuthz(internalApi(testDeps()))).map((route) =>
      route.replace(/:([^/]+)/g, "{$1}"),
    );
    expect(routes.toSorted()).toEqual(expected.toSorted());
  });

  test("every route documents a malformed body as 400 invalid_request", async () => {
    const spec = await document();
    const operations = Object.values(spec.paths).flatMap((methods) => Object.values(methods));
    expect(operations.length).toBeGreaterThan(0);
    for (const operation of operations) {
      // A union of problem documents (PATCH /me/profile) is emitted under application/json; a single problem
      // document is application/problem+json. Either way the status and code are in the contract.
      const schemas = Object.values(operation.responses["400"]?.content ?? {}).map((media) => media.schema);
      expect(schemas.some((schema) => declaresStatus(schema, 400) && codesIn(schema).includes("invalid_request"))).toBe(
        true,
      );
    }
  });

  test("path validation refusals retain their problem content type and schema", async () => {
    const spec = await document();
    const withParams = Object.entries(spec.paths).filter(([path]) => path.includes("{"));
    expect(withParams.length).toBeGreaterThan(0);
    for (const [, methods] of withParams) {
      for (const operation of Object.values(methods)) {
        expect(operation.responses["422"]).toMatchObject({
          content: {
            "application/problem+json": {
              schema: { properties: { status: { const: 422 }, code: { enum: ["invalid_request"] } } },
            },
          },
        });
        expect(operation.responses["422"]?.content).not.toHaveProperty("application/json");
      }
    }
  });

  test("keeps successful JSON and the readiness status document unchanged", async () => {
    const spec = await document();
    expect(Object.keys(spec.paths["/me/profile"]?.get?.responses["200"]?.content ?? {})).toEqual(["application/json"]);
    expect(Object.keys(spec.paths["/health"]?.get?.responses["503"]?.content ?? {})).toEqual(["application/json"]);
    expect(Object.keys(spec.paths["/me/profile"]?.get?.responses["401"]?.content ?? {})).toEqual([
      "application/problem+json",
    ]);
  });

  test("repeated requests return the same complete document", async () => {
    const app = server();
    expect(await document(app)).toEqual(await document(app));
  });
});
