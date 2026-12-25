// The profile operations over the PDS adapter, end to end below the HTTP layer: the domain's createProfiles over
// createRecordStore and createWebpUpload over the real pdsCall and @atproto/api Agent, against an in-memory repo
// that keeps one record and enforces swapRecord the way a PDS does (com.atproto.repo.putRecord; InvalidSwap when the
// CID moved), and answers com.atproto.repo.uploadBlob with a blob reference to the bytes it was sent.
import { describe, expect, test } from "bun:test";
import { TokenRefreshError } from "@atproto/oauth-client";
import type { Did } from "../../../shared/identity/index.ts";
import { createProfiles, dropAvatarIn } from "../../../modules/profile/operations.ts";
import type { Logger } from "../../../shared/log/index.ts";
import { createWebpUpload } from "./blob-upload.ts";
import { createPdsCall } from "./pds-call.ts";
import { PROFILE } from "./profile-record.ts";
import { createRecordStore } from "./record-store.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const NOW = "2026-11-24T02:00:00.000Z";
/** The version of the record, whichever it is; the version tests name theirs. */
const VERSION = expect.any(String) as string;
const log: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined, logError: () => undefined };

/** Valid dag-cbor CIDs (sha256 of "r0".."r3"), one per revision of the record. */
const CIDS = [
  "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi",
  "bafyreiec6pu4nfo4nogrwembrvlqdem6fbw6rvd7pq7lgeamjbpxtzlyfa",
  "bafyreig3o76qdl4voiq2jge3mszxocudupcwa2calopq5fai72xfp7ix4q",
  "bafyreihetvr3fkfhr4cixl6ewrmqaklahjneczporp4yv4k5mlzezwbupe",
];

type Repo = { value: Record<string, unknown> | null; cid: number };

/** Valid raw-codec CIDs (sha256 of "p1".."p5"): the four pictures of a stored generated avatar, then a chosen picture. */
const BLOB_CIDS = [
  "bafkreihwivi7zvxqpar4xb4xdt5zcrdeexnbqkdlhky67e26bs6xu2pwri",
  "bafkreibzi3fgj73y3e6kmeequq34xnvt2lfa2sepl6om6mczmcbwrmtwsm",
  "bafkreicdxmanbttxscstxejfnm3qzcd3er4ruvjzu357w4gfq4hizenolu",
  "bafkreifloh6ezcq4jvrlsiblg3xhyb65hgfasb5doa333dbzlhlk6vzwba",
  "bafkreictnq2rvyk6l5pd3q33zro6vcvwihtq7qcddieiuhlijlxs5pz6lm",
];
const DRAFT = "6f1c9a2e-0b3d-4c5e-8f7a-1b2c3d4e5f60";
const blobJson = (n: number) => ({
  $type: "blob",
  ref: { $link: BLOB_CIDS[n] },
  mimeType: "image/png",
  size: 1,
});
/** The generated avatar older profiles hold, with its dark circle as their `avatar`. */
const GENERATED = {
  scheme: "ascii-framed-v1",
  circleDark: blobJson(0),
  circleLight: blobJson(1),
  squareDark: blobJson(2),
  squareLight: blobJson(3),
};

