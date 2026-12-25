// The space reader's own rules: a member of a member space reads its record, a non-member is refused, the owner reads it.
import { inReadTime } from "../../shared/change-time.ts";
import { describe, expect, spyOn, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { createAudiencePages } from "./audience-pages.ts";
import { online } from "./identity.fake.ts";
import { spaceHost } from "./space-host.fake.ts";
import { createSpaceReader, type SpaceReaderOptions, spaceAuthority } from "./space-reader.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;

describe("a space's address", () => {
  test("names its authority; anything else is no space", () => {
    expect(spaceAuthority(`at:space/${DID}/sh.unset.space.followers/self`)).toBe(DID);
    expect(spaceAuthority(`at://${DID}/sh.unset.space.followers/self`)).toBeUndefined();
    expect(spaceAuthority(`at:space/${DID}/sh.unset.space.followers`)).toBeUndefined();
    expect(spaceAuthority(`at:space/alice.example.com/sh.unset.space.followers/self`)).toBeUndefined();
  });

  test("a malformed address is not_found before anything is asked of a PDS", async () => {
    let asked = 0;
    const reader = createSpaceReader(
      online({
        pdsCall: async () => {
          asked += 1;
          return { kind: "ok", value: null as never };
        },
        fetch: async () => {
          asked += 1;
          return new Response("{}");
        },
      }),
    );
    expect(await reader.read(DID, "at://nope", DID, "sh.unset.card", "self")).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(asked).toBe(0);
  });
});

describe("friendship inbox discovery", () => {
  const space = `at:space/${DID}/sh.unset.space.inbox/self`;
  const declaration = { $type: "sh.unset.declaration", inbox: space };
  function discovery(value: unknown = declaration, status = 200) {
    const asked: string[] = [];
    const reader = createSpaceReader(
      online({
        pdsCall: () => Promise.reject(new Error("Discovery must not use anyone's OAuth grant")),
        fetch: async (input) => {
          const url = new URL(input instanceof Request ? input.url : String(input));
          asked.push(url.pathname);
          if (url.host === "plc.test")
            return Response.json({
              "@context": ["https://www.w3.org/ns/did/v1"],
              id: DID,
              alsoKnownAs: ["at://alice.test"],
              verificationMethod: [],
              service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://pds.test" }],
            });
          expect(url.host).toBe("pds.test");
          expect(Object.fromEntries(url.searchParams)).toEqual({
            repo: DID,
            collection: "sh.unset.declaration",
            rkey: "self",
          });
          return Response.json(
            status === 200
              ? {
                  uri: `at://${DID}/sh.unset.declaration/self`,
                  cid: "bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm",
                  value,
                }
              : { error: status === 400 ? "RecordNotFound" : "InternalServerError" },
            { status },
          );
        },
      }),
    );
    return { reader, asked };
  }

  test("discovers a compatible account without local registration or remote OAuth", async () => {
    const { reader, asked } = discovery();
    expect(await reader.discoverInbox(DID)).toEqual({ ok: true, space });
    expect(asked).toEqual([`/${encodeURIComponent(DID)}`, "/xrpc/com.atproto.repo.getRecord"]);
  });

  test("refuses another authority's inbox, an address of another kind, none, and another record type", async () => {
    for (const value of [
      { ...declaration, inbox: space.replace(DID, "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") },
      { ...declaration, inbox: space.replace("sh.unset.space.inbox", "sh.unset.space.private") },
      {},
      { $type: declaration.$type },
      { ...declaration, $type: "sh.unset.actor.profile" },
      { ...declaration, $type: "sh.unset.graph.declaration" },
    ]) {
      expect(await discovery(value).reader.discoverInbox(DID)).toEqual({ ok: false, reason: "unsupported" });
    }
  });

  test("distinguishes absent protocol support from an unavailable PDS", async () => {
    expect(await discovery(undefined, 400).reader.discoverInbox(DID)).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(await discovery(undefined, 503).reader.discoverInbox(DID)).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });
});

describe("an inbox writer's records", () => {
  const WRITER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
  const space = `at:space/${DID}/sh.unset.space.inbox/self`;
  async function reading(records: () => Response) {
    const host = await spaceHost();
    const didDoc = (did: string, pds: string) => ({
      "@context": ["https://www.w3.org/ns/did/v1"],
      id: did,
      alsoKnownAs: [],
      verificationMethod: [host.verificationMethod(did)],
      service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: pds }],
    });
    return createSpaceReader(
      online({
        pdsCall: (async () => ({ kind: "ok", value: host.delegation() })) as never,
        fetch: async (input, init) => {
          const url = new URL(input instanceof Request ? input.url : String(input));
          if (url.host === "plc.test") {
            const did = decodeURIComponent(url.pathname.slice(1));
            return Response.json(didDoc(did, did === DID ? "https://owner.test" : "https://writer.test"));
          }
          if (url.pathname === "/xrpc/com.atproto.space.authorizeSpaceSync") return host.credential({ input, init });
          return records();
        },
      }),
    );
  }

  test("too large for any response: a single record of someone else reads as none, any other read is unavailable", async () => {
    const huge = () =>
      new Response(JSON.stringify({ records: [{ rkey: "a", value: { pad: "x".repeat(1_100_000) } }] }));
    const reader = await reading(huge);
    expect(await reader.list(DID, space, WRITER as Did, "sh.unset.graph.notice")).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(await reader.read(DID, space, WRITER as Did, "sh.unset.graph.friendRequest", "self")).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(await reader.read(DID, space, DID, "sh.unset.graph.friend", "self")).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });

  test("a writer's host that cannot answer is unavailable", async () => {
    const reader = await reading(() => {
      throw new TypeError("connection reset");
    });
    expect(await reader.list(DID, space, WRITER as Did, "sh.unset.graph.notice")).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });
});

