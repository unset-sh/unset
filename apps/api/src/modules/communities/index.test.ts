import { changeTime } from "../../shared/change-time.ts";
import type { CardRepo } from "../../shared/documents/card-repo.ts";
import { describe, expect, test } from "bun:test";
import { type Did, type Handle, type HandleVerdict, parseDid } from "../../shared/identity/index.ts";
import { createCommunityNotices } from "./notices.ts";
import { internalApi } from "../../app.ts";
import { testDeps } from "../../app-tests/test-deps/index.ts";
import { problemOf } from "../../app-tests/test-deps/requests.ts";

const unusedWrite = async (): Promise<never> => {
  throw new Error("the join form was written");
};

describe("a community as anyone sees it", () => {
  const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;
  const get = (app: ReturnType<typeof internalApi>, actor: string) =>
    app.handle(new Request(`http://backend/communities/${actor}`));

  test("anyone may ask, signed out too, and gets what the host shows a stranger", async () => {
    const asked: string[] = [];
    const app = internalApi(
      testDeps({
        communities: async (actor) => {
          asked.push(actor);
          return {
            ok: true,
            community: {
              did: GROUP,
              handle: "riders.c.unset.test",
              about: { displayName: "Riders" },
            },
          };
        },
      }),
    );
    const response = await get(app, "riders.c.unset.test");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      did: GROUP,
      handle: "riders.c.unset.test",
      about: { displayName: "Riders" },
    });
    expect(asked).toEqual(["riders.c.unset.test"]);
  });

  test("no such community, an unreachable host and no host at all each say so", async () => {
    for (const [communities, status, code] of [
      [async () => ({ ok: false, reason: "not_found" }) as const, 404, "not_found"],
      [async () => ({ ok: false, reason: "unavailable" }) as const, 503, "host_unreachable"],
      [undefined, 503, "communities_unavailable"],
    ] as const) {
      const response = await get(internalApi(testDeps({ communities })), "riders.c.unset.test");
      expect(response.status).toBe(status);
      expect(((await problemOf(response)) as { code: string }).code).toBe(code);
    }
  });
});

describe("communities anyone can find", () => {
  const list = (app: ReturnType<typeof internalApi>) => app.handle(new Request("http://backend/communities"));
  const group = (n: number) => parseDid(`did:plc:${"wxyz"[n - 1]?.repeat(24) ?? ""}`) as Did;
  const open = (did: Did, name: string) =>
    ({ ok: true, community: { did, handle: `${name}.c.unset.test`, about: { displayName: name } } }) as const;

  test("anyone may ask, and gets the newest communities whose about is public, nothing else", async () => {
    const app = internalApi(
      testDeps({
        listedCommunities: async () => [group(1), group(2), group(3), group(4)],
        communities: async (actor) => {
          if (actor === group(1)) return open(group(1), "riders");
          if (actor === group(2)) return { ok: true, community: { did: group(2), handle: "quiet.c.unset.test" } };
          if (actor === group(3)) return { ok: false, reason: "not_found" };
          return open(group(4), "bakers");
        },
      }),
    );
    const response = await list(app);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: [
        { did: group(1), handle: "riders.c.unset.test", displayName: "riders" },
        { did: group(4), handle: "bakers.c.unset.test", displayName: "bakers" },
      ],
    });
  });

  test("a host that answers none, a list that cannot be read and no host at all each say so", async () => {
    for (const [deps, status, code] of [
      [
        { listedCommunities: async () => [group(1)], communities: async () => ({ ok: false, reason: "unavailable" }) },
        503,
        "host_unreachable",
      ],
      [
        {
          listedCommunities: () => Promise.reject(new Error("down")),
          communities: async () => open(group(1), "riders"),
        },
        500,
        "failed",
      ],
      [{ listedCommunities: async () => [group(1)], communities: undefined }, 503, "communities_unavailable"],
    ] as const) {
      const response = await list(internalApi(testDeps(deps as never)));
      expect(response.status).toBe(status);
      expect(((await problemOf(response)) as { code: string }).code).toBe(code);
    }
  });

  test("no community yet is an empty list", async () => {
    const app = internalApi(
      testDeps({ listedCommunities: async () => [], communities: async () => open(group(1), "x") }),
    );
    expect(await (await list(app)).json()).toEqual({ data: [] });
  });
});

/** What the authorizer answers a member about their own writes. */
const ownWrites = { may: () => Promise.resolve("allow" as const) };