function world(options: { restore?: () => never; answer?: (path: string) => Response | null; handle?: string } = {}) {
  const repo: Repo = { value: null, cid: 0 };
  const puts: Record<string, unknown>[] = [];
  const uploads: { type: string | null; bytes: number[] }[] = [];
  const ended: Did[] = [];
  const cidOf = (n: number) => CIDS[n % CIDS.length] as string;
  const { pdsCall } = createPdsCall({
    client: {
      restore: async () => {
        if (options.restore !== undefined) options.restore();
        return {
          async fetchHandler(url: string, init: RequestInit) {
            const parsed = new URL(url, "https://pds.example");
            const forced = options.answer?.(parsed.pathname);
            if (forced) return forced;
            if (parsed.pathname === "/xrpc/com.atproto.repo.getRecord") {
              return repo.value === null
                ? Response.json({ error: "RecordNotFound", message: "Could not locate record" }, { status: 400 })
                : Response.json({
                    uri: `at://${DID}/sh.unset.actor.profile/self`,
                    cid: cidOf(repo.cid),
                    value: repo.value,
                  });
            }
            if (parsed.pathname === "/xrpc/com.atproto.repo.uploadBlob") {
              const bytes = [...new Uint8Array(await new Response(init.body).arrayBuffer())];
              const type = new Headers(init.headers).get("content-type");
              uploads.push({ type, bytes });
              const n = (bytes[0] ?? 1) - 1;
              return Response.json({ blob: { ...blobJson(n), mimeType: type } });
            }
            const body = JSON.parse(await new Response(init.body).text()) as Record<string, unknown>;
            puts.push(body);
            const current = repo.value === null ? null : cidOf(repo.cid);
            if (body.swapRecord !== current) {
              return Response.json({ error: "InvalidSwap", message: "Record was at another CID" }, { status: 400 });
            }
            repo.value = body.record as Record<string, unknown>;
            repo.cid += 1;
            return Response.json({ uri: `at://${DID}/sh.unset.actor.profile/self`, cid: cidOf(repo.cid) });
          },
        };
      },
    },
    attempt: (use) => use(),
    forgetGrant: async (did) => {
      ended.push(did);
    },
    tokenSetRemains: async () => ended.length === 0,
    log,
  });
  const savedDrafts: string[] = [];
  const profiles = createProfiles({
    store: createRecordStore(pdsCall, PROFILE),
    handleOf: async () => options.handle,
    now: () => NOW,
    // The gate in front of a first profile is wiring/profile-setup.integration.test.ts's.
    privateSpace: () => Promise.resolve({ ok: true }),
    official: () => false,
    // The one draft there is: a WebP whose only byte uploads as BLOB_CIDS[4].
    pictures: {
      draft: async (_did, id) =>
        id === DRAFT
          ? { webp: new Uint8Array([5]), width: 1, height: 1, saved: async () => void savedDrafts.push(id) }
          : undefined,
      upload: createWebpUpload(pdsCall),
    },
  });
  const version = () => (repo.value === null ? "" : cidOf(repo.cid));
  /** An edit from a page opened just now, unless `cid` names the version of an older one. */
  const edit = (change: Parameters<typeof profiles.edit>[1], cid = version()) => profiles.edit(DID, change, cid);
  const dropAvatar = (file: string) => dropAvatarIn(createRecordStore(pdsCall, PROFILE))(DID, file);
  return { repo, puts, uploads, ended, profiles, version, edit, savedDrafts, dropAvatar };
}

describe("a record of another type in the profile's place", () => {
  const misplaced = () => {
    const w = world();
    w.repo.value = { $type: "sh.unset.actor.page", displayName: "Ada", avatar: blobJson(0) };
    return w;
  };

  test("is their profile, with nothing in it, until they save one", async () => {
    const w = misplaced();
    const read = await w.profiles.get(DID);
    expect(read).toMatchObject({ ok: true, profile: { did: DID, cid: w.version() } });
    if (read.ok) for (const field of ["displayName", "avatar"]) expect(read.profile).not.toHaveProperty(field);
    expect(await w.edit({ displayName: "Alice" })).toMatchObject({ ok: true, profile: { displayName: "Alice" } });
    expect(w.repo.value).toMatchObject({ $type: "sh.unset.actor.profile", displayName: "Alice" });
  });

  test("still loses a picture they delete, so that a later save does not bring it back", async () => {
    const w = misplaced();
    expect(await w.dropAvatar(BLOB_CIDS[0] as string)).toEqual({ ok: true, dropped: true });
    expect(w.repo.value).not.toHaveProperty("avatar");
  });
});

