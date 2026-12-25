import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../../shared/identity/index.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import { sessionOver } from "../pds/test-session.ts";
import type { HostedGroups } from "./hosted.ts";
import { createGroupMembership } from "./membership.ts";

const HOST = "did:web:groups.unset.test";
const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;

type Asked = {
  method: string;
  verb: string;
  auth: string | null;
  query: URLSearchParams;
  body: unknown;
};

/** The host's viewerState of someone with no part in a group: its three required fields. */
const OUTSIDE = { member: false, roles: [], actions: [] };
const ASKER = parseDid("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") as Did;

function membership(
  host: (method: string, asked: Asked) => Response,
  auth: Awaited<ReturnType<PdsCall>> | undefined = undefined,
  asTheGroup: (path: string, body: unknown) => Response = () => Response.json({ results: [{}] }),
  {
    member: as = ME,
    stillHeld = true,
    hosted = async () => ({ ok: true, handle: "riders.c.unset.test" }),
  }: { member?: Did; stillHeld?: boolean; hosted?: HostedGroups } = {},
) {
  const asked: Asked[] = [];
  const wrote: { space: string; path: string; body: unknown }[] = [];
  const signed: { aud: string; lxm: string }[] = [];
  const pdsCall = (async (_ctx, did, op) => {
    expect(did).toBe(as);
    if (auth !== undefined) return auth;
    const agent = {
      com: {
        atproto: {
          server: {
            getServiceAuth: async (params: { aud: string; lxm: string }) => {
              signed.push(params);
              return { data: { token: `jwt-for-${params.lxm}` } };
            },
          },
        },
      },
    };
    return { kind: "ok", value: await op(agent as never, undefined as never) };
  }) as PdsCall;
  const port = createGroupMembership({
    url: new URL("https://groups.unset.test"),
    did: HOST,
    pdsCall,
    hosted,
    stillHeld: async () => stillHeld,
    asGroup: async (member, group, space) => {
      expect([member, group]).toEqual([as, GROUP]);
      return {
        ok: true,
        value: sessionOver(async ({ pathname: path }, init) => {
          const body = typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
          wrote.push({ space, path, body });
          return asTheGroup(path, body);
        }),
      };
    },
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const method = url.pathname.replace("/xrpc/", "");
      const call: Asked = {
        method,
        verb: init?.method ?? "GET",
        auth: new Headers(init?.headers).get("authorization"),
        query: url.searchParams,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      };
      asked.push(call);
      return host(method, call);
    },
  });
  return { port, asked, signed, wrote };
}

