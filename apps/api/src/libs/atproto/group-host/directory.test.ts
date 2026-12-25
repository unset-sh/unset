import { describe, expect, spyOn, test } from "bun:test";
import { Secret } from "@unset-sh/server-kit";
import { inChangeTime } from "../../../shared/change-time.ts";
import { type Did, parseDid } from "../../../shared/identity/index.ts";
import { loadServiceIdentity } from "../service-identity.ts";
import { createGroupDirectory } from "./directory.ts";
import type { HostedGroups } from "./hosted.ts";

const HOST = "did:web:groups.unset.test";
const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;
const loaded = await loadServiceIdentity("https://unset.test", new Secret("1f".repeat(32)));
if (loaded === undefined) throw new Error("no identity");
const identity = loaded;
const decode = (jwt: string) => JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString()) as unknown;

const ours: HostedGroups = async () => ({ ok: true, handle: "riders.c.unset.test" });

function directory(
  host: (path: string, query: URLSearchParams) => Response | Promise<Response>,
  hosted: HostedGroups = ours,
) {
  const asked: { path: string; auth: string | null }[] = [];
  const community = createGroupDirectory({
    url: new URL("https://groups.unset.test"),
    did: HOST,
    identity,
    hosted,
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      asked.push({ path: url.pathname, auth: new Headers(init?.headers).get("authorization") });
      return host(url.pathname, url.searchParams);
    },
  });
  return { community, asked };
}

const resolves = (path: string, query: URLSearchParams) =>
  path === "/xrpc/com.atproto.identity.resolveHandle"
    ? query.get("handle") === "riders.c.unset.test"
      ? Response.json({ did: GROUP })
      : Response.json({ error: "HandleNotFound" }, { status: 400 })
    : undefined;

/** Runs `work` with every time limit a hundredth as long. */
async function hurried<T>(work: () => Promise<T>): Promise<T> {
  const real = AbortSignal.timeout.bind(AbortSignal);
  const limits = spyOn(AbortSignal, "timeout").mockImplementation((ms) => real(ms / 100));
  try {
    return await work();
  } finally {
    limits.mockRestore();
  }
}

