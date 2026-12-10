// picture-drawing.ts: a drawing that fails tells its tile, whether it failed before hydration or after.
import { describe, expect, test } from "vitest";
import { onBroken } from "./picture-drawing.ts";

/** An <img> as far as the attachment reads one. */
class FakeImage extends EventTarget {
  constructor(
    readonly complete: boolean,
    readonly naturalWidth: number,
  ) {
    super();
  }
}

const attach = (img: FakeImage, broken: () => void) => onBroken(broken)(img as unknown as HTMLImageElement);

describe("onBroken", () => {
  test("an image already given up on before hydration is broken at once", () => {
    let calls = 0;
    attach(new FakeImage(true, 0), () => (calls += 1));
    expect(calls).toBe(1);
  });

  test("a loading image is broken on its error, and not before", () => {
    let calls = 0;
    const img = new FakeImage(false, 0);
    attach(img, () => (calls += 1));
    expect(calls).toBe(0);
    img.dispatchEvent(new Event("error"));
    expect(calls).toBe(1);
  });

  test("a drawn image is not broken, and a removed one stops listening", () => {
    let calls = 0;
    const img = new FakeImage(true, 640);
    const detach = attach(img, () => (calls += 1));
    expect(calls).toBe(0);
    if (typeof detach === "function") detach();
    img.dispatchEvent(new Event("error"));
    expect(calls).toBe(0);
  });
});
