// The profile operations over the PDS adapter, end to end below the HTTP layer: the domain's createProfiles over
// createProfileStore over the real pdsCall and @atproto/api Agent, against an in-memory repo that keeps one record
// and enforces swapRecord the way a PDS does (com.atproto.repo.putRecord; InvalidSwap when the CID moved).
import { describe, expect, test } from "bun:test";
import { TokenRefreshError } from "@atproto/oauth-client";
import type { Did } from "../../../domains/identity/index.ts";
import { createProfiles } from "../../../domains/profile/operations.ts";
import type { Logger } from "../../../shared/log/index.ts";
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

function world(options: { restore?: () => never; answer?: (path: string) => Response | null; handle?: string } = {}) {
  const repo: Repo = { value: null, cid: 0 };
  const puts: Record<string, unknown>[] = [];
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
  });
  return { repo, puts, ended, profiles };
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
    expect(w.repo.value).toEqual({ $type: "sh.unset.actor.profile", displayName: "Alice", createdAt: NOW });
  });

  test("an update keeps every other field, and an empty name removes it", async () => {
    const w = world();
    w.repo.value = {
      $type: "sh.unset.actor.profile",
      displayName: "Old",
      description: "Designer",
      pronouns: "they/them",
      createdAt: "2026-10-01T00:00:00.000Z",
    };
    await w.profiles.edit(DID, { displayName: "New" });
    expect(w.repo.value).toEqual({
      $type: "sh.unset.actor.profile",
      displayName: "New",
      description: "Designer",
      pronouns: "they/them",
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
    w.repo.value = { $type: "sh.unset.actor.profile", displayName: "Alice", createdAt: NOW };
    expect(await w.profiles.edit(DID, { description: "  Designer\nand writer \n" })).toEqual({
      ok: true,
      profile: { did: DID, displayName: "Alice", description: "Designer\nand writer" },
    });
    expect(w.repo.value).toEqual({
      $type: "sh.unset.actor.profile",
      displayName: "Alice",
      description: "Designer\nand writer",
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
    w.repo.value = { $type: "sh.unset.actor.profile", avatar, createdAt: NOW };
    expect(await w.profiles.edit(DID, { displayName: "Alice" })).toEqual({
      ok: true,
      profile: { did: DID, displayName: "Alice" },
    });
    expect(w.repo.value).toEqual({ $type: "sh.unset.actor.profile", avatar, displayName: "Alice", createdAt: NOW });
  });

  test("a stored record another client broke is not written back", async () => {
    const w = world();
    w.repo.value = { $type: "sh.unset.actor.profile", description: 7, createdAt: NOW };
    expect(await w.profiles.edit(DID, { displayName: "Alice" })).toEqual({ ok: false, reason: "record_invalid" });
    expect(w.puts).toEqual([]);
  });
});