describe("choosing an avatar", () => {
  test("a picture draft becomes the avatar, and null leaves the record with no picture", async () => {
    const w = world();
    await w.edit({ displayName: "Alice" });
    const first = w.repo.value;
    expect((await w.edit({ avatar: DRAFT }, "")).ok).toBe(false);
    expect(w.savedDrafts).toEqual([]);
    w.uploads.splice(0);
    const chosen = await w.edit({ avatar: DRAFT });
    expect(w.savedDrafts).toEqual([DRAFT]);
    expect(chosen).toEqual({
      ok: true,
      profile: { did: DID, cid: VERSION, displayName: "Alice", avatar: BLOB_CIDS[4] as string },
    });
    expect(w.uploads).toEqual([{ type: "image/webp", bytes: [5] }]);
    expect(w.repo.value).toEqual({ ...first, avatar: { ...blobJson(4), mimeType: "image/webp" } });
    expect(await w.edit({ avatar: null })).toEqual({
      ok: true,
      profile: { did: DID, cid: VERSION, displayName: "Alice" },
    });
    expect(w.repo.value).toEqual(first);
  });

  test("a draft that expired or is someone else's is refused and nothing is written", async () => {
    const w = world();
    expect(await w.edit({ avatar: "00000000-0000-4000-8000-000000000000" })).toEqual({
      ok: false,
      reason: "avatar_refused",
      code: "image_draft_missing",
    });
    expect(w.puts).toEqual([]);
  });
});

describe("a profile that holds a generated avatar", () => {
  const OLD = {
    $type: "sh.unset.actor.profile",
    displayName: "Alice",
    generatedAvatar: GENERATED,
    avatar: GENERATED.circleDark,
    createdAt: NOW,
  };

  test("is read as one with no chosen picture", async () => {
    const w = world();
    w.repo.value = OLD;
    expect(await w.profiles.get(DID)).toEqual({
      ok: true,
      profile: { did: DID, cid: VERSION, displayName: "Alice" },
    });
  });

  test("keeps every picture when its text is edited, and uploads nothing", async () => {
    const w = world();
    w.repo.value = OLD;
    expect(await w.edit({ displayName: "Alice B.", description: "Designer" })).toEqual({
      ok: true,
      profile: { did: DID, cid: VERSION, displayName: "Alice B.", description: "Designer" },
    });
    expect(w.repo.value).toEqual({ ...OLD, displayName: "Alice B.", description: "Designer" });
    expect(w.uploads).toEqual([]);
  });

  test("keeps it beside a chosen picture, and shows its dark circle to other apps again once that is removed", async () => {
    const w = world();
    w.repo.value = OLD;
    expect(await w.edit({ avatar: DRAFT })).toMatchObject({ ok: true, profile: { avatar: BLOB_CIDS[4] } });
    expect(w.repo.value).toEqual({ ...OLD, avatar: { ...blobJson(4), mimeType: "image/webp" } });
    expect(await w.edit({ avatar: null })).toEqual({
      ok: true,
      profile: { did: DID, cid: VERSION, displayName: "Alice" },
    });
    expect(w.repo.value).toEqual(OLD);
  });

  test("broken by another client is kept as it is, and gives no picture back", async () => {
    for (const broken of [null, "gone", {}, { circleDark: 7 }]) {
      const w = world();
      w.repo.value = { ...OLD, generatedAvatar: broken, avatar: { ...blobJson(4), mimeType: "image/webp" } };
      expect(await w.edit({ avatar: null })).toEqual({
        ok: true,
        profile: { did: DID, cid: VERSION, displayName: "Alice" },
      });
      const { avatar: _avatar, ...rest } = OLD;
      expect(w.repo.value).toEqual({ ...rest, generatedAvatar: broken });
    }
  });
});

