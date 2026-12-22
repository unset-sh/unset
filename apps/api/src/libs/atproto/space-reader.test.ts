// The space reader's own rules: a member of a member space reads its record, a non-member is refused, the owner reads it.
import { describe, expect, spyOn, test } from "bun:test";
import { P256Keypair } from "@atproto/crypto";
import type { Did } from "../../domains/identity/index.ts";
import { createAudiencePages } from "./audience-pages.ts";
import { online } from "./identity.fake.ts";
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
  const declaration = { $type: "sh.unset.graph.declaration", version: 1, inbox: space };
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
            collection: "sh.unset.graph.declaration",
            rkey: "self",
          });
          return Response.json(
            status === 200
              ? {
                  uri: `at://${DID}/sh.unset.graph.declaration/self`,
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

  test("refuses unsupported versions and another authority's inbox", async () => {
    for (const value of [
      { ...declaration, version: 2 },
      { ...declaration, inbox: space.replace(DID, "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") },
      {},
      { ...declaration, $type: "sh.unset.actor.profile" },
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
    const kem = (await P256Keypair.create()).did().slice("did:key:".length);
    const didDoc = (did: string, pds: string) => ({
      "@context": ["https://www.w3.org/ns/did/v1"],
      id: did,
      alsoKnownAs: [],
      verificationMethod: [{ id: `${did}#atproto_kem`, type: "Multikey", controller: did, publicKeyMultibase: kem }],
      service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: pds }],
    });
    return createSpaceReader(
      online({
        pdsCall: (async () => ({ kind: "ok", value: "delegation" })) as never,
        fetch: async (input) => {
          const url = new URL(input instanceof Request ? input.url : String(input));
          if (url.host === "plc.test") {
            const did = decodeURIComponent(url.pathname.slice(1));
            return Response.json(didDoc(did, did === DID ? "https://owner.test" : "https://writer.test"));
          }
          if (url.pathname === "/xrpc/com.atproto.space.authorizeSpaceSync") return Response.json({ credential: "c" });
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
    const key = (await P256Keypair.create()).did().replace("did:key:", "");
    const count = { pages: 0, delegations: 0 };
    const reader = createSpaceReader(
      online({
        pdsCall: (async () => {
          count.delegations += 1;
          await Bun.sleep(5);
          return { kind: "ok", value: "delegation" };
        }) as never,
        fetch: async (input, init) => {
          init?.signal?.throwIfAborted(); // as the guard does
          const url = new URL(input instanceof Request ? input.url : String(input));
          if (url.host === "plc.test")
            return Response.json({
              "@context": ["https://www.w3.org/ns/did/v1"],
              id: DID,
              verificationMethod: [
                { id: `${DID}#atproto_kem`, type: "Multikey", controller: DID, publicKeyMultibase: key },
              ],
              service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://pds.test" }],
            });
          if (url.pathname.endsWith("authorizeSpaceSync")) return Response.json({ credential: "credential" });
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

describe("a page someone shares", () => {
  test("is asked for anew each time, so whoever was taken off the list since is refused at once", async () => {
    const kem = (await P256Keypair.create()).did().slice("did:key:".length);
    const viewer = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
    let admitted = true;
    let credentials = 0;
    const options: SpaceReaderOptions = online({
      pdsCall: (async () => ({ kind: "ok", value: "delegation" })) as never,
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.host === "plc.test")
          return Response.json({
            "@context": ["https://www.w3.org/ns/did/v1"],
            id: DID,
            alsoKnownAs: [],
            verificationMethod: [
              { id: `${DID}#atproto_kem`, type: "Multikey", controller: DID, publicKeyMultibase: kem },
            ],
            service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://pds.test" }],
          });
        // The host looks at its member list here, and takes a credential it gave until that runs out.
        if (url.pathname.endsWith("authorizeSpaceSync")) {
          if (!admitted) return Response.json({ error: "NotAuthorized" }, { status: 403 });
          credentials += 1;
          return Response.json({ credential: "c" });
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
  async function authorizing(answer: (notify: unknown) => Response) {
    const key = (await P256Keypair.create()).did().replace("did:key:", "");
    const sent: unknown[] = [];
    const unconfirmed: Did[] = [];
    const reader = createSpaceReader(
      online({
        pdsCall: (async () => ({ kind: "ok", value: "delegation" })) as never,
        fetch: async (input, init) => {
          const url = new URL(input instanceof Request ? input.url : String(input));
          if (url.host === "plc.test")
            return Response.json({
              "@context": ["https://www.w3.org/ns/did/v1"],
              id: decodeURIComponent(url.pathname.slice(1)),
              verificationMethod: [
                { id: `${DID}#atproto_kem`, type: "Multikey", controller: DID, publicKeyMultibase: key },
              ],
              service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://pds.test" }],
            });
          if (url.pathname.endsWith("authorizeSpaceSync")) {
            const { notify } = JSON.parse(init?.body as string) as { notify?: unknown };
            sent.push(notify);
            return answer(notify);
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
    const { sent, reader } = await authorizing(() => Response.json({ credential: "c" }));
    await reader.list(DID, inbox, DID, "sh.unset.graph.notice");
    await reader.list("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did, inbox, DID, "sh.unset.graph.notice");
    expect(sent).toEqual([{ endpoint: "https://unset.test", token: `t:${inbox}` }, undefined]);
  });

  test("watching the owner's private space registers it; watching someone else's asks nothing", async () => {
    const { sent, reader } = await authorizing(() => Response.json({ credential: "c" }));
    const own = `at:space/${DID}/sh.unset.space.private/self`;
    expect(await reader.watch(DID, own)).toBe(true);
    expect(await reader.watch("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did, own)).toBe(false);
    expect(sent).toEqual([{ endpoint: "https://unset.test", token: `t:${own}` }]);
  });

  test("an endpoint the host could not confirm still leaves the inbox readable, and says so", async () => {
    const { sent, unconfirmed, reader } = await authorizing((notify) =>
      notify === undefined
        ? Response.json({ credential: "c" })
        : Response.json({ error: "RegistrationNotConfirmed" }, { status: 400 }),
    );
    expect((await reader.list(DID, inbox, DID, "sh.unset.graph.notice")).ok).toBe(true);
    expect(sent).toHaveLength(2);
    expect(unconfirmed).toEqual([DID, inbox as Did]);
  });
});
