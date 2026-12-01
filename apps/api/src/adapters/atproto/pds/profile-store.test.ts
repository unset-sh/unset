// The profile operations over the PDS adapter, end to end below the HTTP layer: the domain's createProfiles over
// createProfileStore and createPictureUpload over the real pdsCall and @atproto/api Agent, against an in-memory repo
// that keeps one record and enforces swapRecord the way a PDS does (com.atproto.repo.putRecord; InvalidSwap when the
// CID moved), and answers com.atproto.repo.uploadBlob with a blob reference to the bytes it was sent.
import { describe, expect, test } from "bun:test";
import { TokenRefreshError } from "@atproto/oauth-client";
import type { Did } from "../../../domains/identity/index.ts";
import type { AvatarSkip } from "../../../domains/profile/generated-avatar.ts";
import { createProfiles } from "../../../domains/profile/operations.ts";
import type { Logger } from "../../../shared/log/index.ts";
import { createPictureUpload } from "./blob-upload.ts";
import { createPdsCall } from "./pds-call.ts";
import { createProfileStore } from "./profile-store.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const NOW = "2026-11-24T02:00:00.000Z";
const log: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined, logError: () => undefined };

/** Valid dag-cbor CIDs (sha256 of "r0".."r3"), one per revision of the record. */
const CIDS = [
  "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi",
  "bafyreiec6pu4nfo4nogrwembrvlqdem6fbw6rvd7pq7lgeamjbpxtzlyfa",
  "bafyreig3o76qdl4voiq2jge3mszxocudupcwa2calopq5fai72xfp7ix4q",
  "bafyreihetvr3fkfhr4cixl6ewrmqaklahjneczporp4yv4k5mlzezwbupe",
];

type Repo = { value: Record<string, unknown> | null; cid: number };

/** Valid raw-codec CIDs (sha256 of "p1".."p4"), the blob each drawn picture uploads as, in upload order. */
const BLOB_CIDS = [
  "bafkreihwivi7zvxqpar4xb4xdt5zcrdeexnbqkdlhky67e26bs6xu2pwri",
  "bafkreibzi3fgj73y3e6kmeequq34xnvt2lfa2sepl6om6mczmcbwrmtwsm",
  "bafkreicdxmanbttxscstxejfnm3qzcd3er4ruvjzu357w4gfq4hizenolu",
  "bafkreifloh6ezcq4jvrlsiblg3xhyb65hgfasb5doa333dbzlhlk6vzwba",
];
const PNGS = {
  circleDark: new Uint8Array([1]),
  circleLight: new Uint8Array([2]),
  squareDark: new Uint8Array([3]),
  squareLight: new Uint8Array([4]),
};
const blobJson = (n: number) => ({
  $type: "blob",
  ref: { $link: BLOB_CIDS[n] },
  mimeType: "image/png",
  size: 1,
});
/** The generated avatar the four uploads make. A record holding it already is not given another. */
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
  const skipped: AvatarSkip[] = [];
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
              uploads.push({ type: new Headers(init.headers).get("content-type"), bytes });
              const n = (bytes[0] ?? 1) - 1;
              return Response.json({ blob: blobJson(n) });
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
    endSessions: async (did) => {
      ended.push(did);
    },
    tokenSetRemains: async () => true,
    log,
  });
  const profiles = createProfiles({
    store: createProfileStore(pdsCall),
    handleOf: async () => options.handle,
    now: () => NOW,
    avatar: { draw: async () => PNGS, upload: createPictureUpload(pdsCall), skipped: (reason) => skipped.push(reason) },
  });
  return { repo, puts, uploads, skipped, ended, profiles };
}

