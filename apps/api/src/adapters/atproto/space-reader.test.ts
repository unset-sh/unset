// The space reader's own rules. The read itself was proven against the local PDS (2026-12-02): a member of a member
// space reads its record, a non-member is refused, the owner reads it.
import { describe, expect, spyOn, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { P256Keypair } from "@atproto/crypto";
import { createSpaceReader, spaceAuthority } from "./space-reader.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";

describe("a space's address", () => {
  test("names its authority; anything else is no space", () => {
    expect(spaceAuthority(`at:space/${DID}/sh.unset.space.followers/self`)).toBe(DID);
    expect(spaceAuthority(`at://${DID}/sh.unset.space.followers/self`)).toBeUndefined();
    expect(spaceAuthority(`at:space/${DID}/sh.unset.space.followers`)).toBeUndefined();
    expect(spaceAuthority(`at:space/alice.example.com/sh.unset.space.followers/self`)).toBeUndefined();
  });

  test("a malformed address is not_found before anything is asked of a PDS", async () => {
    let asked = 0;
    const reader = createSpaceReader({
      pdsCall: (async () => {
        asked += 1;
        return { kind: "ok", value: null };
      }) as never,
      fetch: (async () => {
        asked += 1;
        return new Response("{}");
      }) as never,
      plcUrl: new URL("https://plc.example"),
    });
    expect(await reader.read(DID as Did, "at://nope", DID as Did, "sh.unset.card", "self")).toEqual({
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
    const reader = createSpaceReader({
      pdsCall: (async () => {
        throw new Error("Discovery must not use anyone's OAuth grant");
      }) as never,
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
      plcUrl: new URL("https://plc.test"),
    });
    return { reader, asked };
  }

  test("discovers a compatible account without local registration or remote OAuth", async () => {
    const { reader, asked } = discovery();
    expect(await reader.discoverInbox(DID as Did)).toEqual({ ok: true, space });
    expect(asked).toEqual([`/${encodeURIComponent(DID)}`, "/xrpc/com.atproto.repo.getRecord"]);
  });

  test("refuses unsupported versions and another authority's inbox", async () => {
    for (const value of [
      { ...declaration, version: 2 },
      { ...declaration, inbox: space.replace(DID, "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") },
      {},
      { ...declaration, $type: "sh.unset.actor.profile" },
    ]) {
      expect(await discovery(value).reader.discoverInbox(DID as Did)).toEqual({ ok: false, reason: "unsupported" });
    }
  });

  test("distinguishes absent protocol support from an unavailable PDS", async () => {
    expect(await discovery(undefined, 400).reader.discoverInbox(DID as Did)).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(await discovery(undefined, 503).reader.discoverInbox(DID as Did)).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });
});

describe("a scan of many pages", () => {
  async function listing() {
    const key = (await P256Keypair.create()).did().replace("did:key:", "");
    const count = { pages: 0, delegations: 0 };
    const reader = createSpaceReader({
      pdsCall: (async () => {
        count.delegations += 1;
        await Bun.sleep(5);
        return { kind: "ok", value: "delegation" };
      }) as never,
      fetch: async (input) => {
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
      plcUrl: new URL("https://plc.test"),
    });
    const space = `at:space/${DID}/sh.unset.space.inbox/self`;
    return { count, list: () => reader.list(DID as Did, space, DID as Did, "sh.unset.graph.notice") };
  }

  test("every page of one list shares one deadline", async () => {
    const { count, list } = await listing();
    expect((await list()).ok).toBe(true);
    expect(count.pages).toBe(3);
    const timeout = spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    try {
      await expect(list()).rejects.toThrow();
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