describe("reading the profile", () => {
  test("a member with no record yet has a profile with no name", async () => {
    const { profiles } = world({ handle: "alice.example.com" });
    expect(await profiles.get(DID)).toEqual({
      ok: true,
      profile: { did: DID, cid: VERSION, handle: "alice.example.com" },
    });
  });

  test("the stored name shows; an unverified handle is left out", async () => {
    const w = world();
    w.repo.value = { $type: "sh.unset.actor.profile", displayName: "Alice", createdAt: NOW };
    expect(await w.profiles.get(DID)).toEqual({
      ok: true,
      profile: { did: DID, cid: VERSION, displayName: "Alice" },
    });
  });

  test("a dead grant is forgotten and answers session_ended", async () => {
    const w = world({
      restore: () => {
        throw new TokenRefreshError(DID, "The session was deleted");
      },
    });
    expect(await w.profiles.get(DID)).toEqual({ ok: false, reason: "session_ended" });
    expect(w.ended).toEqual([DID]);
  });

  test("a grant without the profile scope answers scope_missing, and ends nothing", async () => {
    const w = world({
      answer: () =>
        Response.json(
          { error: "ScopeMissingError", message: 'Missing required scope "repo:sh.unset.actor.profile"' },
          {
            status: 403,
          },
        ),
    });
    expect(await w.profiles.get(DID)).toEqual({ ok: false, reason: "scope_missing" });
    expect(w.ended).toEqual([]);
  });

  test("a PDS that keeps failing answers pds_unreachable", async () => {
    const w = world({ answer: () => new Response("down", { status: 502 }) });
    expect(await w.profiles.get(DID)).toEqual({ ok: false, reason: "pds_unreachable" });
  });
});

