import { expect, test } from "vitest";
import { createListingCache, LISTING_TTL_MS } from "./listing-cache.ts";

const ALICE = [{ did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" }] as const;

test("one read serves every request until it is five minutes old", async () => {
  let clock = 0;
  let reads = 0;
  const cached = createListingCache(() => clock);
  const read = async () => {
    reads += 1;
    return ALICE;
  };
  await Promise.all([cached("ai-search", read), cached("ai-search", read)]);
  clock = LISTING_TTL_MS - 1;
  await cached("ai-search", read);
  expect(reads).toBe(1);
  await cached("search-engines", read);
  expect(reads).toBe(2);
  clock = LISTING_TTL_MS;
  await cached("ai-search", read);
  expect(reads).toBe(3);
});

test("a failed read is not kept", async () => {
  const cached = createListingCache(() => 0);
  await expect(cached("ai-search", () => Promise.reject(new Error("down")))).rejects.toThrow("down");
  expect(await cached("ai-search", async () => ALICE)).toEqual(ALICE);
});
