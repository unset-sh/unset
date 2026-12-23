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
const FORM = "sh.unset.community.joinForm";
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const identity = { signServiceJwt: async () => "unset-jwt" } as unknown as ServiceIdentity;
const RECORD = { $type: FORM, rules: [{ title: "Be kind" }], questions: ["Why join?"] };

/** The host's index of the Public space: `stored` is its join form, null a space never made. */
const index =
  (stored: unknown, seen: string[] = []) =>
  async (input: string | URL | Request, init?: RequestInit) => {
    seen.push(new Headers(init?.headers).get("authorization") ?? "");
    if (stored === null) return Response.json({ error: "NotFound" }, { status: 400 });
    const url = new URL(input instanceof Request ? input.url : input);
    const records =
      url.searchParams.get("collection") === FORM && stored !== undefined
        ? [{ uri: `${SPACE}/${GROUP}/${FORM}/self`, repo: GROUP, cid: CID, value: stored }]
        : [];
    return Response.json({ records });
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
    const seen: string[] = [];
    expect(await forms(index(RECORD, seen)).read(GROUP)).toEqual({
      ok: true,
      value: { rules: [{ title: "Be kind" }], questions: ["Why join?"] },
    });
    expect(seen).toEqual(["Bearer unset-jwt"]);
    expect(await forms(index(undefined)).read(GROUP)).toEqual({ ok: true, value: { rules: [], questions: [] } });
    expect(await forms(index(null)).read(GROUP)).toEqual({ ok: true, value: { rules: [], questions: [] } });
  });

  test("an admin's save puts the record in the Public space as the group", async () => {
    const { asGroup, calls } = host();
    expect(await forms(index(undefined), asGroup).write(ME, GROUP, RECORD)).toEqual({ ok: true, value: null });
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

  test("a Public space made before join forms gains the form's writes and nothing else, then the save is tried again", async () => {
    const current = tabPolicy(GROUP, "public");
    const permissions = current.grants[0]?.permissions?.map((edits) => edits.replace(`&collection=${FORM}`, ""));
    // Its admins have closed it to visitors since.
    const policy = { ...current, publicRead: false, grants: [{ ...current.grants[0], permissions }] };
    const { asGroup, calls } = host((token, nsid) => {
      if (nsid.startsWith("com.atproto.space.getSpace")) return Response.json({ space: SPACE, policy });
      return token === 1 && nsid === "com.atproto.space.putRecord"
        ? Response.json({ error: "InsufficientScope" }, { status: 403 })
        : Response.json({});
    });
    expect(await forms(index(undefined), asGroup).write(ME, GROUP, RECORD)).toEqual({ ok: true, value: null });
    expect(calls.map(([token, nsid]) => [token, nsid])).toEqual([
      [1, "com.atproto.space.putRecord"],
      [1, `com.atproto.space.getSpace?space=${encodeURIComponent(SPACE)}`],
      [1, "com.atproto.space.updateSpace"],
      [2, "com.atproto.space.putRecord"],
    ]);
    expect(calls[2]?.[2]).toEqual({ space: SPACE, policy: { ...current, publicRead: false } });
  });

  test("a member whose roles may not write there, or change the space, is forbidden", async () => {
    expect(
      await forms(index(undefined), async () => ({ ok: false, failure: "forbidden" })).write(ME, GROUP, RECORD),
    ).toEqual({
      ok: false,
      failure: "forbidden",
    });
    const { asGroup, calls } = host(() => Response.json({ error: "NotAuthorized" }, { status: 403 }));
    expect(await forms(index(undefined), asGroup).write(ME, GROUP, RECORD)).toEqual({
      ok: false,
      failure: "forbidden",
    });
    expect(calls.map(([, nsid]) => nsid)).toEqual([
      "com.atproto.space.putRecord",
      `com.atproto.space.getSpace?space=${encodeURIComponent(SPACE)}`,
    ]);
    const down = host(() => Response.json({}, { status: 503 }));
    expect(await forms(index(undefined), down.asGroup).write(ME, GROUP, RECORD)).toEqual({
      ok: false,
      failure: "host_unreachable",
    });
  });
});