describe("a scan of many pages", () => {
  async function listing() {
    const host = await spaceHost();
    const count = { pages: 0, delegations: 0 };
    const reader = createSpaceReader(
      online({
        pdsCall: (async () => {
          count.delegations += 1;
          await Bun.sleep(5);
          return { kind: "ok", value: host.delegation() };
        }) as never,
        fetch: async (input, init) => {
          init?.signal?.throwIfAborted(); // as the guard does
          const url = new URL(input instanceof Request ? input.url : String(input));
          if (url.host === "plc.test")
            return Response.json({
              "@context": ["https://www.w3.org/ns/did/v1"],
              id: DID,
              verificationMethod: [host.verificationMethod(DID)],
              service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://pds.test" }],
            });
          if (url.pathname.endsWith("authorizeSpaceSync")) return host.credential({ input, init });
          count.pages += 1;
          return Response.json({ records: [], cursor: count.pages < 3 ? `c${count.pages}` : undefined });
        },
      }),
    );
    const space = `at:space/${DID}/sh.unset.space.inbox/self`;
    return { count, list: () => reader.list(DID, space, DID, "sh.unset.graph.notice") };
  }

  test("every page of one list shares one deadline", async () => {
    const { count, list } = await listing();
    expect((await list()).ok).toBe(true);
    expect(count.pages).toBe(3);
    const timeout = spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    try {
      // A list past its shared deadline answers unavailable, like any host that cannot answer.
      expect(await list()).toEqual({ ok: false, reason: "unavailable" });
    } finally {
      timeout.mockRestore();
    }
  });

  test("reads started together ask for one credential", async () => {
    const { count, list } = await listing();
    const all = await Promise.all([list(), list(), list()]);
    expect(all.every((read) => read.ok)).toBe(true);
    expect(count.delegations).toBe(1);
  });
});

