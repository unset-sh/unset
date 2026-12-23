import { describe, expect, test } from "bun:test";
import { internalApi } from "../../../app.ts";
import { testDeps } from "../../../app-tests/test-deps/index.ts";
import { get } from "../../../app-tests/test-deps/requests.ts";

describe("GET /official-accounts", () => {
  test("lists the official DIDs to anyone, and none when unset", async () => {
    const official = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
    const listed = await get(internalApi(testDeps({ officialAccounts: [official] })), "/official-accounts");
    expect([listed.status, await listed.json()]).toEqual([200, { data: [official] }]);
    expect(await (await get(internalApi(testDeps({})), "/official-accounts")).json()).toEqual({ data: [] });
  });
});