describe("editing the profile", () => {
  test("a first profile is created with the name and createdAt and no picture, swapping on no record", async () => {
    const w = world();
    expect(await w.edit({ displayName: " Alice " })).toEqual({
      ok: true,
      profile: { did: DID, cid: VERSION, displayName: "Alice" },
    });
    expect(w.puts).toHaveLength(1);
    expect(w.puts[0]).toMatchObject({
      repo: DID,
      collection: "sh.unset.actor.profile",
      rkey: "self",
      swapRecord: null,
    });
    expect(w.repo.value).toEqual({
      $type: "sh.unset.actor.profile",
      displayName: "Alice",
      createdAt: NOW,
    });
    expect(w.uploads).toEqual([]);
  });

  test("an update keeps every other field, and an empty name removes it", async () => {
    const w = world();
    w.repo.value = {
      $type: "sh.unset.actor.profile",
      displayName: "Old",
      description: "Designer",
      pronouns: "they/them",
      generatedAvatar: GENERATED,
      createdAt: "2026-10-01T00:00:00.000Z",
    };
    await w.edit({ displayName: "New" });
    expect(w.repo.value).toEqual({
      $type: "sh.unset.actor.profile",
      displayName: "New",
      description: "Designer",
      pronouns: "they/them",
      generatedAvatar: GENERATED,
      createdAt: "2026-10-01T00:00:00.000Z",
    });
    expect(await w.edit({ displayName: "" })).toEqual({
      ok: true,
      profile: { did: DID, cid: VERSION, description: "Designer" },
    });
    expect(w.repo.value).not.toHaveProperty("displayName");
  });

  test("a description keeps its line breaks, and editing it leaves the name alone", async () => {
    const w = world();
    w.repo.value = {
      $type: "sh.unset.actor.profile",
      displayName: "Alice",
      generatedAvatar: GENERATED,
      createdAt: NOW,
    };
    expect(await w.edit({ description: "  Designer\nand writer \n" })).toEqual({
      ok: true,
      profile: { did: DID, cid: VERSION, displayName: "Alice", description: "Designer\nand writer" },
    });
    expect(w.repo.value).toEqual({
      $type: "sh.unset.actor.profile",
      displayName: "Alice",
      description: "Designer\nand writer",
      generatedAvatar: GENERATED,
      createdAt: NOW,
    });
  });

  test("a record changed between the read and the write is a conflict, and nothing is overwritten", async () => {
    // Another client writes after our read: the PDS refuses our swap.
    const w = world({
      answer: (path) =>
        path === "/xrpc/com.atproto.repo.putRecord"
          ? Response.json({ error: "InvalidSwap", message: "Record was at another CID" }, { status: 400 })
          : null,
    });
    const original = { $type: "sh.unset.actor.profile", displayName: "Old", createdAt: NOW };
    w.repo.value = original;
    expect(await w.edit({ displayName: "New" })).toEqual({ ok: false, reason: "conflict" });
    expect(w.repo.value).toEqual(original);
  });

  test("our write swaps on the CID it read", async () => {
    const w = world();
    w.repo.value = { $type: "sh.unset.actor.profile", displayName: "Old", createdAt: NOW };
    w.repo.cid = 3;
    await w.edit({ displayName: "New" });
    expect(w.puts[0]?.swapRecord).toBe(CIDS[3]);
  });

  test("the later of two tabs opened on one profile is a conflict in any field, the avatar too, and writes nothing", async () => {
    for (const first of [null, { $type: "sh.unset.actor.profile", displayName: "Old", createdAt: NOW }]) {
      const w = world();
      w.repo.value = first;
      const read = await w.profiles.get(DID);
      if (!read.ok) throw new Error(read.reason);
      const { cid: opened } = read.profile;
      const saved = await w.edit({ displayName: "First" }, opened);
      if (!saved.ok) throw new Error(saved.reason);
      for (const later of [{ displayName: "Second" }, { description: "Second" }, { avatar: DRAFT }])
        expect(await w.edit(later, opened)).toEqual({ ok: false, reason: "conflict" });
      expect(w.puts).toHaveLength(1);
      // The version a save answers is the one to edit next.
      expect(await w.edit({ displayName: "Second" }, saved.profile.cid)).toMatchObject({ ok: true });
    }
  });

  test("a profile another app wrote since the page was opened is kept, whatever it changed", async () => {
    const w = world();
    await w.edit({ displayName: "Alice" });
    const opened = w.version();
    const theirs = { ...w.repo.value, pronouns: "they/them" };
    w.repo.value = theirs;
    w.repo.cid += 1;
    for (const change of [{ displayName: "Bea" }, { avatar: DRAFT }])
      expect(await w.edit(change, opened)).toEqual({ ok: false, reason: "conflict" });
    expect(w.repo.value).toEqual(theirs);
  });

  test("an edit sent again after its answer was lost is saved already, not a conflict", async () => {
    const w = world();
    await w.edit({ displayName: "Alice", description: "Old" });
    for (const change of [{ displayName: "Bea", description: "" }, { avatar: DRAFT }, { avatar: null }]) {
      const opened = w.version();
      const saved = await w.edit(change, opened);
      const writes = w.puts.length;
      expect(saved.ok).toBe(true);
      expect(await w.edit(change, opened)).toEqual(saved);
      expect(w.puts).toHaveLength(writes);
    }
  });

  test("a refused field never reaches the PDS, and the refusal names it", async () => {
    const w = world();
    expect(await w.edit({ displayName: "a‮b" })).toEqual({
      ok: false,
      reason: "field_refused",
      field: "displayName",
      code: "text_invalid",
    });
    expect(await w.edit({ displayName: "Alice", description: "a".repeat(257) })).toEqual({
      ok: false,
      reason: "field_refused",
      field: "description",
      code: "text_too_long",
    });
    expect(w.puts).toEqual([]);
  });

  test("a stored picture is read as JSON, so the record validates and goes back unchanged", async () => {
    // The Agent hands back a blob as a BlobRef class, which the generated
    // validator refuses; read as JSON, it validates, and the write sends the same blob JSON back.
    const w = world();
    const avatar = {
      $type: "blob",
      ref: { $link: "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy" },
      mimeType: "image/png",
      size: 10,
    };
    w.repo.value = { $type: "sh.unset.actor.profile", avatar, generatedAvatar: GENERATED, createdAt: NOW };
    expect(await w.edit({ displayName: "Alice" })).toEqual({
      ok: true,
      profile: { did: DID, cid: VERSION, displayName: "Alice", avatar: avatar.ref.$link },
    });
    expect(w.repo.value).toEqual({
      $type: "sh.unset.actor.profile",
      avatar,
      generatedAvatar: GENERATED,
      displayName: "Alice",
      createdAt: NOW,
    });
  });

  test("a stored record another client broke keeps the broken field and saves the edited one", async () => {
    const w = world();
    w.repo.value = { $type: "sh.unset.actor.profile", description: 7, createdAt: NOW };
    expect(await w.edit({ displayName: "Alice" })).toMatchObject({
      ok: true,
      profile: { displayName: "Alice" },
    });
    expect(w.repo.value).toMatchObject({ description: 7, displayName: "Alice", createdAt: NOW });
  });
});