describe("asking for a credential", () => {
  const inbox = `at:space/${DID}/sh.unset.space.inbox/self`;

  /**
   * A reader whose servers take `ms` for each step of the exchange, and what was asked of them. `listed` answers the
   * listing read with it.
   */
  async function slow(
    ms: number | (() => number),
    callTimeoutMs: number,
    confirms = true,
    listed: () => Promise<Response> | Response = () => Response.json({ records: [] }),
  ) {
    const step = () => Bun.sleep(typeof ms === "number" ? ms : ms());
    const host = await spaceHost();
    const asked: string[] = [];
    const reader = createSpaceReader(
      online({
        callTimeoutMs,
        pdsCall: (async () => {
          asked.push("delegation");
          await step();
          return { kind: "ok", value: host.delegation() };
        }) as never,
        fetch: async (input, init) => {
          const url = new URL(input instanceof Request ? input.url : String(input));
          if (url.host === "plc.test")
            return Response.json({
              "@context": ["https://www.w3.org/ns/did/v1"],
              id: DID,
              verificationMethod: [host.verificationMethod(DID)],
              service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://pds.test" }],
            });
          if (!url.pathname.endsWith("authorizeSpaceSync")) return listed();
          asked.push("authorize");
          await step();
          init?.signal?.throwIfAborted(); // as the guard does
          const { notify } = JSON.parse(init?.body as string) as { notify?: unknown };
          const refusal =
            confirms || notify === undefined
              ? undefined
              : Response.json({ error: "RegistrationNotConfirmed" }, { status: 400 });
          return host.credential({ input, init }, refusal);
        },
        notify: (space) => ({ endpoint: "https://unset.test", token: `t:${space}` }),
      }),
    );
    return { asked, list: () => reader.list(DID, inbox, DID, "sh.unset.graph.notice") };
  }

  test("ends with one deadline, whichever step it has reached", async () => {
    const { asked, list } = await slow(120, 300, false);
    const started = performance.now();
    // Each step alone is well within the time; the second token would be the one past it.
    expect(await list()).toEqual({ ok: false, reason: "unavailable" });
    expect(performance.now() - started).toBeLessThan(420);
    await Bun.sleep(250);
    expect(asked).toEqual(["delegation", "authorize", "delegation"]);
  });

  test("a step that never answers holds no read past its time", async () => {
    const { list } = await slow(5_000, 60);
    const started = performance.now();
    const late = { ok: false, reason: "unavailable" } as const;
    expect(await Promise.all([list(), list()])).toEqual([late, late]);
    expect(performance.now() - started).toBeLessThan(500);
  });

  test("ends with the read it is part of, and asks for nothing more", async () => {
    const { asked, list } = await slow(80, 10_000);
    const started = performance.now();
    const read = () => inReadTime(list, () => "late" as const, 120);
    expect(await read()).toBe("late");
    expect(performance.now() - started).toBeLessThan(200);
    await Bun.sleep(150);
    expect(asked).toEqual(["delegation", "authorize"]);
  });

  test("a session that never answers is given up, and the next read asks again", async () => {
    const waits = [5_000];
    const { asked, list } = await slow(() => waits.shift() ?? 0, 60);
    expect(await list()).toEqual({ ok: false, reason: "unavailable" });
    await Bun.sleep(20);
    expect((await list()).ok).toBe(true);
    expect(asked).toEqual(["delegation", "delegation", "authorize"]);
  });

  test("a read whose credential is refused half way waits for the new one within its own time", async () => {
    let refused = false;
    const { asked, list } = await slow(
      () => (refused ? 5_000 : 0),
      400,
      true,
      async () => {
        await Bun.sleep(250);
        refused = true;
        return Response.json({ error: "InvalidSpaceCredential" }, { status: 401 });
      },
    );
    const started = performance.now();
    expect(await list()).toEqual({ ok: false, reason: "unavailable" });
    // The new exchange has 400 ms of its own, which would end at 650.
    expect(performance.now() - started).toBeLessThan(550);
    expect(asked).toEqual(["delegation", "authorize", "delegation"]);
  });

  test("keeps the credential no longer than the reader: nothing is timed to outlast the request", async () => {
    const { asked, list } = await slow(0, 15_000);
    const timed = spyOn(globalThis, "setTimeout");
    try {
      expect((await list()).ok).toBe(true);
      expect((await list()).ok).toBe(true);
      expect(asked).toEqual(["delegation", "authorize"]);
      expect(timed.mock.calls.map(([, ms]) => Number(ms ?? 0)).filter((ms) => ms > 60_000)).toEqual([]);
    } finally {
      timed.mockRestore();
    }
  });
});

