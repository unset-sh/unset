import { expect, test } from "vitest";
import { PageWork } from "./page-work.ts";

test("all the code of a page shares one time for colouring, given back when a block is drawn again or goes", () => {
  const page = new PageWork();
  const given: number[] = [];
  const taking = (ms: number) => (within: number) => {
    given.push(within);
    return { ms };
  };
  const [first, second, third] = [page.colouring(), page.colouring(), page.colouring()];
  first.run(taking(200));
  // The last line may run a little over.
  second.run(taking(320));
  third.run(taking(0));
  first.run(taking(100));
  second.free();
  third.run(taking(0));
  expect(given).toEqual([500, 300, 0, 180, 400]);
});
