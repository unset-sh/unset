// The draft store against a real Valkey (`docker compose up -d` locally; tooling's check starts one in CI from
// valkey-image). Like the Postgres tests, it fails, never skips, without one: VALKEY_URL and VALKEY_PASSWORD name it.
import { describe, expect, test } from "bun:test";
import { RedisClient } from "bun";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { createDraftStore } from "./image-drafts.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("image-drafts.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

const store = createDraftStore({ url, password, timeoutMs: 2_000 });
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
/** A fresh did:plc each call, so a run never meets an earlier run's drafts or daily count. */
function member(): Did {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => BASE32[b % 32]).join("");
  const did = parseDid(`did:plc:${id}`);
  if (did === null) throw new Error("not a did");
  return did;
}
const signedIn = () => Promise.resolve(true);
const image = { webp: new Uint8Array([82, 73, 70, 70, 0, 255, 1]), width: 640, height: 480 };

describe("draft store", () => {
  test("keeps_a_draft_for_its_owner_only", async () => {
    const owner = member();
    const put = await store.put(owner, image, signedIn);
    if (!put.ok) throw new Error("not kept");
    expect(await store.take(owner, put.id)).toEqual(image);
    expect(await store.take(member(), put.id)).toBeUndefined();
    expect(await store.take(owner, crypto.randomUUID())).toBeUndefined();
  });

  test("refuses_past_fifty_drafts_a_day", async () => {
    const owner = member();
    for (let i = 0; i < 50; i += 1) expect((await store.put(owner, image, signedIn)).ok).toBe(true);
    expect((await store.put(owner, image, signedIn)).ok).toBe(false);
    expect((await store.put(member(), image, signedIn)).ok).toBe(true);
  });

  test("gives_a_count_left_without_an_expiry_one", async () => {
    const owner = member();
    const raw = new RedisClient(rawUrl(), { connectionTimeout: 2_000 });
    // A put that stopped between INCR and EXPIRE leaves the count with no expiry.
    await raw.incr(`image-drafts-today:${owner}`);
    expect(await raw.ttl(`image-drafts-today:${owner}`)).toBe(-1);
    expect((await store.put(owner, image, signedIn)).ok).toBe(true);
    expect(await raw.ttl(`image-drafts-today:${owner}`)).toBeGreaterThan(0);
    raw.close();
  });
});

function rawUrl(): string {
  const at = new URL(url as string);
  at.password = encodeURIComponent(password as string);
  return at.href;
}
