import { expect, test } from "bun:test";
import { answers } from "./client.ts";

test("a question is answered yes only by a yes in time, not by a no, a failure or silence", async () => {
  expect(await answers(async () => true, 50)).toBe(true);
  expect(await answers(async () => false, 50)).toBe(false);
  expect(await answers(() => Promise.reject(new Error("ECONNREFUSED")), 50)).toBe(false);
  expect(await answers(() => new Promise(() => {}), 20)).toBe(false);
});