describe("a member's dealings with groups", () => {
  test("each call is signed by the member's PDS for that one method, to the host", async () => {
    const { port, asked, signed } = membership(() =>
      Response.json({
        groups: [{ did: GROUP, handle: "riders.c.unset.test", displayName: "Riders" }],
      }),
    );
    expect(await port.communitiesOf(ME)).toEqual({
      ok: true,
      value: { communities: [{ did: GROUP, handle: "riders.c.unset.test", displayName: "Riders" }], more: false },
    });
    expect(signed).toEqual([{ aud: HOST, lxm: "org.atgrp.internal.getActorGroups" }]);
    expect(asked[0]?.auth).toBe("Bearer jwt-for-org.atgrp.internal.getActorGroups");
    expect(asked[0]?.query.get("actor")).toBe(ME);
  });

  test("the list has only this host's groups, by their verified handles", async () => {
    const [other, away] = [ASKER, "did:plc:dddddddddddddddddddddddd"];
    const list = (hosted: HostedGroups) =>
      membership(
        () => Response.json({ groups: [other, GROUP, away].map((did) => ({ did, handle: "said.example.com" })) }),
        undefined,
        undefined,
        { hosted },
      ).port.communitiesOf(ME);
    const answers: Record<string, Awaited<ReturnType<HostedGroups>>> = {
      [other]: { ok: false, reason: "not_found" },
      [GROUP]: { ok: true, handle: "riders.c.unset.test" },
    };
    // One whose lookup got no answer is left out, and the list says it goes on.
    expect(await list(async (did) => answers[did] ?? { ok: false, reason: "unavailable" })).toEqual({
      ok: true,
      value: { communities: [{ did: GROUP, handle: "riders.c.unset.test" }], more: true },
    });
    expect(await list(async (did) => answers[did] ?? { ok: false, reason: "not_found" })).toEqual({
      ok: true,
      value: { communities: [{ did: GROUP, handle: "riders.c.unset.test" }], more: false },
    });
    expect(await list(async () => ({ ok: false, reason: "unavailable" }))).toEqual({
      ok: false,
      failure: "host_unreachable",
    });
  });

  test("a community's name is listed without direction controls", async () => {
    const { port } = membership(() =>
      Response.json({ groups: [{ did: GROUP, handle: "riders.c.unset.test", displayName: "\u202Etesnu" }] }),
    );
    expect(await port.communitiesOf(ME)).toMatchObject({ value: { communities: [{ displayName: "tesnu" }] } });
  });

  test("standing reads the viewer's membership, request and whether they admit", async () => {
    const answer = (viewer: object) => () =>
      Response.json({
        group: { did: GROUP, joinPolicy: "approval", memberCount: 3, viewer: { ...OUTSIDE, ...viewer } },
        joinRequests: [],
      });
    expect(
      await membership(
        answer({ member: true, roles: [{ role: "member" }, { role: "admin" }], actions: ["admit", "invite"] }),
      ).port.standing(ME, GROUP),
    ).toEqual({
      ok: true,
      value: {
        status: "member",
        joinPolicy: "approval",
        memberCount: 3,
        admits: true,
        tabs: ["public", "members", "admins"],
        requests: [],
      },
    });
    const member = await membership(answer({ member: true, roles: [{ role: "member" }] })).port.standing(ME, GROUP);
    expect(member.ok && member.value.tabs).toEqual(["public", "members"]);
    const shown = await membership(answer({ member: false, roles: [{ role: "admin" }] })).port.standing(ME, GROUP);
    expect(shown.ok && shown.value.tabs).toEqual(["public"]);
    const pending = await membership(answer({ member: false, request: {} })).port.standing(ME, GROUP);
    expect(pending.ok && pending.value.status).toBe("pending");
    const none = await membership(answer({})).port.standing(ME, GROUP);
    expect(none.ok && none.value).toEqual({
      status: "none",
      joinPolicy: "approval",
      memberCount: 3,
      admits: false,
      tabs: ["public"],
    });
  });

  test("one who admits sees the requests waiting beside the group, with what each wrote and not the handle the host says", async () => {
    const { port } = membership(() =>
      Response.json({
        group: { did: GROUP, viewer: { member: true, roles: [], actions: ["admit"] } },
        joinRequests: [
          {
            member: ASKER,
            createdAt: "2026-12-09T01:00:00.000Z",
            actor: { did: ASKER, handle: "b.unset.test" },
            message: "Why join?\nFun",
          },
        ],
      }),
    );
    const read = await port.standing(ME, GROUP);
    expect(read.ok && read.value.requests).toEqual([
      { did: ASKER, createdAt: "2026-12-09T01:00:00.000Z", message: "Why join?\nFun" },
    ]);
  });

  test("admitting writes the asker's membership in the members space as the group", async () => {
    const { port, wrote, asked } = membership(() => Response.json({}));
    expect(await port.answer(ME, GROUP, ASKER, true)).toEqual({ ok: true, value: null });
    expect(asked).toEqual([]);
    expect(wrote).toHaveLength(1);
    expect(wrote[0]).toEqual({
      space: `at:space/${GROUP}/org.atgrp.members/self`,
      path: "/xrpc/com.atproto.space.applyWrites",
      body: {
        space: `at:space/${GROUP}/org.atgrp.members/self`,
        repo: GROUP,
        writes: [
          {
            $type: "com.atproto.space.applyWrites#create",
            collection: "org.atgrp.membership",
            rkey: ASKER,
            value: { $type: "org.atgrp.membership", roles: ["member"], createdAt: expect.any(String) as string },
          },
        ],
      },
    });
  });

  test("admitting one with no request waiting, or without the right to, is forbidden", async () => {
    for (const error of ["JoinRequestNotFound", "NotAssignable"]) {
      const { port } = membership(
        () => Response.json({}),
        undefined,
        () => Response.json({ error }, { status: 400 }),
      );
      expect(await port.answer(ME, GROUP, ASKER, true)).toEqual({ ok: false, failure: "forbidden" });
    }
    const down = membership(
      () => Response.json({}),
      undefined,
      () => Response.json({}, { status: 503 }),
    );
    expect(await down.port.answer(ME, GROUP, ASKER, true)).toEqual({ ok: false, failure: "host_unreachable" });
  });

  test("changing how people join puts the group's config in its meta space as the group", async () => {
    const { port, wrote, asked } = membership(() => Response.json({}));
    expect(await port.setJoinPolicy(ME, GROUP, "approval")).toEqual({ ok: true, value: null });
    expect(asked).toEqual([]);
    expect(wrote).toEqual([
      {
        space: `at:space/${GROUP}/org.atgrp.meta/self`,
        path: "/xrpc/com.atproto.space.putRecord",
        body: {
          space: `at:space/${GROUP}/org.atgrp.meta/self`,
          repo: GROUP,
          collection: "org.atgrp.config",
          rkey: "self",
          record: { $type: "org.atgrp.config", joinPolicy: "approval" },
        },
      },
    ]);
  });

  test("one whose roles may not change how people join is forbidden; a host that is down says so", async () => {
    const refused = membership(
      () => Response.json({}),
      undefined,
      () => Response.json({ error: "Forbidden" }, { status: 403 }),
    );
    expect(await refused.port.setJoinPolicy(ME, GROUP, "invite")).toEqual({ ok: false, failure: "forbidden" });
    const down = membership(
      () => Response.json({}),
      undefined,
      () => Response.json({}, { status: 503 }),
    );
    expect(await down.port.setJoinPolicy(ME, GROUP, "open")).toEqual({ ok: false, failure: "host_unreachable" });
  });

  describe("the avatar", () => {
    const META = `at:space/${GROUP}/org.atgrp.meta/self`;
    const file = (link: string) => ({ $type: "blob", ref: { $link: link }, mimeType: "image/webp", size: 1 });
    const ABOUT = {
      $type: "org.atgrp.about",
      displayName: "Riders",
      description: "We ride.",
      website: "https://r.test",
      colour: "green",
    };

    /** The CID of a picture that is one byte, by that byte: 0 to 3. */
    const PICTURES = [
      "bafkreidogqfzz75tpkmjzjke425xqcrmpcib2p5tg44hnbirumdbpl5adu",
      "bafkreicl6ujc6ncfktctxxroxognfn7d2fqavvrryoc2lv6m4i6hpbkfti",
      "bafkreig3yg2msah74sgvow25uxddqbabex3f3mh6hysess3w5kmgiv6zqy",
      "bafkreiaij7wqrolyv5gx2glkordkq22yacpgg23bdwyweenwlknk37zjyu",
    ];
    const picture = (byte: number): string => {
      const cid = PICTURES[byte];
      if (cid === undefined) throw new Error("no such picture");
      return cid;
    };

    /** The host's about record as every admin reads and writes it. */
    function aboutHost(first: object = ABOUT) {
      const host = { record: first, version: 1, writes: 0 };
      const cid = () => `about-${host.version}`;
      const admin = (member: Did, options: { stillHeld?: boolean; refusal?: Response } = {}) => {
        let sent = 0;
        const { port } = membership(
          (method, { query }) => {
            expect([method, query.get("space"), query.get("collection")]).toEqual([
              "org.atgrp.internal.listSpaceRecords",
              META,
              "org.atgrp.about",
            ]);
            const uri = `${META}/${GROUP}/org.atgrp.about/self`;
            return Response.json({ records: [{ uri, repo: GROUP, cid: cid(), value: host.record }] });
          },
          undefined,
          (path, body) => {
            if (options.refusal !== undefined) return options.refusal;
            if (path.endsWith("uploadBlob")) return Response.json({ blob: file(picture(sent)) });
            const { record, ...where } = body as { record: object };
            expect([path, where]).toEqual([
              "/xrpc/com.atproto.space.putRecord",
              { space: META, repo: GROUP, collection: "org.atgrp.about", rkey: "self" },
            ]);
            host.record = record;
            host.version += 1;
            host.writes += 1;
            return Response.json({ cid: cid() });
          },
          { member, ...options },
        );
        return {
          open: async () => {
            const read = await port.avatar(member, GROUP);
            if (!read.ok) throw new Error(read.failure);
            return read.value;
          },
          choose: (byte: number, version: string) => {
            sent = byte;
            return port.setAvatar(member, GROUP, new Uint8Array([byte]), version);
          },
          remove: (version: string) => port.setAvatar(member, GROUP, null, version),
        };
      };
      return { host, admin };
    }
    const CONFLICT = { ok: false, code: "conflict" } as const;
    const SAVED = { ok: true, value: null } as const;

    test("a new one is uploaded as the group, taking it away leaves none, and the record keeps the rest", async () => {
      const { host, admin } = aboutHost();
      const me = admin(ME);
      expect(await me.open()).toEqual({ cid: "about-1" });
      expect(await me.choose(1, "about-1")).toEqual(SAVED);
      expect(host.record).toEqual({ ...ABOUT, avatar: file(picture(1)) });
      expect(await me.open()).toEqual({ cid: "about-2", avatar: picture(1) });
      expect(await me.remove("about-2")).toEqual(SAVED);
      expect(host.record).toEqual(ABOUT);
    });

    test("of two admins with the page open, the later save is a conflict until it is made over what the first left", async () => {
      const { host, admin } = aboutHost();
      const [me, other] = [admin(ME), admin(ASKER)];
      const [mine, theirs] = [await me.open(), await other.open()];
      expect(await other.choose(2, theirs.cid)).toEqual(SAVED);
      expect(await me.choose(1, mine.cid)).toEqual(CONFLICT);
      expect(await me.remove(mine.cid)).toEqual(CONFLICT);
      expect(host).toEqual({ record: { ...ABOUT, avatar: file(picture(2)) }, version: 2, writes: 1 });
      expect(await me.choose(1, (await me.open()).cid)).toEqual(SAVED);
      expect(host.record).toEqual({ ...ABOUT, avatar: file(picture(1)) });
    });

    test("an admin's old tab, one naming no version, and a new name since all conflict; the same choice again is saved", async () => {
      const { host, admin } = aboutHost();
      const me = admin(ME);
      const oldTab = await me.open();
      expect(await me.choose(1, oldTab.cid)).toEqual(SAVED);
      expect(await me.choose(3, oldTab.cid)).toEqual(CONFLICT);
      expect(await me.remove("")).toEqual(CONFLICT);
      // Its answer was lost and it is sent again.
      expect(await me.choose(1, oldTab.cid)).toEqual(SAVED);
      const shown = await me.open();
      host.record = { ...host.record, displayName: "Riders United" };
      host.version += 1;
      expect(await me.choose(3, shown.cid)).toEqual(CONFLICT);
      expect(host).toEqual({
        record: { ...ABOUT, displayName: "Riders United", avatar: file(picture(1)) },
        version: 3,
        writes: 1,
      });
    });

    test("nothing is written once the turn is lost, or over a record that does not name the community", async () => {
      const lost = aboutHost();
      expect(await lost.admin(ME, { stillHeld: false }).choose(1, "about-1")).toEqual({
        ok: false,
        failure: "host_unreachable",
      });
      const nameless = aboutHost({ $type: "org.atgrp.about" });
      expect(await nameless.admin(ME).remove("about-1")).toEqual({ ok: false, failure: "failed" });
      expect([lost.host.writes, nameless.host.writes]).toEqual([0, 0]);
    });

    test("one over the host's limits is image_limit, and one whose roles may not change it is forbidden", async () => {
      const limited = aboutHost(ABOUT).admin(ME, {
        refusal: Response.json({ error: "RateLimitExceeded" }, { status: 429 }),
      });
      expect(await limited.choose(1, "about-1")).toEqual({ ok: false, code: "image_limit" });
      const refused = aboutHost({ ...ABOUT, avatar: file(picture(1)) }).admin(ME, {
        refusal: Response.json({ error: "Forbidden" }, { status: 403 }),
      });
      expect(await refused.remove("about-1")).toEqual({ ok: false, failure: "forbidden" });
    });
  });

  test("turning someone down posts denyJoinRequest as the member, naming them", async () => {
    const { port, asked, signed } = membership(() => Response.json({}));
    expect(await port.answer(ME, GROUP, ASKER, false)).toEqual({ ok: true, value: null });
    expect(signed).toEqual([{ aud: HOST, lxm: "org.atgrp.denyJoinRequest" }]);
    expect(asked[0]).toMatchObject({ verb: "POST", body: { group: GROUP, member: ASKER } });
    const gone = membership(() => Response.json({ error: "JoinRequestNotFound" }, { status: 400 }));
    expect(await gone.port.answer(ME, GROUP, ASKER, false)).toEqual({ ok: false, failure: "forbidden" });
  });

  test("joining posts requestJoin and reads whether the member is in or waiting", async () => {
    const { port, asked } = membership(() => Response.json({ status: "admitted" }));
    expect(await port.join(ME, GROUP)).toEqual({ ok: true, value: "member" });
    expect(asked[0]).toMatchObject({
      method: "org.atgrp.requestJoin",
      verb: "POST",
      body: { group: GROUP },
    });
    const answered = membership(() => Response.json({ status: "pending" }));
    await answered.port.join(ME, GROUP, "Why join?\nFun");
    expect(answered.asked[0]?.body).toEqual({ group: GROUP, message: "Why join?\nFun" });
    expect(await membership(() => Response.json({ status: "pending" })).port.join(ME, GROUP)).toEqual({
      ok: true,
      value: "pending",
    });
    const closed = membership(() => Response.json({ error: "JoinClosed" }, { status: 400 }));
    expect(await closed.port.join(ME, GROUP)).toEqual({
      ok: false,
      failure: "join_closed",
    });
  });

  test("leaving a group one only asked to join withdraws the request; with neither, nothing happens", async () => {
    const cancel = membership((method) =>
      method === "org.atgrp.leaveGroup" ? Response.json({ error: "NotAMember" }, { status: 400 }) : Response.json({}),
    );
    expect(await cancel.port.leave(ME, GROUP)).toEqual({
      ok: true,
      value: null,
    });
    expect(cancel.asked.map((call) => call.method)).toEqual(["org.atgrp.leaveGroup", "org.atgrp.cancelJoinRequest"]);
    const neither = membership((method) =>
      Response.json(
        {
          error: method === "org.atgrp.leaveGroup" ? "NotAMember" : "JoinRequestNotFound",
        },
        { status: 400 },
      ),
    );
    expect(await neither.port.leave(ME, GROUP)).toEqual({
      ok: true,
      value: null,
    });
    const last = membership(() => Response.json({ error: "LastConfigurer" }, { status: 400 }));
    expect(await last.port.leave(ME, GROUP)).toEqual({
      ok: false,
      failure: "last_admin",
    });
  });

  test("the member list keeps each member's DID and role keys, and not the handle the host says", async () => {
    const { port } = membership(() =>
      Response.json({
        members: [
          {
            actor: { did: ME, handle: "me.unset.test" },
            roles: [{ role: "admin" }, { role: "member" }],
          },
          { actor: { did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" }, roles: [] },
        ],
      }),
    );
    expect(await port.members(ME, GROUP)).toEqual({
      ok: true,
      value: {
        members: [
          { did: ME, roles: ["admin", "member"] },
          { did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did, roles: [] },
        ],
      },
    });
    const outsider = membership(() => Response.json({ error: "Forbidden" }, { status: 403 }));
    expect(await outsider.port.members(ME, GROUP)).toEqual({
      ok: false,
      failure: "forbidden",
    });
  });

  test("when each member joined comes from the group's membership records, a page at a time", async () => {
    const space = `at:space/${GROUP}/org.atgrp.members/self`;
    const record = (did: string, createdAt: unknown, repo: string = GROUP) => ({
      uri: `${space}/${GROUP}/org.atgrp.membership/${did}`,
      cid: "bafy",
      repo,
      value: { roles: ["member"], createdAt },
    });
    const { port, asked } = membership((_method, call) =>
      call.query.get("cursor") === null
        ? Response.json({ records: [record(ME, "2026-12-01T00:00:00.000Z")], cursor: "next" })
        : call.query.get("cursor") === "next"
          ? Response.json({ records: [record(ASKER, "2026-12-02T00:00:00Z")], cursor: "last" })
          : Response.json({ records: [record(ASKER, "2026-12-03T00:00:00.000Z", ME)] }),
    );
    expect(await port.joined(ME, GROUP)).toEqual({
      ok: true,
      value: {
        joined: [
          { did: ME, createdAt: "2026-12-01T00:00:00.000Z" },
          { did: ASKER, createdAt: "2026-12-02T00:00:00.000Z" },
        ],
        more: false,
      },
    });
    expect(asked.map((call) => [call.method, call.query.get("space"), call.query.get("collection")])).toEqual([
      ["org.atgrp.internal.listSpaceRecords", space, "org.atgrp.membership"],
      ["org.atgrp.internal.listSpaceRecords", space, "org.atgrp.membership"],
      ["org.atgrp.internal.listSpaceRecords", space, "org.atgrp.membership"],
    ]);
    const outsider = membership(() => Response.json({ error: "NotAuthorized" }, { status: 403 }));
    expect(await outsider.port.joined(ME, GROUP)).toEqual({ ok: false, failure: "forbidden" });
  });

  test("an answer that leaves out what it was asked for is a failure, not an empty one", async () => {
    const answers = (body: unknown) => membership(() => Response.json(body)).port;
    const failed = { ok: false, failure: "failed" } as const;
    for (const body of [{}, null, { groups: {}, members: {}, records: {} }]) {
      const port = answers(body);
      expect(await port.communitiesOf(ME)).toEqual(failed);
      expect(await port.members(ME, GROUP)).toEqual(failed);
      expect(await port.joined(ME, GROUP)).toEqual(failed);
      expect(await port.standing(ME, GROUP)).toEqual(failed);
      expect(await port.join(ME, GROUP)).toEqual(failed);
    }
  });

  test("a list with one entry the host shaped wrongly is a failure, not the list without it", async () => {
    const failed = { ok: false, failure: "failed" } as const;
    const answers = (body: unknown) => membership(() => Response.json(body)).port;
    const community = { did: ME, handle: "a.c.unset.test" };
    for (const wrong of ["text", null, {}, { ...community, did: "x" }, { did: ME }])
      expect([wrong, await answers({ groups: [community, wrong] }).communitiesOf(ME)]).toEqual([wrong, failed]);
    const person = { actor: { did: ME }, roles: [{ role: "member" }] };
    for (const wrong of ["text", null, { ...person, roles: undefined }, { ...person, roles: [{ role: 7 }] }])
      expect([wrong, await answers({ members: [person, wrong] }).members(ME, GROUP)]).toEqual([wrong, failed]);
    const admin = { member: true, roles: [{ role: "admin" }], actions: ["admit"] };
    const asking = { member: ASKER, createdAt: "2026-12-09T01:00:00.000Z" };
    const requests = (joinRequests: unknown, viewer: object = admin) =>
      answers({ group: { did: GROUP, viewer }, joinRequests }).standing(ME, GROUP);
    for (const wrong of [
      "text",
      { ...asking, member: "nobody" },
      { ...asking, createdAt: "soon" },
      { ...asking, message: 7 },
    ])
      expect([wrong, await requests([asking, wrong])]).toEqual([wrong, failed]);
    expect(await requests(undefined)).toEqual(failed);
    for (const wrong of [{ roles: undefined }, { roles: [{}] }, { actions: undefined }])
      expect([wrong, await requests([], { ...admin, ...wrong })]).toEqual([wrong, failed]);
    const space = `at:space/${GROUP}/org.atgrp.members/self/${GROUP}/org.atgrp.membership`;
    const joining = (did: string, createdAt: unknown) => ({
      uri: `${space}/${did}`,
      cid: "bafy",
      repo: GROUP,
      value: { createdAt },
    });
    for (const wrong of [
      joining("nobody", "2026-12-01T00:00:00.000Z"),
      joining(ASKER, "soon"),
      joining(ASKER, undefined),
    ])
      expect(await answers({ records: [joining(ME, "2026-12-01T00:00:00.000Z"), wrong] }).joined(ME, GROUP)).toEqual(
        failed,
      );
  });

  test.each([
    [5_000, false],
    [5_001, true],
  ])(
    "of %d who joined, the newest five thousand are listed, and it says whether others came before",
    async (count, more) => {
      const { port } = membership((_method, { query }) => {
        const from = Number(query.get("cursor") ?? 0);
        const length = Math.min(Number(query.get("limit")), count - from);
        const records = Array.from({ length }, () => ({
          uri: `at:space/${GROUP}/org.atgrp.members/self/${GROUP}/org.atgrp.membership/${ASKER}`,
          cid: "bafy",
          repo: GROUP,
          value: { createdAt: "2026-12-01T00:00:00.000Z" },
        }));
        return Response.json({ records, ...(from + length < count ? { cursor: String(from + length) } : {}) });
      });
      const listed = await port.joined(ME, GROUP);
      expect(listed.ok && [listed.value.joined.length, listed.value.more]).toEqual([5_000, more]);
    },
  );

  test("where someone stands is read from the group asked about, and only when the host says it", async () => {
    const read = (group: unknown) => membership(() => Response.json({ group })).port.standing(ME, GROUP);
    const viewer = { member: true, roles: [{ role: "admin" }], actions: [] };
    expect(await read({ did: ASKER, viewer })).toEqual({ ok: false, failure: "failed" });
    expect(await read({ did: GROUP })).toEqual({ ok: false, failure: "failed" });
    expect((await read({ did: GROUP, viewer })).ok).toBe(true);
  });

  test("leaving that the host refuses for any reason but not being a member is said, and withdraws nothing", async () => {
    const { port, asked } = membership(() => Response.json({ error: "LastConfigurer" }, { status: 403 }));
    expect((await port.leave(ME, GROUP)).ok).toBe(false);
    expect(asked).toHaveLength(1);
  });

  /** `count` DIDs in order, and the page of them a host answers with, whose cursor is the last one it gave. */
  const people = (count: number) =>
    Array.from({ length: count }, (_, at) => parseDid(`did:plc:${"a".repeat(20)}${numbered(at)}`) as Did);
  const numbered = (at: number) => [512, 64, 8, 1].map((unit) => "abcdefgh"[Math.floor(at / unit) % 8]).join("");
  const pageFrom = (all: readonly Did[], { query }: Asked) => {
    const rest = all.filter((did) => did > (query.get("cursor") ?? ""));
    const page = rest.slice(0, Number(query.get("limit")));
    return { page, ...(rest.length > page.length ? { cursor: page.at(-1) } : {}) };
  };

  test.each([100, 101, 201, 1_000])("a member of %d communities has each of them listed", async (count) => {
    const all = people(count);
    const { port, asked, signed } = membership((_method, call) => {
      const { page, cursor } = pageFrom(all, call);
      return Response.json({ groups: page.map((did) => ({ did, handle: "a.c.unset.test" })), cursor });
    });
    const listed = await port.communitiesOf(ME);
    if (!listed.ok) throw new Error(listed.failure);
    expect(listed.value.communities.map(({ did }) => did)).toEqual(all);
    expect(listed.value.more).toBe(false);
    expect([asked.length, signed.length]).toEqual([Math.ceil(count / 100), 1]);
  });

  test("past a thousand communities the list says there are more; a page that fails takes none for all", async () => {
    const answer = (broken: boolean) =>
      membership((_method, call) => {
        if (broken && call.query.get("cursor") !== null) return Response.json({ groups: [], cursor: 7 });
        const { page, cursor } = pageFrom(people(1_001), call);
        return Response.json({ groups: page.map((did) => ({ did, handle: "a.c.unset.test" })), cursor });
      }).port.communitiesOf(ME);
    const listed = await answer(false);
    expect(listed.ok && [listed.value.communities.length, listed.value.more]).toEqual([1_000, true]);
    expect(await answer(true)).toEqual({ ok: false, failure: "failed" });
  });

  test.each([101, 201])("a community of %d is read to its last member, page after page", async (count) => {
    const all = people(count);
    const { port } = membership((_method, call) => {
      const { page, cursor } = pageFrom(all, call);
      return Response.json({ members: page.map((did) => ({ actor: { did }, roles: [] })), cursor });
    });
    const seen: Did[] = [];
    let cursor: string | undefined;
    do {
      const page = await port.members(ME, GROUP, cursor);
      if (!page.ok) throw new Error(page.failure);
      seen.push(...page.value.members.map(({ did }) => did));
      cursor = page.value.cursor;
    } while (cursor !== undefined);
    expect(seen).toEqual(all);
  });

  test("a page of members that names nobody, or leads back to itself, is a failure", async () => {
    const page = (body: unknown) => membership(() => Response.json(body)).port.members(ME, GROUP, "here");
    expect(await page({ members: [{ actor: {}, roles: [] }] })).toEqual({ ok: false, failure: "failed" });
    expect(await page({ members: [], cursor: "here" })).toEqual({ ok: false, failure: "failed" });
  });

  test("a hundred requests waiting say older ones may wait too; fewer are all there are", async () => {
    const standing = (count: number) =>
      membership(() =>
        Response.json({
          group: { did: GROUP, viewer: { member: true, roles: [{ role: "admin" }], actions: ["admit"] } },
          joinRequests: people(count).map((member) => ({ member, createdAt: "2026-12-01T00:00:00.000Z" })),
        }),
      ).port.standing(ME, GROUP);
    const [some, full] = [await standing(99), await standing(100)];
    expect(some.ok && [some.value.requests?.length, some.value.moreRequests]).toEqual([99, undefined]);
    expect(full.ok && [full.value.requests?.length, full.value.moreRequests]).toEqual([100, true]);
  });

  test("a grant without the scope, an ended session and a host that is down each say so", async () => {
    const never = () => {
      throw new Error("the host was asked");
    };
    expect(await membership(never, { kind: "scope_missing" }).port.communitiesOf(ME)).toEqual({
      ok: false,
      failure: "scope_missing",
    });
    expect(await membership(never, { kind: "auth_dead" }).port.communitiesOf(ME)).toEqual({
      ok: false,
      failure: "session_ended",
    });
    expect(await membership(() => new Response("", { status: 502 })).port.communitiesOf(ME)).toEqual({
      ok: false,
      failure: "host_unreachable",
    });
    expect(
      await membership(() => {
        throw new TypeError("fetch failed");
      }).port.communitiesOf(ME),
    ).toEqual({ ok: false, failure: "host_unreachable" });
  });
});
