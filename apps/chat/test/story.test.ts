import { expect } from "bun:test";
import { story } from "./story.ts";

const ran: number[] = [];

story("a story's steps run in the order they are written", (test) => {
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) test(`step ${n}`, () => Promise.resolve(void ran.push(n)));
  test("each step saw the ones before it", () => Promise.resolve(expect(ran).toEqual([1, 2, 3, 4, 5, 6, 7, 8])));
});
