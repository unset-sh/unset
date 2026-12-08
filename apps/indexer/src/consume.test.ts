import { expect, test } from "bun:test";
import { handle } from "./consume.ts";
import type { Store } from "./store.ts";

const raw = JSON.stringify({
  id: 4,
  type: "identity",
  identity: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "a.test", is_active: true, status: "active" },
});
const failing = (errno: string): Store => ({
  apply: () => Promise.reject(Object.assign(new Error("db"), { errno })),
});

test("an event the database rejects for its content is acked, so its repo does not stall", async () => {
  const logs: string[] = [];
  expect(await handle(raw, failing("22P05"), (event) => logs.push(event))).toBe('{"type":"ack","id":4}');
  expect(await handle(raw, failing("23505"), () => {})).toBe('{"type":"ack","id":4}');
  expect(logs).toEqual(["store_failed"]);
});

test("a transient or permission failure is not acked", async () => {
  expect(await handle(raw, failing("42501"), () => {})).toBeNull();
  expect(await handle(raw, failing("57P01"), () => {})).toBeNull();
});
