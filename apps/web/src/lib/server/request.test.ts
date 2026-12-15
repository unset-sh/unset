import { describe, expect, test } from "vitest";
import { requestLocals } from "./request.ts";

describe("requestLocals", () => {
  test("outside a request there are none", () => {
    expect(requestLocals()).toBeUndefined();
  });
});