describe("reading the profile", () => {
  test("a member with no record yet has a profile with no name", async () => {
    const { profiles } = world({ handle: "alice.example.com" });
    expect(await profiles.get(DID)).toEqual({ ok: true, profile: { did: DID, handle: "alice.example.com" } });
  });

  test("the stored name shows; an unverified handle is left out", async () => {
    const w = world();
    w.repo.value = { $type: "sh.unset.actor.profile", displayName: "Alice", createdAt: NOW };
    expect(await w.profiles.get(DID)).toEqual({ ok: true, profile: { did: DID, displayName: "Alice" } });
  });

  test("a dead grant ends the sessions and answers session_ended", async () => {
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
  test("a first profile is created with the name and createdAt, swapping on no record", async () => {
    const w = world();
    expect(await w.profiles.edit(DID, { displayName: " Alice " })).toEqual({
      ok: true,
      profile: { did: DID, displayName: "Alice" },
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
      generatedAvatar: GENERATED,
      avatar: GENERATED.circleDark,
      createdAt: NOW,
    });
    expect(w.uploads).toEqual([1, 2, 3, 4].map((byte) => ({ type: "image/png", bytes: [byte] })));
    expect(w.skipped).toEqual([]);
  });

  test("the record holding the avatar is read back as JSON and edited again without new uploads", async () => {
    const w = world();
    await w.profiles.edit(DID, { displayName: "Alice" });
    const first = w.repo.value;
    expect(await w.profiles.edit(DID, { description: "Designer" })).toEqual({
      ok: true,
      profile: { did: DID, displayName: "Alice", description: "Designer" },
    });
    expect(w.uploads).toHaveLength(4);
    expect(w.repo.value).toEqual({ ...first, description: "Designer" });
  });

  test("a grant without the blob scope saves the edit without the avatar, and ends nothing", async () => {
    const w = world({
      answer: (path) =>
        path === "/xrpc/com.atproto.repo.uploadBlob"
          ? Response.json(
              { error: "ScopeMissingError", message: 'Missing required scope "blob:image/png"' },
              { status: 403 },
            )
          : null,
    });
    expect(await w.profiles.edit(DID, { displayName: "Alice" })).toEqual({
      ok: true,
      profile: { did: DID, displayName: "Alice" },
    });
    expect(w.repo.value).toEqual({ $type: "sh.unset.actor.profile", displayName: "Alice", createdAt: NOW });
    expect(w.skipped).toEqual(["scope_missing"]);
    expect(w.ended).toEqual([]);
  });

  test("an upload the PDS cannot take saves the edit without the avatar", async () => {
    const w = world({
      answer: (path) => (path === "/xrpc/com.atproto.repo.uploadBlob" ? new Response("down", { status: 502 }) : null),
    });
    expect((await w.profiles.edit(DID, { displayName: "Alice" })).ok).toBe(true);
    expect(w.repo.value).toEqual({ $type: "sh.unset.actor.profile", displayName: "Alice", createdAt: NOW });
    expect(w.skipped).toEqual(["pds_unreachable"]);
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
    await w.profiles.edit(DID, { displayName: "New" });
    expect(w.repo.value).toEqual({
      $type: "sh.unset.actor.profile",
      displayName: "New",
      description: "Designer",
      pronouns: "they/them",
      generatedAvatar: GENERATED,
      createdAt: "2026-10-01T00:00:00.000Z",
    });
    expect(await w.profiles.edit(DID, { displayName: "" })).toEqual({
      ok: true,
      profile: { did: DID, description: "Designer" },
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
    expect(await w.profiles.edit(DID, { description: "  Designer\nand writer \n" })).toEqual({
      ok: true,
      profile: { did: DID, displayName: "Alice", description: "Designer\nand writer" },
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
    expect(await w.profiles.edit(DID, { displayName: "New" })).toEqual({ ok: false, reason: "conflict" });
    expect(w.repo.value).toEqual(original);
  });

  test("our write swaps on the CID it read", async () => {
    const w = world();
    w.repo.value = { $type: "sh.unset.actor.profile", displayName: "Old", createdAt: NOW };
    w.repo.cid = 3;
    await w.profiles.edit(DID, { displayName: "New" });
    expect(w.puts[0]?.swapRecord).toBe(CIDS[3]);
  });

  test("a refused field never reaches the PDS, and the refusal names it", async () => {
    const w = world();
    expect(await w.profiles.edit(DID, { displayName: "a‮b" })).toEqual({
      ok: false,
      reason: "field_refused",
      field: "displayName",
      code: "text_invalid",
    });
    expect(await w.profiles.edit(DID, { displayName: "Alice", description: "a".repeat(257) })).toEqual({
      ok: false,
      reason: "field_refused",
      field: "description",
      code: "text_too_long",
    });
    expect(w.puts).toEqual([]);
  });

  test("a stored picture is read as JSON, so the record validates and goes back unchanged", async () => {
    // The Agent hands back a blob as a BlobRef class (@atproto/lexicon 0.7.22 jsonToLex), which the generated
    // validator refuses; read as JSON, it validates, and the write sends the same blob JSON back.
    const w = world();
    const avatar = {
      $type: "blob",
      ref: { $link: "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy" },
      mimeType: "image/png",
      size: 10,
    };
    w.repo.value = { $type: "sh.unset.actor.profile", avatar, generatedAvatar: GENERATED, createdAt: NOW };
    expect(await w.profiles.edit(DID, { displayName: "Alice" })).toEqual({
      ok: true,
      profile: { did: DID, displayName: "Alice" },
    });
    expect(w.repo.value).toEqual({
      $type: "sh.unset.actor.profile",
      avatar,
      generatedAvatar: GENERATED,
      displayName: "Alice",
      createdAt: NOW,
    });
  });

  test("a stored record another client broke is not written back", async () => {
    const w = world();
    w.repo.value = { $type: "sh.unset.actor.profile", description: 7, createdAt: NOW };
    expect(await w.profiles.edit(DID, { displayName: "Alice" })).toEqual({ ok: false, reason: "record_invalid" });
    expect(w.puts).toEqual([]);
  });
});
