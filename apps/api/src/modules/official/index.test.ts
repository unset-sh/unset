import { describe, expect, test } from "bun:test";
import { internalApi } from "../../server/http/internal-api.ts";
import { testDeps } from "../../server/http/test-deps/index.ts";
import { get } from "../../server/http/test-deps/requests.ts";

describe("GET /official-accounts", () => {
  test("lists the official DIDs to anyone, and none when unset", async () => {
    const official = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
    const listed = await get(internalApi(testDeps({ officialAccounts: [official] })), "/official-accounts");
    expect([listed.status, await listed.json()]).toEqual([200, { data: [official] }]);
    expect(await (await get(internalApi(testDeps({})), "/official-accounts")).json()).toEqual({ data: [] });
  });
});
