// Every case of graph.test.ts again, with friendships also kept in the records other apps read.
import { afterAll, beforeAll, expect } from "bun:test";
import { PORTABLE, world } from "./test-world.ts";

beforeAll(() => {
  PORTABLE.on = true;
  expect(world().ports.portable).toBe(true);
});
afterAll(() => {
  PORTABLE.on = false;
});
// A copy of its own: Bun loads a module once for all files of a run, and would leave these cases out.
const cases: string = "./graph.test.ts?portable";
await import(cases);
