import { expect, test } from "bun:test";
import type { OAuthClient } from "@atproto/oauth-client";
import { type Did, parseDid } from "../../../domains/identity/index.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import { createActAsGroup } from "./as-group.ts";

const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;

test("a member whose grant lacks getGroupAuth stops before the host is asked", async () => {
  const asked: string[] = [];
  const asGroup = createActAsGroup({
    url: new URL("https://groups.unset.test"),
    did: "did:web:groups.unset.test",
    client: {} as OAuthClient,
    pdsCall: (async () => ({ kind: "scope_missing" })) as PdsCall,
    fetch: async (input) => {
      asked.push(String(input));
      return new Response(null, { status: 500 });
    },
  });
  expect(await asGroup(ME, GROUP, `at:space/${GROUP}/sh.unset.community/public`)).toEqual({
    ok: false,
    failure: "scope_missing",
  });
  expect(asked).toEqual([]);
});
