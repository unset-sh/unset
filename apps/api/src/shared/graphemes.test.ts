import { expect, spyOn, test } from "bun:test";
import { headOf } from "./graphemes.ts";

/** How many graphemes `work` looks at. */
function lookedAt(work: () => void): number {
  let looked = 0;
  const real = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const segment = real.segment.bind(real);
  const spy = spyOn(Intl.Segmenter.prototype, "segment").mockImplementation((text) => {
    const segments = segment(text);
    return {
      *[Symbol.iterator]() {
        for (const each of segments) {
          looked += 1;
          yield each;
        }
      },
    } as unknown as Intl.Segments;
  });
  try {
    work();
  } finally {
    spy.mockRestore();
  }
  return looked;
}

test("a text within the limit is itself, a longer one its first whole graphemes", () => {
  expect(headOf("", 3)).toBe("");
  expect(headOf("abc", 3)).toBe("abc");
  expect(headOf("abcd", 3)).toBe("abc");
  expect(headOf("👩‍👩‍👧👍🏽é!", 3)).toBe("👩‍👩‍👧👍🏽é");
});

test("no grapheme is broken where the length ends", () => {
  expect(headOf("ab👩‍👩‍👧", 10, 5)).toBe("ab");
  expect(headOf(`a${"\u0301".repeat(100)}`, 10, 50)).toBe("");
  expect(headOf("abc", 10, 3)).toBe("abc");
});

test("nothing past the limit is looked at", () => {
  const long = "a".repeat(1024 * 1024);
  expect(lookedAt(() => expect(headOf(long, 200)).toHaveLength(200))).toBeLessThanOrEqual(201);
  expect(lookedAt(() => expect(headOf(long, 10_000, 300).length).toBeLessThanOrEqual(300))).toBeLessThanOrEqual(300);
});
