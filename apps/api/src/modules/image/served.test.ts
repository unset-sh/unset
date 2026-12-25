import { describe, expect, test } from "bun:test";
import { internalApi } from "../../app.ts";
import { testDeps } from "../../app-tests/test-deps/index.ts";
import { DEFAULT_STYLE } from "../../shared/documents/style.ts";
import type { Did } from "../../shared/identity/index.ts";
import { checkedPictures, type CheckVerdicts, checkedRead } from "./served.ts";
import type { PictureCheck } from "./upload.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const FILE = new Uint8Array([82, 73, 70, 70]);
const found = async (_did: string) => ({ ok: true as const, bytes: FILE });
const missing = async (_did: string) => ({ ok: false as const, reason: "failed" as const });

function memory(): CheckVerdicts & { size: () => number } {
  const kept = new Map<string, "clear" | "refused">();
  return {
    get: async (hash) => kept.get(hash),
    set: async (hash, verdict) => void kept.set(hash, verdict),
    size: () => kept.size,
  };
}

describe("a picture read from the network", () => {
  test("is_served_once_the_check_clears_it_and_checked_only_once", async () => {
    let checks = 0;
    const check: PictureCheck = async () => {
      checks += 1;
      return "clear";
    };
    const read = checkedRead(found, check, memory());
    expect(await read(DID)).toEqual({ ok: true, bytes: FILE });
    expect(await read(DID)).toEqual({ ok: true, bytes: FILE });
    expect(checks).toBe(1);
  });

  test("is_not_found_when_the_check_refuses_it", async () => {
    const verdicts = memory();
    const read = checkedRead(found, async () => "refused", verdicts);
    expect(await read(DID)).toEqual({ ok: false, reason: "not_found" });
    expect(verdicts.size()).toBe(1);
  });

  test("is_not_served_without_a_check_or_an_answer_and_no_verdict_is_kept", async () => {
    const verdicts = memory();
    expect(await checkedRead(found, undefined, verdicts)(DID)).toEqual({ ok: false, reason: "unavailable" });
    expect(await checkedRead(found, async () => "unavailable", verdicts)(DID)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    const throwing: PictureCheck = () => Promise.reject(new Error("down"));
    expect(await checkedRead(found, throwing, verdicts)(DID)).toEqual({ ok: false, reason: "unavailable" });
    expect(verdicts.size()).toBe(0);
  });

  test("checks_again_when_the_verdicts_cannot_answer", async () => {
    const broken: CheckVerdicts = {
      get: () => Promise.reject(new Error("down")),
      set: () => Promise.reject(new Error("down")),
    };
    expect(await checkedRead(found, async () => "clear", broken)(DID)).toEqual({ ok: true, bytes: FILE });
  });

  test("passes_a_failed_read_through_unchecked", async () => {
    const read = checkedRead(missing, () => Promise.reject(new Error("not called")), memory());
    expect(await read(DID)).toEqual({ ok: false, reason: "failed" });
  });
});

describe("who gets which check on a card's picture", () => {
  const OWNER = DID as Did;
  const MEMBER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
  const RKEY = "3jzfcijpj2z2i";
  const VERSION = "bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm";
  const RECORD = `at://${OWNER}/sh.unset.embed.image/${RKEY}`;
  const none = async () => ({ ok: false, reason: "not_found" }) as const;
  const file = async () => ({ ok: true, bytes: FILE }) as const;

  /** What `viewer` is answered for the picture kept in `store`, and the records the check was asked about. */
  async function ask(viewer: Did | null, store: "repo" | "space", answer: "clear" | "refused" | "unavailable") {
    const asked: (string | undefined)[] = [];
    const check: PictureCheck = async (_did, _bytes, record) => (asked.push(record), answer);
    const inRepo = store === "repo";
    const repo = { read: inRepo ? file : none, readStored: none, readAvatar: file };
    const card = { type: "image", image: { image: { uri: RECORD, cid: VERSION }, alt: "" } } as never;
    const base = testDeps();
    const app = internalApi(
      testDeps({
        graph: {
          ...base.graph,
          safety: async () => ({ ok: true, value: { blocked: false, muted: false } }),
          side: async () => ({ ok: true, value: "none" }),
        },
        sessions: { current: async () => (viewer === null ? null : { did: viewer, expiresAt: new Date() }) },
        authorizer: { may: async () => "allow" },
        ...checkedPictures(repo, inRepo ? none : file, check, undefined),
        publicProfiles: {
          read: async () => ({
            ok: true,
            profile: { did: OWNER, handle: "owner.test" },
            cards: inRepo ? [card] : [],
            visibility: "public",
            style: DEFAULT_STYLE,
          }),
        },
        privatePages: { read: async () => ({ ok: true, cards: inRepo ? [] : [card], listed: [] }) },
      }),
    );
    const get = async (path: string) => (await app.handle(new Request(`http://backend/users/${OWNER}/${path}`))).status;
    return { asked, status: await get(`images/${RKEY}/${VERSION}`), avatar: () => get("avatar") };
  }

  test.each([
    ["a stranger", "repo", null],
    ["a member", "repo", MEMBER],
    ["a member", "space", MEMBER],
  ] as const)("%s gets one from the %s only once the check clears its record", async (_who, store, viewer) => {
    expect(await ask(viewer, store, "clear")).toMatchObject({ status: 200, asked: [RECORD] });
    expect(await ask(viewer, store, "refused")).toMatchObject({ status: 404, asked: [RECORD] });
    expect(await ask(viewer, store, "unavailable")).toMatchObject({ status: 503, asked: [RECORD] });
  });

  test("the owner gets their own from their personal space whatever the check would say, which is not asked", async () => {
    for (const answer of ["refused", "unavailable"] as const)
      expect(await ask(OWNER, "space", answer)).toMatchObject({ status: 200, asked: [] });
  });

  test("a file is copied for a move only once the check clears it", async () => {
    const stored = (answer: "clear" | "refused" | "unavailable") =>
      checkedPictures(
        { read: none, readStored: file, readAvatar: none },
        none,
        async () => answer,
        undefined,
      ).libraryImages.readStored(OWNER, RKEY, VERSION);
    expect(await stored("clear")).toMatchObject({ ok: true });
    expect(await stored("refused")).toEqual({ ok: false, reason: "not_found" });
    expect(await stored("unavailable")).toEqual({ ok: false, reason: "unavailable" });
  });

  test("an avatar is checked by the profile that names it", async () => {
    for (const [answer, status] of [
      ["clear", 200],
      ["refused", 404],
      ["unavailable", 503],
    ] as const) {
      const { asked, avatar } = await ask(null, "repo", answer);
      asked.length = 0;
      expect(await avatar()).toBe(status);
      expect(asked).toEqual([`at://${OWNER}/sh.unset.actor.profile/self`]);
    }
  });
});