describe("a member and their communities", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;
  const OTHER = parseDid("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") as Did;
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };
  const riders = async () =>
    ({
      ok: true,
      community: { did: GROUP, handle: "riders.c.unset.test" },
    }) as const;
  const call = (app: ReturnType<typeof internalApi>, method: string, path: string) =>
    app.handle(new Request(`http://backend${path}`, { method }));
  type Membership = NonNullable<Parameters<typeof testDeps>[0]>["membership"];
  const membership = (port: Partial<NonNullable<Membership>>): NonNullable<Membership> => ({
    ...(testDeps().membership as NonNullable<Membership>),
    ...port,
  });

  test.each([
    `/me/communities/${GROUP}`,
    `/communities/${GROUP}/activity`,
    `/communities/${GROUP}/members`,
    `/communities/${GROUP}/tabs/members`,
    `/communities/${GROUP}/tabs/members/documents`,
    `/communities/${GROUP}/tabs/members/pictures`,
  ])("what only members may read is given up after its one time: %s", async (path) => {
    const late = async () => {
      await Bun.sleep(300);
      return { ok: false, failure: "forbidden" } as const;
    };
    const app = internalApi(
      testDeps({
        readMs: 100,
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        membership: membership({ standing: late, joined: late, members: late }),
        tabs: late,
        tabStore: late,
      }),
    );
    const began = performance.now();
    const response = await call(app, "GET", path);
    expect([response.status, ((await problemOf(response)) as { code: string }).code]).toEqual([
      503,
      "host_unreachable",
    ]);
    expect(performance.now() - began).toBeLessThan(250);
  });

  test("lists the caller's own communities, asked as them", async () => {
    const asked: Did[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        membership: membership({
          communitiesOf: async (member) => {
            asked.push(member);
            const community = { did: GROUP, handle: "riders.c.unset.test", displayName: "Riders" };
            return { ok: true, value: { communities: [community], more: true } };
          },
        }),
      }),
    );
    const response = await call(app, "GET", "/me/communities");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: [{ did: GROUP, handle: "riders.c.unset.test", displayName: "Riders" }],
      more: true,
    });
    expect(asked).toEqual([ME]);
  });

  test("a visitor is refused before the host is asked", async () => {
    const app = internalApi(
      testDeps({
        sessions: { current: async () => null },
        communities: riders,
      }),
    );
    for (const [method, path] of [
      ["GET", "/me/communities"],
      ["GET", "/me/communities/riders.c.unset.test"],
      ["PUT", "/me/communities/riders.c.unset.test"],
      ["DELETE", "/me/communities/riders.c.unset.test"],
      ["GET", "/communities/riders.c.unset.test/members"],
      ["PUT", `/communities/riders.c.unset.test/members/${ME}`],
      ["DELETE", `/communities/riders.c.unset.test/requests/${ME}`],
      ["GET", "/communities/riders.c.unset.test/tabs/members"],
      ["GET", "/communities/riders.c.unset.test/tabs/admins"],
      ["GET", "/communities/riders.c.unset.test/tabs/public/documents"],
      ["DELETE", "/communities/riders.c.unset.test/avatar"],
      ["GET", "/communities/riders.c.unset.test/tabs/public/pictures"],
    ] as const)
      expect((await call(app, method, path)).status).toBe(401);
    const settings = await app.handle(
      new Request("http://backend/communities/riders.c.unset.test", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ joinPolicy: "invite" }),
      }),
    );
    expect(settings.status).toBe(401);
  });

  test("joining an open community lets the caller in; one already joined is not asked again", async () => {
    const joins: [Did, Did][] = [];
    let status: "none" | "member" = "none";
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        membership: membership({
          standing: async () => ({
            ok: true,
            value: { status, joinPolicy: "open", admits: false, tabs: ["public"] },
          }),
          join: async (member, group) => {
            joins.push([member, group]);
            status = "member";
            return { ok: true, value: "member" };
          },
        }),
      }),
    );
    const first = await call(app, "PUT", "/me/communities/riders.c.unset.test");
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      did: GROUP,
      status: "member",
      joinPolicy: "open",
      admits: false,
      tabs: ["public"],
    });
    expect((await call(app, "PUT", "/me/communities/riders.c.unset.test")).status).toBe(200);
    expect(joins).toEqual([[ME, GROUP]]);
  });

  test("asking to join sends the answers to the join form's questions with the request", async () => {
    const joins: [Did, Did, string | undefined][] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        membership: membership({
          standing: async () => ({
            ok: true,
            value: { status: "none", joinPolicy: "approval", admits: false, tabs: ["public"] },
          }),
          join: async (member, group, message) => {
            joins.push([member, group, message]);
            return { ok: true, value: "pending" };
          },
        }),
        joinForms: {
          read: async () => ({
            ok: true,
            value: {
              rules: [],
              questions: ["Why join?", "Where do you ride?"],
            },
          }),
          write: unusedWrite,
        },
      }),
    );
    const ask = (body?: unknown) =>
      app.handle(
        new Request("http://backend/me/communities/riders.c.unset.test", {
          method: "PUT",
          ...(body === undefined
            ? {}
            : {
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
              }),
        }),
      );
    const questions = ["Why join?", "Where do you ride?"];
    expect((await ask({ questions, answers: ["Fun", " Hills "] })).status).toBe(200);
    const missing = await ask();
    expect([missing.status, ((await missing.json()) as { code: string }).code]).toEqual([400, "answers_needed"]);
    expect((await ask({ questions, answers: ["Fun", ""] })).status).toBe(400);
    expect((await ask({ questions, answers: ["Fun", "h".repeat(251)] })).status).toBe(400);
    expect(joins).toEqual([[ME, GROUP, "Why join?\nFun\n\nWhere do you ride?\nHills"]]);
  });

  test("answers written under other questions than the join form asks now are not sent", async () => {
    const joins: (string | undefined)[] = [];
    let asked = ["Why join?", "Where do you\r\nride?"];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        membership: membership({
          standing: async () => ({
            ok: true,
            value: { status: "none", joinPolicy: "approval", admits: false, tabs: ["public"] },
          }),
          join: async (_member, _group, message) => {
            joins.push(message);
            return { ok: true, value: "pending" };
          },
        }),
        joinForms: {
          read: async () => ({ ok: true, value: { rules: [], questions: asked } }),
          write: unusedWrite,
        },
      }),
    );
    const ask = (body: object) =>
      app.handle(
        new Request("http://backend/me/communities/riders.c.unset.test", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
    const shown = ["Why join?", "Where do you\nride?"];
    const answers = ["Fun", "Hills"];
    for (const now of [
      ["Can you ride at night?", "Where do you\nride?"],
      ["Where do you\nride?", "Why join?"],
      ["Why join?"],
      [],
    ]) {
      asked = now;
      const refused = await ask({ questions: shown, answers });
      expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([409, "questions_changed"]);
    }
    expect((await ask({ answers })).status).toBe(422);
    expect(joins).toEqual([]);
    // Line ends are not a change: the page's form sends its own.
    asked = ["Why join?", "Where do you\r\nride?"];
    expect((await ask({ questions: shown, answers })).status).toBe(200);
    expect(joins).toHaveLength(1);
  });

  test("nobody asks to join while the host does not say how the community lets people in", async () => {
    let joins = 0;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        membership: membership({
          standing: async () => ({ ok: true, value: { status: "none", admits: false, tabs: ["public"] } }),
          join: async () => {
            joins += 1;
            return { ok: true, value: "pending" };
          },
        }),
      }),
    );
    const answer = await call(app, "PUT", "/me/communities/riders.c.unset.test");
    expect([answer.status, ((await answer.json()) as { code: string }).code]).toEqual([503, "host_unreachable"]);
    expect(joins).toBe(0);
  });

  test("an open community takes no answers, and its join form is never read", async () => {
    const joins: (string | undefined)[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        membership: membership({
          standing: async () => ({
            ok: true,
            value: { status: "none", joinPolicy: "open", admits: false, tabs: ["public"] },
          }),
          join: async (_member, _group, message) => {
            joins.push(message);
            return { ok: true, value: "member" };
          },
        }),
      }),
    );
    expect((await call(app, "PUT", "/me/communities/riders.c.unset.test")).status).toBe(200);
    expect(joins).toEqual([undefined]);
  });

  test("anyone reads a community's join form; an admin saves it as the group, and others are forbidden", async () => {
    const written: unknown[] = [];
    let allowed = true;
    const joinForms = {
      read: async (group: Did) => {
        expect(group).toBe(GROUP);
        return {
          ok: true,
          value: { rules: [{ title: "Be kind" }], questions: ["Why join?"] },
        } as const;
      },
      write: async (member: Did, group: Did, record: Record<string, unknown>) => {
        written.push([member, group, record]);
        return allowed ? ({ ok: true, value: null } as const) : ({ ok: false, failure: "forbidden" } as const);
      },
    };
    const visitor = internalApi(
      testDeps({
        sessions: { current: async () => null },
        communities: riders,
        joinForms,
      }),
    );
    const read = await call(visitor, "GET", "/communities/riders.c.unset.test/join-form");
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({
      rules: [{ title: "Be kind" }],
      questions: ["Why join?"],
    });
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: ownWrites, communities: riders, joinForms }));
    const save = (target: ReturnType<typeof internalApi>, body: unknown) =>
      target.handle(
        new Request("http://backend/communities/riders.c.unset.test/join-form", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
    expect(
      (
        await save(app, {
          rules: [{ title: " Be kind " }],
          questions: ["Why join?"],
        })
      ).status,
    ).toBe(204);
    expect(written).toEqual([
      [
        ME,
        GROUP,
        {
          $type: "sh.unset.community.joinForm",
          rules: [{ title: "Be kind" }],
          questions: ["Why join?"],
        },
      ],
    ]);
    const long = await save(app, { rules: [], questions: ["q".repeat(121)] });
    expect([long.status, ((await long.json()) as { code: string }).code]).toEqual([400, "invalid_request"]);
    expect((await save(visitor, { rules: [], questions: [] })).status).toBe(401);
    allowed = false;
    expect((await save(app, { rules: [], questions: [] })).status).toBe(403);
    expect(written).toHaveLength(2);
  });

  test("refusals from the host keep their meaning", async () => {
    for (const [failure, status] of [
      ["join_closed", 409],
      ["scope_missing", 403],
      ["session_ended", 401],
      ["host_unreachable", 503],
    ] as const) {
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: ownWrites,
          communities: riders,
          membership: membership({
            standing: async () => ({
              ok: true,
              value: { status: "none", joinPolicy: "open", admits: false, tabs: ["public"] },
            }),
            join: async () => ({ ok: false, failure }),
          }),
        }),
      );
      const response = await call(app, "PUT", "/me/communities/riders.c.unset.test");
      expect(response.status).toBe(status);
      expect(((await problemOf(response)) as { code: string }).code).toBe(failure);
    }
  });

  test("leaving answers no content, and the last admin cannot leave", async () => {
    let lastAdmin = false;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        membership: membership({
          leave: async () => (lastAdmin ? { ok: false, failure: "last_admin" } : { ok: true, value: null }),
        }),
      }),
    );
    expect((await call(app, "DELETE", "/me/communities/riders.c.unset.test")).status).toBe(204);
    lastAdmin = true;
    const refused = await call(app, "DELETE", "/me/communities/riders.c.unset.test");
    expect(refused.status).toBe(409);
    expect(((await problemOf(refused)) as { code: string }).code).toBe("last_admin");
  });

  test("the member list is the host's to give: someone it refuses gets forbidden", async () => {
    let allowed = true;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        membership: membership({
          members: async (_member, _group, from) =>
            allowed
              ? {
                  ok: true,
                  value: {
                    members: [{ did: ME, roles: ["admin", "member"] }],
                    ...(from === "a" ? { cursor: "b" } : {}),
                  },
                }
              : { ok: false, failure: "forbidden" },
        }),
      }),
    );
    const listed = await call(app, "GET", "/communities/riders.c.unset.test/members");
    expect(await listed.json()).toEqual({ data: [{ did: ME, roles: ["admin", "member"] }] });
    const next = await call(app, "GET", "/communities/riders.c.unset.test/members?cursor=a");
    expect(await next.json()).toMatchObject({ cursor: "b" });
    allowed = false;
    expect((await call(app, "GET", "/communities/riders.c.unset.test/members")).status).toBe(403);
  });

  test("an admin lets someone in or turns them down, as the host allows; others are forbidden", async () => {
    const answered: [Did, Did, Did, boolean][] = [];
    let allowed = true;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        membership: membership({
          answer: async (member, group, requester, admit) => {
            answered.push([member, group, requester, admit]);
            return allowed ? { ok: true, value: null } : { ok: false, failure: "forbidden" };
          },
        }),
      }),
    );
    expect((await call(app, "PUT", `/communities/riders.c.unset.test/members/${OTHER}`)).status).toBe(204);
    expect((await call(app, "DELETE", `/communities/riders.c.unset.test/requests/${OTHER}`)).status).toBe(204);
    expect(answered).toEqual([
      [ME, GROUP, OTHER, true],
      [ME, GROUP, OTHER, false],
    ]);
    allowed = false;
    expect((await call(app, "PUT", `/communities/riders.c.unset.test/members/${OTHER}`)).status).toBe(403);
    expect((await call(app, "PUT", "/communities/riders.c.unset.test/members/not-a-did")).status).toBe(404);
    expect(answered).toHaveLength(3);
  });

  test("a request waiting reaches the admin's inbox once, and letting someone in reaches theirs", async () => {
    const ADMIN = parseDid("did:plc:dddddddddddddddddddddddd") as Did;
    const inbox: [Did, string, string | undefined][] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        membership: membership({
          standing: async () => ({
            ok: true,
            value: { status: "none", joinPolicy: "approval", admits: false, tabs: ["public"] },
          }),
          join: async () => ({ ok: true, value: "pending" }),
          answer: async () => ({ ok: true, value: null }),
        }),
        joinForms: { read: async () => ({ ok: true, value: { rules: [], questions: [] } }), write: unusedWrite },
        notices: createCommunityNotices({
          holders: async () => [ADMIN],
          admits: async (member) => member === ADMIN,
          tell: async (to, reason, _group, topic) => {
            inbox.push([to, reason, topic]);
          },
          forget: async () => undefined,
        }),
      }),
    );
    expect((await call(app, "PUT", "/me/communities/riders.c.unset.test")).status).toBe(200);
    await Bun.sleep(0);
    expect(inbox).toEqual([[ADMIN, "community_join_request", "riders.c.unset.test"]]);
    expect((await call(app, "PUT", `/communities/riders.c.unset.test/members/${OTHER}`)).status).toBe(204);
    await Bun.sleep(0);
    expect(inbox).toEqual([
      [ADMIN, "community_join_request", "riders.c.unset.test"],
      [OTHER, "community_accepted", "riders.c.unset.test"],
    ]);
  });

  test("leaving forgets the caller's notification choices for that community", async () => {
    const forgot: [Did, Did][] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        membership: membership({ leave: async () => ({ ok: true, value: null }) }),
        notices: createCommunityNotices({
          holders: async () => [],
          admits: async () => false,
          tell: async () => undefined,
          forget: async (member, group) => {
            forgot.push([member, group]);
          },
        }),
      }),
    );
    expect((await call(app, "DELETE", "/me/communities/riders.c.unset.test")).status).toBe(204);
    await Bun.sleep(0);
    expect(forgot).toEqual([[ME, GROUP]]);
  });

  test("activity lists joins to members, adds waiting requests for admins, and is forbidden to others", async () => {
    let admits = true;
    let member = true;
    let more = false;
    let moreRequests = false;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        membership: membership({
          joined: async () =>
            member
              ? { ok: true, value: { joined: [{ did: ME, createdAt: "2026-12-01T00:00:00.000Z" }], more } }
              : { ok: false, failure: "forbidden" },
          standing: async () => ({
            ok: true,
            value: admits
              ? {
                  status: "member",
                  admits: true,
                  tabs: ["public", "members", "admins"],
                  requests: [{ did: OTHER, createdAt: "2026-12-02T00:00:00.000Z", message: "Hello" }],
                  ...(moreRequests ? { moreRequests: true as const } : {}),
                }
              : { status: "member", admits: false, tabs: ["public", "members"] },
          }),
        }),
      }),
    );
    const read = async () => call(app, "GET", "/communities/riders.c.unset.test/activity");
    expect(await (await read()).json()).toEqual({
      data: [
        { kind: "asked", did: OTHER, at: "2026-12-02T00:00:00.000Z", message: "Hello" },
        { kind: "joined", did: ME, at: "2026-12-01T00:00:00.000Z" },
      ],
    });
    for ([more, moreRequests] of [
      [true, false],
      [false, true],
    ] as const)
      expect(await (await read()).json()).toMatchObject({ limited: true });
    [admits, moreRequests] = [false, false];
    expect(await (await read()).json()).toEqual({
      data: [{ kind: "joined", did: ME, at: "2026-12-01T00:00:00.000Z" }],
    });
    member = false;
    expect((await read()).status).toBe(403);
  });

  describe("the people in a community", () => {
    const person = (letter: string) => parseDid(`did:plc:${letter.repeat(24)}`) as Did;
    const [VERIFIED, LAPSED, LOST, SLOW] = [person("d"), person("e"), person("f"), person("g")];
    const verdicts = new Map<Did, HandleVerdict>([
      [VERIFIED, { status: "verified", handle: "dee.unset.test" as Handle }],
      [LAPSED, { status: "last_known", handle: "eve.unset.test" as Handle }],
      [LOST, { status: "invalid" }],
    ]);
    const everyone = [VERIFIED, LAPSED, LOST, SLOW];
    const at = "2026-12-01T00:00:00.000Z";
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        // The slow one's name never comes: anyone can put a host that hangs behind theirs.
        memberHandle: (did) => {
          const verdict = verdicts.get(did);
          return verdict === undefined ? new Promise(() => undefined) : Promise.resolve(verdict);
        },
        membership: membership({
          members: async () => ({ ok: true, value: { members: everyone.map((did) => ({ did, roles: ["member"] })) } }),
          joined: async () => ({
            ok: true,
            value: { joined: everyone.map((did) => ({ did, createdAt: at })), more: false },
          }),
          standing: async () => ({
            ok: true,
            value: {
              status: "member",
              admits: true,
              tabs: ["public", "members", "admins"],
              requests: everyone.map((did) => ({ did, createdAt: at })),
            },
          }),
        }),
      }),
    );
    /** Each person as an answer names them: `handle` is checked, `lastHandle` is words only. */
    const named = [
      { did: VERIFIED, handle: "dee.unset.test" },
      { did: LAPSED, lastHandle: "eve.unset.test" },
      { did: LOST },
      { did: SLOW },
    ];
    const read = async (path: string) => (await call(app, "GET", path)).json();

    test("are all listed, each under the handle that verifies now or by DID", async () => {
      expect(await read("/communities/riders.c.unset.test/members")).toEqual({
        data: named.map((each) => ({ ...each, roles: ["member"] })),
      });
    });

    test("are left out while the host of their account does not serve it, without a word, and are let in by nobody", async () => {
      const admitted: Did[] = [];
      const port = membership({
        members: async () => ({
          ok: true,
          value: { members: [VERIFIED, LAPSED].map((did) => ({ did, roles: ["member"] })), cursor: "next" },
        }),
        joined: async () => ({
          ok: true,
          value: { joined: [VERIFIED, LAPSED].map((did) => ({ did, createdAt: at })), more: false },
        }),
        standing: async () => ({
          ok: true,
          value: {
            status: "member",
            admits: true,
            tabs: ["public", "members", "admins"],
            requests: [VERIFIED, LAPSED].map((did) => ({ did, createdAt: at })),
          },
        }),
        answer: async (_member, _group, requester) => (admitted.push(requester), { ok: true, value: null }),
      });
      const away = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: ownWrites,
          communities: riders,
          memberHandle: async (did) => verdicts.get(did) ?? { status: "invalid" },
          membership: port,
          inactiveAmong: async (dids) => new Set(dids.filter((did) => did === LAPSED)),
        }),
      );
      const riding = "/communities/riders.c.unset.test";
      const answer = async (path: string) => (await call(away, "GET", path)).json();
      const dee = { did: VERIFIED, handle: "dee.unset.test" };
      expect(await answer(`${riding}/members`)).toEqual({ data: [{ ...dee, roles: ["member"] }], cursor: "next" });
      expect(((await answer(`/me${riding}`)) as { requests: unknown }).requests).toEqual([{ ...dee, createdAt: at }]);
      expect(await answer(`${riding}/activity`)).toEqual({
        data: [
          { kind: "joined", ...dee, at },
          { kind: "asked", ...dee, at },
        ],
      });
      expect((await call(away, "PUT", `${riding}/members/${LAPSED}`)).status).toBe(403);
      // Turning them down only takes away.
      expect((await call(away, "DELETE", `${riding}/requests/${LAPSED}`)).status).toBe(204);
      expect(admitted).toEqual([LAPSED]);
      expect((await call(away, "PUT", `${riding}/members/${VERIFIED}`)).status).toBe(204);
    });

    test("are not named to someone whose own account is inactive, who may still see where they stand to leave", async () => {
      const as = async (decision: "allow" | "deny" | "unavailable") => {
        const app = internalApi(
          testDeps({
            sessions: signedIn,
            authorizer: { may: () => Promise.resolve(decision) },
            communities: riders,
            memberHandle: async (did) => verdicts.get(did) ?? { status: "invalid" },
            membership: membership({
              standing: async () => ({
                ok: true,
                value: {
                  status: "member",
                  admits: true,
                  tabs: ["public"],
                  requests: [{ did: VERIFIED, createdAt: at }],
                },
              }),
            }),
          }),
        );
        const answer = await call(app, "GET", "/me/communities/riders.c.unset.test");
        expect(answer.status).toBe(200);
        return (await answer.json()) as Record<string, unknown>;
      };
      expect(await as("allow")).toMatchObject({ status: "member", admits: true, requests: [{ did: VERIFIED }] });
      for (const decision of ["deny", "unavailable"] as const) {
        const standing = await as(decision);
        expect(standing).toMatchObject({ status: "member", admits: false });
        expect(standing).not.toHaveProperty("requests");
        expect(standing).not.toHaveProperty("moreRequests");
      }
    });

    test("cannot be listed while nobody can say who is away", async () => {
      const unsure = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: ownWrites,
          communities: riders,
          membership: membership({
            members: async () => ({ ok: true, value: { members: [{ did: VERIFIED, roles: ["member"] }] } }),
          }),
          inactiveAmong: () => Promise.reject(new Error("the database is down")),
        }),
      );
      expect((await call(unsure, "GET", "/communities/riders.c.unset.test/members")).status).toBe(500);
    });

    test("are named so in the requests waiting and in the activity too", async () => {
      const standing = (await read("/me/communities/riders.c.unset.test")) as { requests: unknown };
      expect(standing.requests).toEqual(named.map((each) => ({ ...each, createdAt: at })));
      const activity = (await read("/communities/riders.c.unset.test/activity")) as { data: { kind: string }[] };
      for (const kind of ["joined", "asked"])
        expect(activity.data.filter((entry) => entry.kind === kind).toReversed()).toEqual(
          named.map((each) => ({ kind, ...each, at })),
        );
    });
  });

  test("activity says the host is unreachable rather than showing nothing", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        membership: membership({
          joined: async () => ({ ok: false, failure: "host_unreachable" }),
          members: async () => ({ ok: false, failure: "host_unreachable" }),
          standing: async () => ({ ok: false, failure: "host_unreachable" }),
        }),
      }),
    );
    expect((await call(app, "GET", "/communities/riders.c.unset.test/activity")).status).toBe(503);
  });

  test("while the host does not say where someone stands, no activity is shown and nobody joins past the questions", async () => {
    let joins = 0;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        membership: membership({
          joined: async () => ({
            ok: true,
            value: { joined: [{ did: ME, createdAt: "2026-12-01T10:00:00.000Z" }], more: false },
          }),
          standing: async () => ({ ok: false, failure: "host_unreachable" }),
          join: async () => {
            joins += 1;
            return { ok: true, value: "pending" };
          },
        }),
      }),
    );
    expect((await call(app, "GET", "/communities/riders.c.unset.test/activity")).status).toBe(503);
    expect((await call(app, "PUT", "/me/communities/riders.c.unset.test")).status).toBe(503);
    expect(joins).toBe(0);
  });

  test("activity orders joins and requests by when they happened, whatever form the host wrote the time in", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        membership: membership({
          joined: async () => ({
            ok: true,
            value: { joined: [{ did: ME, createdAt: "2026-12-01T10:00:00.000Z" }], more: false },
          }),
          members: async () => ({ ok: true, value: { members: [] } }),
          standing: async () => ({
            ok: true,
            value: {
              status: "member",
              admits: true,
              tabs: ["public", "members", "admins"],
              requests: [{ did: OTHER, createdAt: "2026-12-01T09:00:00Z" }],
            },
          }),
        }),
      }),
    );
    const body = (await (await call(app, "GET", "/communities/riders.c.unset.test/activity")).json()) as {
      data: unknown[];
    };
    expect(body.data).toEqual([
      { kind: "joined", did: ME, at: "2026-12-01T10:00:00.000Z" },
      { kind: "asked", did: OTHER, at: "2026-12-01T09:00:00.000Z" },
    ]);
  });

  test("an admin's picture draft becomes the community's avatar; an old draft or a forbidden admin is refused", async () => {
    const DRAFT_ID = "8f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e2f";
    const WEBP = new Uint8Array([1, 2, 3]);
    const set: [Did, Did, Uint8Array | null, string][] = [];
    const saved: unknown[] = [];
    let answer:
      | { ok: true; value: null }
      | { ok: false; failure: "forbidden" }
      | { ok: false; code: "image_limit" | "conflict" } = { ok: true, value: null };
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        images: {
          draft: async (did, id) =>
            did === ME && id === DRAFT_ID
              ? { webp: WEBP, width: 1, height: 1, saved: async () => void saved.push([did, id]) }
              : undefined,
        },
        membership: membership({
          avatar: async () => ({ ok: true, value: { cid: "about-1", avatar: "file-1" } }),
          setAvatar: async (member, group, webp, cid) => {
            set.push([member, group, webp, cid]);
            return answer;
          },
        }),
      }),
    );
    const put = (draft: string) =>
      app.handle(
        new Request("http://backend/communities/riders.c.unset.test/avatar", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ draft, cid: "about-1" }),
        }),
      );
    const read = await app.handle(new Request("http://backend/communities/riders.c.unset.test/avatar"));
    expect([read.status, await read.json()]).toEqual([200, { cid: "about-1", avatar: "file-1" }]);
    expect((await put(DRAFT_ID)).status).toBe(204);
    const gone = await put("0f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e2f");
    expect([gone.status, ((await gone.json()) as { code: string }).code]).toEqual([404, "image_draft_missing"]);
    answer = { ok: false, code: "image_limit" };
    expect((await put(DRAFT_ID)).status).toBe(429);
    answer = { ok: false, failure: "forbidden" };
    expect((await put(DRAFT_ID)).status).toBe(403);
    const remove = (query: string) =>
      app.handle(new Request(`http://backend/communities/riders.c.unset.test/avatar${query}`, { method: "DELETE" }));
    expect((await remove("?cid=about-1")).status).toBe(403);
    answer = { ok: false, code: "conflict" };
    for (const late of [await put(DRAFT_ID), await remove("?cid=about-1")])
      expect([late.status, ((await late.json()) as { code: string }).code]).toEqual([409, "conflict"]);
    // One that names no version changes nothing, whatever the group would answer.
    answer = { ok: true, value: null };
    expect((await remove("")).status).toBe(409);
    // Only the draft that became the avatar.
    expect(saved).toEqual([[ME, DRAFT_ID]]);
    expect(set).toEqual([
      [ME, GROUP, WEBP, "about-1"],
      [ME, GROUP, WEBP, "about-1"],
      [ME, GROUP, WEBP, "about-1"],
      [ME, GROUP, null, "about-1"],
      [ME, GROUP, WEBP, "about-1"],
      [ME, GROUP, null, "about-1"],
    ]);
  });

  test("an avatar change has one time, from its first look at the community to its last wait", async () => {
    const ends: (number | undefined)[] = [];
    const seen = () => ends.push(changeTime()?.deadlineAt);
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: async () => {
          seen();
          return riders();
        },
        tabLease: {
          run: (_name, save) => {
            seen();
            return save();
          },
          guard: (store) => store,
        },
        membership: membership({
          setAvatar: async () => {
            seen();
            return { ok: true, value: null };
          },
        }),
      }),
    );
    const removed = await app.handle(
      new Request("http://backend/communities/riders.c.unset.test/avatar?cid=about-1", { method: "DELETE" }),
    );
    expect(removed.status).toBe(204);
    expect(ends).toHaveLength(3);
    expect(typeof ends[0]).toBe("number");
    expect(new Set(ends).size).toBe(1);
  });

  test("avatar changes sent at once take turns, so only the first is made over the version both name", async () => {
    let stored = "about-1";
    let turn: Promise<unknown> = Promise.resolve();
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        tabLease: {
          run: (name, save) => {
            expect(name).toBe(`${GROUP} about`);
            const next = turn.then(save);
            turn = next;
            return next;
          },
          guard: (repo) => repo,
        },
        membership: membership({
          setAvatar: async (_member, _group, _webp, cid) => {
            if (cid !== stored) return { ok: false, code: "conflict" };
            await Bun.sleep(1);
            stored = "about-2";
            return { ok: true, value: null };
          },
        }),
      }),
    );
    const remove = () =>
      app.handle(
        new Request("http://backend/communities/riders.c.unset.test/avatar?cid=about-1", { method: "DELETE" }),
      );
    const answers = await Promise.all([remove(), remove()]);
    expect(answers.map(({ status }) => status).sort()).toEqual([204, 409]);
  });

  test("an admin changes how people join, as the group; one the host lets write nothing there is forbidden", async () => {
    const changed: [Did, Did, string][] = [];
    let allowed = true;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        membership: membership({
          setJoinPolicy: async (member, group, joinPolicy) => {
            changed.push([member, group, joinPolicy]);
            return allowed ? { ok: true, value: null } : { ok: false, failure: "forbidden" };
          },
        }),
      }),
    );
    const patch = (body: unknown) =>
      app.handle(
        new Request("http://backend/communities/riders.c.unset.test", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
    expect((await patch({ joinPolicy: "approval" })).status).toBe(204);
    expect((await patch({ joinPolicy: "anyone" })).status).toBe(422);
    expect((await patch({})).status).toBe(422);
    allowed = false;
    const refused = await patch({ joinPolicy: "invite" });
    expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([403, "forbidden"]);
    expect(changed).toEqual([
      [ME, GROUP, "approval"],
      [ME, GROUP, "invite"],
    ]);
  });

  test("an unknown community and no group host each say so", async () => {
    const unknown = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: async () => ({ ok: false, reason: "not_found" }),
      }),
    );
    expect((await call(unknown, "GET", "/me/communities/nobody.c.unset.test")).status).toBe(404);
    const none = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: undefined,
        membership: undefined,
      }),
    );
    const response = await call(none, "GET", "/me/communities/riders.c.unset.test");
    expect(response.status).toBe(503);
    expect(((await problemOf(response)) as { code: string }).code).toBe("communities_unavailable");
  });

  const DRAFT = "8f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e2f";
  test.each([
    ["PATCH", "/communities/riders.c.unset.test", { joinPolicy: "open" }],
    ["GET", "/communities/riders.c.unset.test/avatar"],
    ["PUT", "/communities/riders.c.unset.test/avatar", { draft: DRAFT, cid: "about-1" }],
    ["DELETE", "/communities/riders.c.unset.test/avatar?cid=about-1"],
    ["PUT", "/communities/riders.c.unset.test/join-form", { rules: [], questions: [] }],
    ["GET", "/me/communities/riders.c.unset.test"],
    ["PUT", "/me/communities/riders.c.unset.test"],
    ["DELETE", "/me/communities/riders.c.unset.test"],
    ["PUT", `/communities/riders.c.unset.test/members/${OTHER}`],
    ["DELETE", `/communities/riders.c.unset.test/requests/${OTHER}`],
    ["GET", "/communities/riders.c.unset.test/activity"],
    ["GET", "/communities/riders.c.unset.test/members"],
    ["GET", "/communities/riders.c.unset.test/tabs/members/documents"],
    ["GET", "/communities/riders.c.unset.test/tabs/members/pictures"],
    ["PATCH", "/communities/riders.c.unset.test/tabs/members/documents", { documents: [] }],
  ] as const)("%s %s says which: no group host, no such community, or a host out of reach", async (...route) => {
    const [method, path, body] = route;
    const answered = async (deps: Parameters<typeof testDeps>[0]) => {
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: ownWrites,
          images: {
            draft: async () => ({ webp: new Uint8Array(), width: 1, height: 1, saved: async () => undefined }),
          },
          ...deps,
        }),
      );
      const response = await app.handle(
        new Request(`http://backend${path}`, {
          method,
          ...(body === undefined
            ? {}
            : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
        }),
      );
      return [response.status, await problemOf(response)];
    };
    const problem = (status: number, title: string, code: string) => [
      status,
      { type: "about:blank", title, status, code },
    ];
    expect(await answered({ communities: undefined })).toEqual(
      problem(503, "Service Unavailable", "communities_unavailable"),
    );
    expect(await answered({ communities: async () => ({ ok: false, reason: "not_found" }) })).toEqual(
      problem(404, "Not Found", "not_found"),
    );
    expect(await answered({ communities: async () => ({ ok: false, reason: "unavailable" }) })).toEqual(
      problem(503, "Service Unavailable", "host_unreachable"),
    );
  });

  test("the Public tab is open to anyone; the Members and Admins tabs are read as the caller", async () => {
    const read: unknown[] = [];
    const card = {
      sourceUri: "at://x",
      kind: "text",
      text: "Welcome.",
    } as const;
    const tabs = async (group: Did, tab: unknown) => {
      read.push([group, tab]);
      return { ok: true, value: [card] } as const;
    };
    const visitor = internalApi(
      testDeps({
        sessions: { current: async () => null },
        communities: riders,
        tabs,
      }),
    );
    const open = await call(visitor, "GET", "/communities/riders.c.unset.test/tabs/public");
    expect(open.status).toBe(200);
    expect(await open.json()).toEqual({
      cards: [{ kind: "text", text: "Welcome." }],
    });
    const member = internalApi(testDeps({ sessions: signedIn, authorizer: ownWrites, communities: riders, tabs }));
    expect((await call(member, "GET", "/communities/riders.c.unset.test/tabs/members")).status).toBe(200);
    expect((await call(member, "GET", "/communities/riders.c.unset.test/tabs/admins")).status).toBe(200);
    expect((await call(member, "GET", "/communities/riders.c.unset.test/tabs/owners")).status).toBe(422);
    expect(read).toEqual([
      [GROUP, { tab: "public" }],
      [GROUP, { tab: "members", member: ME }],
      [GROUP, { tab: "admins", member: ME }],
    ]);
  });

  test("a caller the host does not let read a role tab is forbidden", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        tabs: async () => ({ ok: false, failure: "forbidden" }),
      }),
    );
    for (const tab of ["members", "admins"]) {
      const response = await call(app, "GET", `/communities/riders.c.unset.test/tabs/${tab}`);
      expect(response.status).toBe(403);
      expect(((await response.json()) as { code: string }).code).toBe("forbidden");
    }
  });

  test("a tab is edited as the group, and a member the host lets write nothing there is forbidden", async () => {
    const asked: unknown[] = [];
    const written: unknown[] = [];
    const repo: CardRepo = {
      latestCommit: async () => ({ ok: true, cid: "space" }),
      loadPage: async () => ({ ok: true, value: null }),
      loadCard: async () => ({ ok: false, failure: "not_found" }),
      listRecords: async () => ({ ok: true, records: [] }),
      allocateRkey: () => "3jzfcijpj2z2a",
      uploadPicture: async () => ({ ok: false, failure: "failed" }),
      recordCid: async () => "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi",
      applyWrites: async (_did, writes) => {
        written.push(writes);
        return {
          ok: true,
          records: [
            {
              rkey: "3jzfcijpj2z2a",
              cid: "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi",
            },
          ],
        };
      },
    };
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        tabStore: async (member, group, tab) => {
          asked.push([member, group, tab]);
          return tab === "public" ? { ok: true, value: repo } : { ok: false, failure: "forbidden" };
        },
      }),
    );
    const save = (tab: string) =>
      app.handle(
        new Request(`http://backend/communities/riders.c.unset.test/tabs/${tab}/documents`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            documents: [{ rkey: "", cid: "", key: "3jzfcijpj2z2k", text: "Welcome." }],
          }),
        }),
      );
    const saved = await save("public");
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { saved: unknown[] }).saved).toHaveLength(1);
    expect(written).toHaveLength(1);
    expect((await save("members")).status).toBe(403);
    expect((await call(app, "GET", "/communities/riders.c.unset.test/tabs/members/documents")).status).toBe(403);
    expect(asked).toEqual([
      [ME, GROUP, "public"],
      [ME, GROUP, "members"],
      [ME, GROUP, "members"],
    ]);
  });

  test("a picture on a tab is the admin's own draft, uploaded as the group, and the host's limit is said", async () => {
    const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
    const BLOB_CID = "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
    const FILE = { $type: "blob", ref: { $link: BLOB_CID }, mimeType: "image/webp", size: 3 } as const;
    const draftsAsked: unknown[] = [];
    const draftsSaved: unknown[] = [];
    const written: { collection: string; record: unknown }[][] = [];
    let upload: CardRepo["uploadPicture"] = async () => ({ ok: true, file: FILE });
    const repo: CardRepo = {
      latestCommit: async () => ({ ok: true, cid: "space" }),
      loadPage: async () => ({ ok: true, value: null }),
      loadCard: async () => ({ ok: false, failure: "not_found" }),
      listRecords: async () => ({ ok: true, records: [] }),
      allocateRkey: () => "3jzfcijpj2z2b",
      uploadPicture: (...args) => upload(...args),
      recordCid: async () => CID,
      applyWrites: async (_did, writes) => {
        written.push(writes.map((write) => ({ collection: write.collection, record: write.record })));
        return { ok: true, records: writes.map((write) => ({ rkey: write.rkey, cid: CID })) };
      },
    };
    const base = testDeps();
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        tabStore: async () => ({ ok: true, value: repo }),
        images: {
          ...base.images,
          draft: async (did: Did, id: string) => {
            draftsAsked.push([did, id]);
            return id === "8f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e2f"
              ? {
                  webp: new Uint8Array([82, 73, 70]),
                  width: 640,
                  height: 480,
                  saved: async () => void draftsSaved.push([did, id]),
                }
              : undefined;
          },
        },
      }),
    );
    const save = () =>
      app.handle(
        new Request("http://backend/communities/riders.c.unset.test/tabs/public/documents", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            documents: [
              {
                rkey: "",
                cid: "",
                key: "3jzfcijpj2z2k",
                content: { kind: "pictures", images: [{ draft: "8f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e2f", alt: "Ride" }] },
              },
            ],
          }),
        }),
      );
    const saved = await save();
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { saved: unknown[] }).saved).toHaveLength(1);
    expect(draftsAsked).toEqual([[ME, "8f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e2f"]]);
    expect(written[0]?.map((write) => write.collection)).toContain("sh.unset.embed.image");
    upload = async () => ({ ok: false, code: "image_limit" });
    const limited = (await (await save()).json()) as { refused: unknown[] };
    expect(limited.refused).toEqual([{ rkey: "", index: 0, code: "image_limit", field: "images/0" }]);
    expect(draftsSaved).toEqual([[ME, "8f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e2f"]]);
  });

  test("a tab's pictures are listed for an admin the host lets write there, and refused to anyone else", async () => {
    const image = (width: number) => ({
      $type: "sh.unset.embed.image",
      image: {
        $type: "blob",
        ref: { $link: "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku" },
        mimeType: "image/webp",
        size: 10,
      },
      aspectRatio: { width, height: 3 },
      createdAt: "2026-12-10T12:00:00.000Z",
    });
    const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
    const listedOf: string[] = [];
    const repo = {
      listRecords: async (_did: Did, collection: string) => {
        listedOf.push(collection);
        return {
          ok: true,
          records: [
            { rkey: "3jzfcijpj2z2b", cid: CID, value: image(4) },
            { rkey: "3jzfcijpj2z2a", cid: CID, value: { $type: "sh.unset.embed.image" } },
          ],
        } as const;
      },
    } as unknown as CardRepo;
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: ownWrites,
        communities: riders,
        tabStore: async (_member, _group, tab) =>
          tab === "public" ? { ok: true, value: repo } : { ok: false, failure: "forbidden" },
      }),
    );
    const listed = await call(app, "GET", "/communities/riders.c.unset.test/tabs/public/pictures");
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({
      did: GROUP,
      data: [{ rkey: "3jzfcijpj2z2b", cid: CID, width: 4, height: 3 }],
    });
    expect(listedOf).toEqual(["sh.unset.embed.image"]);
    expect((await call(app, "GET", "/communities/riders.c.unset.test/tabs/members/pictures")).status).toBe(403);
  });
});

