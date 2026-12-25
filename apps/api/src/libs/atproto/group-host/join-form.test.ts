import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../../shared/identity/index.ts";
import type { ServiceIdentity } from "../service-identity.ts";
import type { ActAsGroup } from "./as-group.ts";
import { createJoinForms } from "./join-form.ts";
import { tabPolicy } from "./tab-policy.ts";
import { tabSpace } from "./tabs.ts";

const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;
const SPACE = tabSpace(GROUP, "public");
const FORM = "sh.unset.atgrp.joinForm";
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const identity = { signServiceJwt: async () => "unset-jwt" } as unknown as ServiceIdentity;
const RECORD = { $type: FORM, rules: [{ title: "Be kind" }], questions: ["Why join?"] };

const AT = `${SPACE}/${GROUP}/${FORM}/self`;
const stored = (value: unknown, of: Record<string, unknown> = {}) => ({
  uri: AT,
  repo: GROUP,
  cid: CID,
  value,
  ...of,
});

/**
 * The host's index of the Public space, asked for one record by its URI: `answered` is what it gives, null for a space
 * never made (group-host 0.13.0 answers `NotFound` then, and an empty list for a record that is not there).
 */
const index =
  (answered: readonly object[] | null, seen: URL[] = [], auth: (string | null)[] = []) =>
  async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    seen.push(url);
    auth.push(new Headers(init?.headers).get("authorization"));
    if (answered === null) return Response.json({ error: "NotFound" }, { status: 400 });
    return Response.json({ records: answered });
  };

function host(answer: (token: number, nsid: string) => Response = () => Response.json({})) {
  const calls: [number, string, unknown][] = [];
  let tokens = 0;
  const asGroup: ActAsGroup = async (member, group, space) => {
    expect([member, group, space]).toEqual([ME, GROUP, SPACE]);
    const token = ++tokens;
    return {
      ok: true,
      value: {
        fetchHandler: async (path: string, init: RequestInit) => {
          const nsid = path.replace("/xrpc/", "");
          calls.push([token, nsid, init.body === undefined ? undefined : JSON.parse(init.body as string)]);
          return answer(token, nsid);
        },
      },
    };
  };
  return { asGroup, calls };
}

const forms = (fetch: ReturnType<typeof index>, asGroup: ActAsGroup = host().asGroup) =>
  createJoinForms({
    url: new URL("https://groups.unset.test"),
    did: "did:web:groups.unset.test",
    identity,
    asGroup,
    fetch,
  });

describe("a community's join form on the group host", () => {
  test("anyone reads it from the Public space, as unset; none at all is an empty form", async () => {
    const [seen, auth]: [URL[], (string | null)[]] = [[], []];
    expect(await forms(index([stored(RECORD)], seen, auth)).read(GROUP)).toEqual({
      ok: true,
      value: { rules: [{ title: "Be kind" }], questions: ["Why join?"] },
    });
    expect(auth).toEqual(["Bearer unset-jwt"]);
    const [asked] = seen;
    expect(asked?.pathname).toBe("/xrpc/org.atgrp.internal.listSpaceRecords");
    expect(Object.fromEntries(asked?.searchParams ?? [])).toEqual({
      group: GROUP,
      space: SPACE,
      uri: AT,
      limit: "100",
    });
    expect(await forms(index([])).read(GROUP)).toEqual({ ok: true, value: { rules: [], questions: [] } });
    expect(await forms(index(null)).read(GROUP)).toEqual({ ok: true, value: { rules: [], questions: [] } });
  });

  test("only the group's own form is read, and an answer that cannot be told is a failure, not an empty form", async () => {
    const others = [stored(RECORD, { repo: ME }), stored(RECORD, { uri: `${AT}2` })];
    expect(await forms(index(others)).read(GROUP)).toEqual({ ok: true, value: { rules: [], questions: [] } });
    const cases: [Response, string][] = [
      [Response.json({ error: "NotAuthorized" }, { status: 401 }), "forbidden"],
      [Response.json({}, { status: 503 }), "host_unreachable"],
      [Response.json({}), "failed"],
      [Response.json({ records: [{ uri: AT }] }), "failed"],
    ];
    for (const [response, failure] of cases) {
      const { asGroup, calls } = host();
      const down = forms(async () => response.clone(), asGroup);
      expect(await down.read(GROUP)).toEqual({ ok: false, failure } as never);
      expect(await down.write(ME, GROUP, RECORD)).toEqual({ ok: false, failure } as never);
      expect(calls).toEqual([]);
    }
  });

  test("a form under another name is not taken for one, even when the host lists it", async () => {
    const other = "sh.unset.community.joinForm";
    const value = { ...RECORD, $type: other };
    const listed = async () =>
      Response.json({ records: [{ uri: `${SPACE}/${GROUP}/${other}/self`, repo: GROUP, cid: CID, value }] });
    expect(await forms(listed).read(GROUP)).toEqual({ ok: true, value: { rules: [], questions: [] } });
  });

  test("an admin's save puts the record in the Public space as the group", async () => {
    const { asGroup, calls } = host();
    expect(await forms(index([]), asGroup).write(ME, GROUP, RECORD)).toEqual({ ok: true, value: null });
    expect(calls).toEqual([
      [1, "com.atproto.space.putRecord", { space: SPACE, repo: GROUP, collection: FORM, rkey: "self", record: RECORD }],
    ]);
  });

  test("with no Public space yet, the save makes it under the tabs' policy first", async () => {
    const { asGroup, calls } = host();
    expect(await forms(index(null), asGroup).write(ME, GROUP, RECORD)).toEqual({ ok: true, value: null });
    expect(calls.map(([token, nsid]) => [token, nsid])).toEqual([
      [1, "com.atproto.space.createSpace"],
      [2, "com.atproto.space.putRecord"],
    ]);
    expect(calls[0]?.[2]).toEqual({
      spaceType: "sh.unset.community",
      skey: "public",
      policy: tabPolicy(GROUP, "public"),
    });
  });

  test("a member whose roles may not write there is forbidden, and the policy is left alone", async () => {
    expect(await forms(index([]), async () => ({ ok: false, failure: "forbidden" })).write(ME, GROUP, RECORD)).toEqual({
      ok: false,
      failure: "forbidden",
    });
    const { asGroup, calls } = host(() => Response.json({ error: "NotAuthorized" }, { status: 403 }));
    expect(await forms(index([]), asGroup).write(ME, GROUP, RECORD)).toEqual({
      ok: false,
      failure: "forbidden",
    });
    expect(calls.map(([, nsid]) => nsid)).toEqual(["com.atproto.space.putRecord"]);
    const down = host(() => Response.json({}, { status: 503 }));
    expect(await forms(index([]), down.asGroup).write(ME, GROUP, RECORD)).toEqual({
      ok: false,
      failure: "host_unreachable",
    });
  });
});
