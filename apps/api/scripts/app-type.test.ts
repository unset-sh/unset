// The internal API's published type (dist/scripts/app-type.d.ts, written by `bun run generate`), used the way web uses
// it: Eden Treaty over the declaration, never the source. The calls run against the real routes with test ports, so a type that
// stopped matching what the routes answer fails here, in types (`bun run typecheck`) or in values (`bun test`).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { treaty } from "@elysia/eden";
import type { DefaultMetadata, DefaultSingleton, Elysia } from "elysia";
import type { Routes } from "../dist/scripts/app-type.d.ts";
import { type Did, parseDid } from "../src/domains/identity/index.ts";
import { internalApi } from "../src/server/http/internal-api.ts";
import { testDeps } from "../src/server/http/test-deps/index.ts";

const DID = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const TOKEN = "session-token";

type App = Elysia<"", "local", DefaultSingleton, Elysia["~Definitions"], DefaultMetadata, Routes>;

/** A fetch that the routes answer in-process. */
const inProcess = (app: { handle: (request: Request) => Promise<Response> }) =>
  ((input: string | URL | Request, init?: RequestInit) =>
    app.handle(input instanceof Request ? input : new Request(String(input), init ?? {}))) as typeof fetch;

/** Eden over the declared type, answered in-process by the routes. */
function client() {
  const app = internalApi(
    testDeps({
      sessions: {
        current: async (headers) =>
          headers.get("authorization") === `Bearer ${TOKEN}` ? { did: DID, expiresAt: new Date() } : null,
      },
      profiles: {
        get: async (did) => ({ ok: true, profile: { did, cid: "cid", handle: "alice.example.com" } }),
        edit: async (did, { displayName }) =>
          displayName === "taken"
            ? { ok: false, reason: "conflict" }
            : { ok: true, profile: { did, cid: "cid", ...(displayName === undefined ? {} : { displayName }) } },
      },
      authorizer: { may: async () => "allow" },
    }),
  );
  return treaty<App>("http://backend", { fetcher: inProcess(app), headers: { authorization: `Bearer ${TOKEN}` } });
}

type IsAny<T> = 0 extends 1 & T ? true : false;

describe("the declaration", () => {
  const text = readFileSync(new URL("../dist/scripts/app-type.d.ts", import.meta.url), "utf8");

  test("imports nothing, so web needs none of the API's modules or packages to read it", () => {
    expect(text).toContain("export type Routes");
    expect(text).not.toMatch(/\bimport\b|\bfrom\s+"/);
  });

  test("holds no any, which would let a wrong call compile", () => {
    expect(text).not.toMatch(/\bany\b/);
  });
});

describe("Eden over the declaration", () => {
  test("GET /me/profile is typed, with no any", async () => {
    const result = await client().me.profile.get();
    const notAny: IsAny<typeof result.data> = false;
    expect(notAny).toBe(false);
    if (result.error) throw new Error(`unexpected ${result.error.status}`);
    const profile: { did: string; cid: string; handle?: string; displayName?: string } = result.data;
    expect(profile).toEqual({ did: DID, cid: "cid", handle: "alice.example.com" });
  });

  test("a refusal comes back as its status and problem code", async () => {
    const result = await client().me.profile.patch({ displayName: "taken", cid: "" });
    expect(result.data).toBeNull();
    if (result.error?.status !== 409) throw new Error("expected 409");
    const code: "conflict" = result.error.value.code;
    expect(code).toBe("conflict");
  });

  test("no session is 401 no_session", async () => {
    const app = treaty<App>("http://backend", {
      fetcher: inProcess(internalApi(testDeps({ sessions: { current: async () => null } }))),
    });
    const result = await app.me.profile.get();
    if (result.error?.status !== 401) throw new Error("expected 401");
    expect(result.error.value.code).toBe("no_session");
  });

  test("an invalid session path id is a typed 422 refusal", async () => {
    const result = await client()
      .me.sessions({ id: "x".repeat(65) })
      .delete();
    if (result.error?.status !== 422) throw new Error("expected 422");
    const code: "invalid_request" = result.error.value.code;
    expect(code).toBe("invalid_request");
  });

  test("an invalid passkey path id is a typed 422 refusal", async () => {
    const result = await client()
      .me.passkeys({ id: "x".repeat(65) })
      .delete();
    if (result.error?.status !== 422) throw new Error("expected 422");
    const code: "invalid_request" = result.error.value.code;
    expect(code).toBe("invalid_request");
  });

  test("a request body the route does not take is a type error", async () => {
    // @ts-expect-error displayTitle is not a field of PATCH /me/profile
    const call = () => client().me.profile.patch({ displayTitle: "x", cid: "" });
    expect(typeof call).toBe("function");
  });
});