describe("founding a community", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };
  const allowed = { may: async () => "allow" as const };
  type Found = NonNullable<NonNullable<Parameters<typeof testDeps>[0]>["found"]>;
  const founding = (found: (member: Did, community: Parameters<Found>[1]) => ReturnType<Found>): Found =>
    Object.assign(found, { handleDomain: async () => ".c.unset.test" });
  const post = (app: ReturnType<typeof internalApi>, body: unknown) =>
    app.handle(
      new Request("http://backend/communities", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  test("anyone may ask what follows a community's name in its handle", async () => {
    let domain: string | undefined = ".c.unset.test";
    const app = internalApi(
      testDeps({
        sessions: { current: async () => null },
        found: Object.assign(async () => ({ ok: false, failure: "failed" }) as const, {
          handleDomain: async () => domain,
        }),
      }),
    );
    const response = await app.handle(new Request("http://backend/communities/handle-domain"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ domain: ".c.unset.test" });
    domain = undefined;
    expect((await app.handle(new Request("http://backend/communities/handle-domain"))).status).toBe(503);
  });

  test("founds it for the caller and answers its DID and handle", async () => {
    const asked: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        found: founding(async (member, community) => {
          asked.push([member, community]);
          return { ok: true, did: GROUP, handle: "riders.c.unset.test" };
        }),
      }),
    );
    const response = await post(app, {
      name: "riders",
      displayName: " Riders ",
      description: "  ",
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      did: GROUP,
      handle: "riders.c.unset.test",
    });
    expect(asked).toEqual([[ME, { name: "riders", displayName: "Riders", joinPolicy: "open" }]]);
  });

  test("a new member cannot found one, an unknown standing is trust_unavailable, and neither reaches the host", async () => {
    const asked: unknown[] = [];
    const app = (answer: "limited" | "unavailable") =>
      internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          trust: {
            ...testDeps().trust,
            allow: async (_did, action) => (asked.push(action), answer),
          },
          found: founding(async () => expect.unreachable()),
        }),
      );
    const limited = await post(app("limited"), {
      name: "riders",
      displayName: "Riders",
    });
    expect([limited.status, ((await limited.json()) as { code: string }).code]).toEqual([403, "new_member_limit"]);
    const unknown = await post(app("unavailable"), {
      name: "riders",
      displayName: "Riders",
    });
    expect([unknown.status, ((await unknown.json()) as { code: string }).code]).toEqual([503, "trust_unavailable"]);
    expect(asked).toEqual(["found", "found"]);
  });

  test("the founder picks how people join; anything but the three ways never reaches the host", async () => {
    const asked: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        found: founding(async (_member, community) => {
          asked.push(community.joinPolicy);
          return { ok: true, did: GROUP, handle: "riders.c.unset.test" };
        }),
      }),
    );
    for (const joinPolicy of ["approval", "invite"])
      expect((await post(app, { name: "riders", displayName: "Riders", joinPolicy })).status).toBe(201);
    expect(
      (
        await post(app, {
          name: "riders",
          displayName: "Riders",
          joinPolicy: "closed",
        })
      ).status,
    ).toBe(422);
    expect(asked).toEqual(["approval", "invite"]);
  });

  test("a taken handle, a refused admission and an old grant each say so", async () => {
    for (const [failure, status, code] of [
      ["handle_taken", 409, "handle_taken"],
      ["not_allowed", 403, "not_allowed"],
      ["scope_missing", 403, "scope_missing"],
      ["host_unreachable", 503, "host_unreachable"],
      ["failed", 502, "failed"],
      ["incomplete", 502, "incomplete"],
    ] as const) {
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          found: founding(async () => ({ ok: false, failure })),
        }),
      );
      const response = await post(app, {
        name: "riders",
        displayName: "Riders",
      });
      expect(response.status).toBe(status);
      expect(((await problemOf(response)) as { code: string }).code).toBe(code);
    }
  });

  test("a reserved handle or name never reaches the host, unless an official account founds it", async () => {
    const founded = founding(async () => ({
      ok: true as const,
      did: GROUP,
      handle: "unset-help.c.unset.test",
    }));
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed, found: founded }));
    const taken = await post(app, {
      name: "unset-help",
      displayName: "Riders",
    });
    expect([taken.status, ((await problemOf(taken)) as { code: string }).code]).toEqual([409, "handle_taken"]);
    const named = await post(app, {
      name: "riders",
      displayName: "Unset Support",
    });
    expect([named.status, ((await problemOf(named)) as { code: string }).code]).toEqual([400, "name_reserved"]);
    const official = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        found: founded,
        official: (did) => did === ME,
      }),
    );
    expect(
      (
        await post(official, {
          name: "unset-help",
          displayName: "Unset Support",
        })
      ).status,
    ).toBe(201);
  });

  test("without a group host nothing is founded", async () => {
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed, found: undefined }));
    const response = await post(app, { name: "riders", displayName: "Riders" });
    expect(response.status).toBe(503);
    expect(((await problemOf(response)) as { code: string }).code).toBe("communities_unavailable");
  });

  test("a name or description longer than the host takes never reaches it, counted in characters a person sees", async () => {
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed }));
    expect((await post(app, { name: "riders", displayName: "r".repeat(65) })).status).toBe(400);
    expect(
      (
        await post(app, {
          name: "riders",
          displayName: "Riders",
          description: "d".repeat(301),
        })
      ).status,
    ).toBe(400);
    expect((await post(app, { name: "riders", displayName: "   " })).status).toBe(400);
    // 58 families of four are 58 characters a person sees, though 638 UTF-16 code units.
    const families = "👨‍👩‍👧‍👦".repeat(58);
    const accepted = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        found: founding(async () => ({
          ok: true,
          did: GROUP,
          handle: "riders.c.unset.test",
        })),
      }),
    );
    expect((await post(accepted, { name: "riders", displayName: families })).status).toBe(201);
  });

  test("a name that is no DNS label never reaches the host", async () => {
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed }));
    for (const name of ["", "Riders", "-riders", "rid.ers"]) {
      expect((await post(app, { name, displayName: "Riders" })).status).toBe(422);
    }
  });

  test("a denied or unanswered check founds nothing", async () => {
    for (const may of [async () => "deny" as const, async () => "unavailable" as const]) {
      const app = internalApi(testDeps({ sessions: signedIn, authorizer: { may } }));
      expect([403, 503]).toContain((await post(app, { name: "riders", displayName: "Riders" })).status);
    }
    const anonymous = internalApi(testDeps({ sessions: { current: async () => null } }));
    expect((await post(anonymous, { name: "riders", displayName: "Riders" })).status).toBe(401);
  });
});
