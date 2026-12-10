import { describe, expect, test } from "vitest";
import { loadedOf, outsideAction, outsideLoads } from "./choice.ts";

const A = "https://youtu.be/dQw4w9WgXcQ";

describe("outside content choice", () => {
  test("never loads nothing, even when a Load form named it", () => {
    expect(outsideLoads("never", A, A)).toBe(false);
  });

  test("click loads only the item the Load form named", () => {
    expect(outsideLoads("click", A, undefined)).toBe(false);
    expect(outsideLoads("click", A, "https://youtu.be/aaaaaaaaaaa")).toBe(false);
    expect(outsideLoads("click", A, A)).toBe(true);
  });

  test("always loads at once", () => {
    expect(outsideLoads("always", A, undefined)).toBe(true);
  });

  test("only a string the action answered counts as loaded", () => {
    expect(loadedOf({ outside: A })).toBe(A);
    expect(loadedOf({ outside: 1 })).toBeUndefined();
    expect(loadedOf(null)).toBeUndefined();
  });

  test("Load keeps the page's own query, such as a community tab, and drops an earlier action", () => {
    expect(outsideAction("")).toBe("?/outside");
    expect(outsideAction("?tab=members")).toBe("?tab=members&/outside");
    expect(outsideAction("?tab=members&/outside")).toBe("?tab=members&/outside");
  });
});