describe("a community as anyone sees it", () => {
  test("a name is shown without direction controls, and one of nothing else as the handle", async () => {
    for (const [stored, shown] of [
      ["\u202Etesnu", "tesnu"],
      ["Ri\u2066ders\u2069", "Riders"],
      ["\u200B\u202E", "riders.c.unset.test"],
    ] as const) {
      const { community } = directory(
        (path, query) =>
          resolves(path, query) ??
          Response.json({ group: { did: query.get("group"), handle: "riders.c.unset.test", displayName: stored } }),
      );
      expect(await community("riders.c.unset.test")).toMatchObject({
        ok: true,
        community: { about: { displayName: shown } },
      });
    }
  });

  test("its about record and avatar CID, asked for by unset itself, for this host and getGroup", async () => {
    const { community, asked } = directory(
      (path, query) =>
        resolves(path, query) ??
        Response.json({
          group: {
            did: query.get("group"),
            handle: "riders.c.unset.test",
            displayName: "Riders",
            description: "We ride.",
            avatar: "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku",
          },
        }),
    );
    expect(await community("riders.c.unset.test")).toEqual({
      ok: true,
      community: {
        did: GROUP,
        handle: "riders.c.unset.test",
        about: {
          displayName: "Riders",
          description: "We ride.",
          avatar: "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku",
        },
      },
    });
    const get = asked.find((call) => call.path === "/xrpc/org.atgrp.internal.getGroup");
    expect(decode(get?.auth?.replace("Bearer ", "") ?? "")).toMatchObject({
      iss: "did:web:unset.test",
      aud: HOST,
      lxm: "org.atgrp.internal.getGroup",
    });
  });

  test("a members-only community shows only who it is", async () => {
    const { community } = directory(
      (path, query) => resolves(path, query) ?? Response.json({ group: { did: GROUP, handle: "riders.c.unset.test" } }),
    );
    expect(await community("riders.c.unset.test")).toEqual({
      ok: true,
      community: { did: GROUP, handle: "riders.c.unset.test" },
    });
  });

  test("a handle the host does not name, a group it does not hold or one switched off is not found", async () => {
    const missing = directory((path, query) => resolves(path, query) ?? new Response(null, { status: 500 }));
    expect(await missing.community("someone.example.com")).toEqual({ ok: false, reason: "not_found" });
    expect(missing.asked.map((call) => call.path)).toEqual(["/xrpc/com.atproto.identity.resolveHandle"]);

    const unheld = directory(() => Response.json({ error: "GroupNotFound" }, { status: 400 }));
    expect(await unheld.community(GROUP)).toEqual({ ok: false, reason: "not_found" });

    const off = directory(() =>
      Response.json({ group: { did: GROUP, handle: "riders.c.unset.test", deactivated: true } }),
    );
    expect(await off.community(GROUP)).toEqual({ ok: false, reason: "not_found" });
  });

  test("a host that fails or can't be reached is unavailable", async () => {
    const failing = directory(() => new Response(null, { status: 502 }));
    expect(await failing.community(GROUP)).toEqual({ ok: false, reason: "unavailable" });
    const unreachable = createGroupDirectory({
      url: new URL("https://groups.unset.test"),
      did: HOST,
      identity,
      hosted: ours,
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    expect(await unreachable("riders.c.unset.test")).toEqual({ ok: false, reason: "unavailable" });
  });

  test("a DID or handle that is not this host's, whatever the host answers for it, is no community", async () => {
    const other = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
    const host = (path: string) =>
      path.endsWith("resolveHandle")
        ? Response.json({ did: other })
        : Response.json({ group: { did: other, handle: "someone.example.com", displayName: "Someone" } });
    const elsewhere = directory(host, async () => ({ ok: false, reason: "not_found" }));
    for (const actor of ["someone.example.com", other])
      expect(await elsewhere.community(actor)).toEqual({ ok: false, reason: "not_found" });
    // The group is the host's, under another handle than the one asked for.
    expect(await directory(host).community("someone.example.com")).toEqual({ ok: false, reason: "not_found" });
  });

  test("the handle shown is the verified one, and while it cannot be checked the community is unavailable", async () => {
    const host = () => Response.json({ group: { did: GROUP, handle: "someone.example.com" } });
    expect(await directory(host).community(GROUP)).toEqual({
      ok: true,
      community: { did: GROUP, handle: "riders.c.unset.test" },
    });
    const unheard = directory(host, async () => ({ ok: false, reason: "unavailable" }));
    expect(await unheard.community(GROUP)).toEqual({ ok: false, reason: "unavailable" });
  });

  test("a host slow to resolve the name leaves no time to ask for the group", async () => {
    const slow = () =>
      directory(async (path, query) => {
        await Bun.sleep(150);
        return resolves(path, query) ?? Response.json({ group: { did: GROUP } });
      });
    const [own, callers] = [slow(), slow()];
    expect(await hurried(() => own.community("riders.c.unset.test"))).toEqual({ ok: false, reason: "unavailable" });
    // The time of the read or change it is part of counts too.
    const within = inChangeTime(() => callers.community("riders.c.unset.test"), 100);
    expect(await within).toEqual({ ok: false, reason: "unavailable" });
    for (const { asked } of [own, callers])
      expect(asked.map(({ path }) => path)).toEqual(["/xrpc/com.atproto.identity.resolveHandle"]);
  });

  test("only the host's own word that it has no such group or handle says that there is none", async () => {
    const unavailable = { ok: false, reason: "unavailable" } as const;
    for (const [status, body] of [
      [429, { error: "RateLimitExceeded" }],
      [401, { error: "BadJwt" }],
      [404, "a page"],
      [502, { error: "GroupNotFound" }],
      [502, { error: "HandleNotFound" }],
      [400, { error: "InvalidRequest" }],
      [200, "a page"],
      [200, null],
      [200, {}],
      [200, { group: null }],
      [200, { group: {} }],
      [200, { group: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "riders.c.unset.test" } }],
    ] as const) {
      const answer = () => Response.json(body, { status });
      expect([body, await directory(answer).community(GROUP)]).toEqual([body, unavailable]);
      const { community } = directory(answer);
      if (status !== 200) expect([body, await community("riders.c.unset.test")]).toEqual([body, unavailable]);
    }
  });
});
