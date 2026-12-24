import { expect, test } from "bun:test";
import type { Did } from "../shared/identity/index.ts";
import { onceADay } from "./graph-job.ts";

const [A, B] = ["a", "b"].map((letter) => `did:plc:${letter.repeat(24)}` as Did) as [Did, Did];

test("each member's spaces are looked at once a day, and again when one of them gave no answer", async () => {
  let now = Date.parse("2026-12-23T23:00:00Z");
  const asked: Did[] = [];
  let answers = false;
  const visit = onceADay(
    async (did) => (asked.push(did), answers),
    () => now,
  );
  await visit(A);
  answers = true;
  for (const did of [A, A, B, B]) await visit(did);
  expect(asked).toEqual([A, A, B]);
  now += 2 * 3_600_000;
  await visit(A);
  expect(asked).toEqual([A, A, B, A]);
});