describe("a page someone shares", () => {
  test("is asked for anew each time, so whoever was taken off the list since is refused at once", async () => {
    const viewer = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
    const host = await spaceHost();
    let admitted = true;
    let credentials = 0;
    const options: SpaceReaderOptions = online({
      pdsCall: (async () => ({ kind: "ok", value: host.delegation() })) as never,
      fetch: async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.host === "plc.test")
          return Response.json({
            "@context": ["https://www.w3.org/ns/did/v1"],
            id: DID,
            verificationMethod: [host.verificationMethod(DID)],
            service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://pds.test" }],
          });
        // The host looks at its member list here, and takes a credential it gave until that runs out.
        if (url.pathname.endsWith("authorizeSpaceSync")) {
          if (!admitted) return Response.json({ error: "NotAuthorized" }, { status: 403 });
          credentials += 1;
          return host.credential({ input, init });
        }
        return Response.json({ error: "RecordNotFound" }, { status: 400 });
      },
    });
    const pages = createAudiencePages(() => createSpaceReader(options));
    const read = () => pages.read(viewer, DID, "chosen", () => true);
    expect((await read()).ok).toBe(true);
    expect(credentials).toBe(1);
    admitted = false;
    expect(await read()).toEqual({ ok: false, reason: "forbidden" });
  });
});

describe("registering for an inbox's updates", () => {
  async function authorizing(refusal: (notify: unknown) => Response | undefined = () => undefined) {
    const host = await spaceHost();
    const sent: unknown[] = [];
    const unconfirmed: Did[] = [];
    const reader = createSpaceReader(
      online({
        pdsCall: (async () => ({ kind: "ok", value: host.delegation() })) as never,
        fetch: async (input, init) => {
          const url = new URL(input instanceof Request ? input.url : String(input));
          if (url.host === "plc.test")
            return Response.json({
              "@context": ["https://www.w3.org/ns/did/v1"],
              id: decodeURIComponent(url.pathname.slice(1)),
              verificationMethod: [host.verificationMethod(DID)],
              service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://pds.test" }],
            });
          if (url.pathname.endsWith("authorizeSpaceSync")) {
            const { notify } = JSON.parse(init?.body as string) as { notify?: unknown };
            sent.push(notify);
            return host.credential({ input, init }, refusal(notify));
          }
          return Response.json({ records: [] });
        },
        notify: (space) => ({ endpoint: "https://unset.test", token: `t:${space}` }),
        unconfirmed: (viewer, space) => void unconfirmed.push(viewer, space as Did),
      }),
    );
    return { sent, unconfirmed, reader };
  }
  const inbox = `at:space/${DID}/sh.unset.space.inbox/self`;

  test("the owner's read registers; another viewer's does not", async () => {
    const { sent, reader } = await authorizing();
    await reader.list(DID, inbox, DID, "sh.unset.graph.notice");
    await reader.list("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did, inbox, DID, "sh.unset.graph.notice");
    expect(sent).toEqual([{ endpoint: "https://unset.test", token: `t:${inbox}` }, undefined]);
  });

  test("watching the owner's private space registers it; watching someone else's asks nothing", async () => {
    const { sent, reader } = await authorizing();
    const own = `at:space/${DID}/sh.unset.space.private/self`;
    expect(await reader.watch(DID, own)).toBe(true);
    expect(await reader.watch("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did, own)).toBe(false);
    expect(sent).toEqual([{ endpoint: "https://unset.test", token: `t:${own}` }]);
  });

  test("an endpoint the host could not confirm still leaves the inbox readable, and says so", async () => {
    const { sent, unconfirmed, reader } = await authorizing((notify) =>
      notify === undefined ? undefined : Response.json({ error: "RegistrationNotConfirmed" }, { status: 400 }),
    );
    expect((await reader.list(DID, inbox, DID, "sh.unset.graph.notice")).ok).toBe(true);
    expect(sent).toHaveLength(2);
    expect(unconfirmed).toEqual([DID, inbox as Did]);
  });
});
