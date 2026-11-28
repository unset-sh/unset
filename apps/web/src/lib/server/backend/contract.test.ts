// Web reads the server's internal API type from the workspace (`@unset-sh/api/app`, the server's generated
// apps/api/internal/app.d.ts; org-0017, org-0020), so there is no copy to fall behind. The server's own check fails when that
// file no longer matches its routes, and web's type check fails when a route's problem codes change without
// backend/accounts.ts mapping them. What stays to check here: the type holds for one exact Elysia version, and web's
// tsconfig points the type's public Elysia imports at web's own copy (Eden's `treaty<App>` takes only an Elysia from the
// copy it was declared against, and Bun installs one per peer set), so both must be that version.
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const WEB = join(import.meta.dirname, "..", "..", "..", "..");
const SERVER = join(WEB, "..", "api");
const read = (file: string) => readFileSync(file, "utf8");
const json = <T>(file: string) => JSON.parse(read(file)) as T;
const version = (app: string) => json<{ version: string }>(join(app, "node_modules/elysia/package.json")).version;

describe("the server's internal API type", () => {
  const server = json<{ exports: Record<string, unknown> }>(join(SERVER, "package.json"));
  const types = read(join(SERVER, "internal/app.d.ts"));
  const generatedFor = /It holds for elysia (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?) exactly\./.exec(types)?.[1];

  test("the_server_exports_only_the_type_so_web_never_loads_its_code", () => {
    expect(server.exports).toEqual({ "./app": { types: "./internal/app.d.ts" } });
    expect(realpathSync(join(WEB, "node_modules/@unset-sh/api"))).toBe(realpathSync(SERVER));
  });

  test("web_and_the_server_install_exactly_the_elysia_the_type_was_generated_for", () => {
    expect(generatedFor).toBeDefined();
    expect(version(WEB)).toBe(generatedFor);
    expect(version(SERVER)).toBe(generatedFor);
  });

  test("web_resolves_the_type's_elysia_to_its_own_copy", () => {
    const tsconfig = json<{ compilerOptions: { paths: Record<string, string[]> } }>(join(WEB, "tsconfig.json"));
    expect(tsconfig.compilerOptions.paths).toEqual({
      elysia: ["./node_modules/elysia"],
      "elysia/types": ["./node_modules/elysia/dist/types.d.ts"],
    });
  });
});
