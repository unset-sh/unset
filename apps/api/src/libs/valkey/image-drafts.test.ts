// The draft store against a real Valkey (`docker compose up -d` locally; tooling's check starts one in CI from
// valkey-image). Like the Postgres tests, it fails, never skips, without one: VALKEY_URL and VALKEY_PASSWORD name it.
import { afterAll, describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { clientOf, type ValkeyClient } from "./client.ts";
import type { DraftStore } from "../../modules/image/upload.ts";
import { createDraftStore, createScreenVerdicts } from "./image-drafts.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("image-drafts.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

const client = clientOf({ url, password, timeoutMs: 2_000 });
afterAll(() => client.close());
const store = createDraftStore({ cache: client, queue: client });
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
/** A fresh did:plc each call, so a run never meets an earlier run's drafts or daily count. */
function member(): Did {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => BASE32[b % 32]).join("");
  const did = parseDid(`did:plc:${id}`);
  if (did === null) throw new Error("not a did");
  return did;
}
const signedIn = () => Promise.resolve(true);
/** A picture counted, then kept. */
async function put(drafts: DraftStore, owner: Did) {
  const started = await drafts.start(owner);
  return started.ok ? started.draft.keep(image, HASHES, signedIn) : started;
}
const HASHES = { file: "0f".repeat(32), pdqs: [{ hash: "0".repeat(64), quality: 90 }] };
const image = { webp: new Uint8Array([82, 73, 70, 70, 0, 255, 1]), width: 640, height: 480 };

describe("draft store", () => {
  test("keeps_a_draft_for_its_owner_only", async () => {
    const owner = member();
    const kept = await put(store, owner);
    if (!kept.ok) throw new Error("not kept");
    expect(await store.take(owner, kept.id)).toEqual({ ...image, hashes: HASHES });
    expect(await store.take(member(), kept.id)).toBeUndefined();
    expect(await store.take(owner, crypto.randomUUID())).toBeUndefined();
    const hashes = `image-draft-hashes:${owner}:${kept.id}`;
    const left = Number(await client.send("TTL", [hashes]));
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThanOrEqual(86_400);
    // The cache may drop them alone: the draft can still be saved.
    await client.send("DEL", [hashes]);
    expect(await store.take(owner, kept.id)).toEqual({ ...image, hashes: undefined });
  });

  test("counts_a_picture_that_never_became_a_draft_unless_it_is_given_back", async () => {
    const owner = member();
    for (let i = 0; i < 50; i += 1) expect((await store.start(owner)).ok).toBe(true);
    expect(await store.start(owner)).toEqual({ ok: false, code: "too_many" });
    const other = member();
    for (let i = 0; i < 51; i += 1) {
      const started = await store.start(other);
      if (!started.ok) throw new Error("given back, yet counted");
      await started.draft.giveBack();
    }
  });

  test("refuses_past_fifty_drafts_a_day", async () => {
    const owner = member();
    for (let i = 0; i < 50; i += 1) expect((await put(store, owner)).ok).toBe(true);
    expect((await put(store, owner)).ok).toBe(false);
    expect((await put(store, member())).ok).toBe(true);
  });

  test("counts_by_the_utc_day_on_the_queue_and_keeps_the_picture_in_the_cache", async () => {
    const cached: string[] = [];
    const counted: string[] = [];
    // Both real, the same server: only which of the two each command is sent to is noted.
    const noting = (keys: string[]): ValkeyClient => ({
      ...client,
      send: (command, args) => (keys.push(args[0] ?? ""), client.send(command, args)),
      set: (key, value, expiry, seconds) => (keys.push(key), client.set(key, value, expiry, seconds)),
    });
    let clock = new Date("2026-12-10T23:59:00Z");
    const drafts = createDraftStore({ cache: noting(cached), queue: noting(counted) }, () => clock);
    const owner = member();
    for (let i = 0; i < 50; i += 1) expect((await put(drafts, owner)).ok).toBe(true);
    expect((await put(drafts, owner)).ok).toBe(false);
    clock = new Date("2026-12-11T00:01:00Z");
    expect((await put(drafts, owner)).ok).toBe(true);
    expect([...new Set(counted)]).toEqual([
      `image-drafts-day:${owner}:2026-12-10`,
      `image-drafts-day:${owner}:2026-12-11`,
    ]);
    expect(cached).toHaveLength(3 * 51);
    expect(cached.every((key) => /^image-draft(-size|-hashes)?:/.test(key))).toBe(true);
  });
});

test("the screen's verdict on an avatar lasts thirty days, and only for the list that gave it", async () => {
  const [file, list] = [crypto.randomUUID(), crypto.randomUUID()];
  const verdicts = createScreenVerdicts(client, list);
  expect(await verdicts.get(file)).toBeUndefined();
  await verdicts.set(file, "refused");
  expect(await verdicts.get(file)).toBe("refused");
  expect(await createScreenVerdicts(client, crypto.randomUUID()).get(file)).toBeUndefined();
  const [key] = (await client.send("KEYS", [`picture-screen:*${list}:${file}`])) as string[];
  const left = Number(await client.send("TTL", [key ?? ""]));
  expect(left).toBeGreaterThan(29 * 86_400);
  expect(left).toBeLessThanOrEqual(30 * 86_400);
});

test.each(["", "2:"])(
  "a verdict given when pictures were hashed or read in another way does not count: %j",
  async (version) => {
    const [file, list] = [crypto.randomUUID(), crypto.randomUUID()];
    await client.set(`picture-screen:${version}${list}:${file}`, "clear", "EX", 60);
    expect(await createScreenVerdicts(client, list).get(file)).toBeUndefined();
  },
);
