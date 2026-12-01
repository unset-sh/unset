import { describe, expect, test } from "vitest";
import { opensWordsMenu } from "./words-actions.ts";

describe("opensWordsMenu", () => {
  test("a plain right-click or the keyboard's menu key opens our menu", () => {
    expect(opensWordsMenu({ shiftKey: false, pointerType: "mouse" })).toBe(true);
    expect(opensWordsMenu({ shiftKey: false })).toBe(true);
  });

  test("Shift keeps the browser's menu", () => {
    expect(opensWordsMenu({ shiftKey: true, pointerType: "mouse" })).toBe(false);
  });

  test("a touch long-press keeps the browser's selection handles", () => {
    expect(opensWordsMenu({ shiftKey: false, pointerType: "touch" })).toBe(false);
  });
});
