import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../../domains/identity/index.ts";
import type { PdsCall } from "../pds/repo-record.ts";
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

const ASKER = parseDid("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") as Did;

function membership(
  host: (method: string, asked: Asked) => Response,
  auth: Awaited<ReturnType<PdsCall>> | undefined = undefined,
  asTheGroup: (path: string, body: unknown) => Response = () => Response.json({ results: [{}] }),
) {
  const asked: Asked[] = [];
  const wrote: { space: string; path: string; body: unknown }[] = [];
  const signed: { aud: string; lxm: string }[] = [];
  const pdsCall = (async (_ctx, did, op) => {
    expect(did).toBe(ME);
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
    asGroup: async (member, group, space) => {
      expect([member, group]).toEqual([ME, GROUP]);
      return {
        ok: true,
        value: {
          fetchHandler: async (path: string, init: RequestInit) => {
            const body = typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
            wrote.push({ space, path, body });
            return asTheGroup(path, body);
          },
        },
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
        groups: [{ did: GROUP, handle: "riders.c.unset.test", displayName: "Riders" }, { did: "x" }],
      }),
    );
    expect(await port.communitiesOf(ME)).toEqual({
      ok: true,
      value: [{ did: GROUP, handle: "riders.c.unset.test", displayName: "Riders" }],
    });
    expect(signed).toEqual([{ aud: HOST, lxm: "org.atgrp.internal.getActorGroups" }]);
    expect(asked[0]?.auth).toBe("Bearer jwt-for-org.atgrp.internal.getActorGroups");
    expect(asked[0]?.query.get("actor")).toBe(ME);
  });

  test("standing reads the viewer's membership, request and whether they admit", async () => {
    const answer = (viewer: unknown) => () =>
      Response.json({
        group: { did: GROUP, joinPolicy: "approval", memberCount: 3, viewer },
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
        group: { did: GROUP, viewer: { member: true, actions: ["admit"] } },
        joinRequests: [
          {
            member: ASKER,
            createdAt: "2026-12-09T01:00:00.000Z",
            actor: { did: ASKER, handle: "b.unset.test" },
            message: "Why join?\nFun",
          },
          { member: "nobody", createdAt: "2026-12-09T01:00:00.000Z" },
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
    expect(wrote[0]).toMatchObject({
      space: `at:space/${GROUP}/org.atgrp.members/self`,
      path: "/xrpc/com.atproto.space.applyWrites",
      body: {
        space: `at:space/${GROUP}/org.atgrp.members/self`,
        repo: GROUP,
        writes: [{ collection: "org.atgrp.membership", rkey: ASKER, value: { roles: ["member"] } }],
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

  test("a new avatar is uploaded as the group and its about record keeps what it said", async () => {
    const FILE = {
      $type: "blob",
      ref: { $link: "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku" },
      mimeType: "image/webp",
      size: 3,
    };
    const about = { group: { did: GROUP, displayName: "Riders", description: "We ride.", website: "https://r.test" } };
    const { port, wrote } = membership(
      () => Response.json(about),
      undefined,
      (path) => (path.endsWith("uploadBlob") ? Response.json({ blob: FILE }) : Response.json({})),
    );
    expect(await port.setAvatar(ME, GROUP, new Uint8Array([1, 2, 3]))).toEqual({ ok: true, value: null });
    expect(wrote.map(({ path }) => path)).toEqual([
      "/xrpc/com.atproto.repo.uploadBlob",
      "/xrpc/com.atproto.space.putRecord",
    ]);
    expect(wrote[1]?.body).toEqual({
      space: `at:space/${GROUP}/org.atgrp.meta/self`,
      repo: GROUP,
      collection: "org.atgrp.about",
      rkey: "self",
      record: {
        $type: "org.atgrp.about",
        displayName: "Riders",
        description: "We ride.",
        website: "https://r.test",
        avatar: FILE,
      },
    });
    const removed = membership(() => Response.json(about));
    expect(await removed.port.setAvatar(ME, GROUP, null)).toEqual({ ok: true, value: null });
    expect(removed.wrote.map(({ path }) => path)).toEqual(["/xrpc/com.atproto.space.putRecord"]);
    expect((removed.wrote[0]?.body as { record: object }).record).not.toHaveProperty("avatar");
  });

  test("an avatar over the host's limits is image_limit, and one whose roles may not change it is forbidden", async () => {
    const about = () => Response.json({ group: { did: GROUP, displayName: "Riders" } });
    const limited = membership(about, undefined, () => Response.json({ error: "RateLimitExceeded" }, { status: 429 }));
    expect(await limited.port.setAvatar(ME, GROUP, new Uint8Array([1]))).toEqual({ ok: false, code: "image_limit" });
    const refused = membership(about, undefined, (path) =>
      path.endsWith("putRecord") ? Response.json({ error: "Forbidden" }, { status: 403 }) : Response.json({}),
    );
    expect(await refused.port.setAvatar(ME, GROUP, null)).toEqual({ ok: false, failure: "forbidden" });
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
          { actor: {} },
        ],
      }),
    );
    expect(await port.members(ME, GROUP)).toEqual({
      ok: true,
      value: [
        { did: ME, roles: ["admin", "member"] },
        { did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did, roles: [] },
      ],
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
      repo,
      value: { roles: ["member"], createdAt },
    });
    const { port, asked } = membership((_method, call) =>
      call.query.get("cursor") === null
        ? Response.json({ records: [record(ME, "2026-12-01T00:00:00.000Z"), record(ASKER, "soon")], cursor: "next" })
        : call.query.get("cursor") === "next"
          ? Response.json({ records: [record(ASKER, "2026-12-02T00:00:00Z")], cursor: "last" })
          : Response.json({ records: [record(ASKER, "2026-12-03T00:00:00.000Z", ME)] }),
    );
    expect(await port.joined(ME, GROUP)).toEqual({
      ok: true,
      value: [
        { did: ME, createdAt: "2026-12-01T00:00:00.000Z" },
        { did: ASKER, createdAt: "2026-12-02T00:00:00.000Z" },
      ],
    });
    expect(asked.map((call) => [call.method, call.query.get("space"), call.query.get("collection")])).toEqual([
      ["org.atgrp.internal.listSpaceRecords", space, "org.atgrp.membership"],
      ["org.atgrp.internal.listSpaceRecords", space, "org.atgrp.membership"],
      ["org.atgrp.internal.listSpaceRecords", space, "org.atgrp.membership"],
    ]);
    const outsider = membership(() => Response.json({ error: "NotAuthorized" }, { status: 403 }));
    expect(await outsider.port.joined(ME, GROUP)).toEqual({ ok: false, failure: "forbidden" });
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
