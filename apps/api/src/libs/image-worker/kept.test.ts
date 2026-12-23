import { expect, test } from "bun:test";
import type { ImageConverter } from "../../modules/image/upload.ts";
import { keepConversions } from "./kept.ts";

const file = (name: number) => new Uint8Array([name]);

/** A worker whose WebP is 10,000 bytes, and the files it was given. */
function worker(answer?: Awaited<ReturnType<ImageConverter>>) {
  const given: number[] = [];
  const convert: ImageConverter = async ([name = 0]) => {
    given.push(name);
    const image = { webp: new Uint8Array(10_000).fill(name), width: 1, height: 1 };
    return answer ?? { ok: true, image, pdq: { hash: "0".repeat(64), quality: 0 } };
  };
  return { given, convert };
}

test("past its memory, the file read longest ago is converted again and the others are not", async () => {
  const { given, convert } = worker();
  const converted = keepConversions(convert, 25_000);
  for (const name of [1, 2, 1, 3]) await converted(file(name));
  expect(given).toEqual([1, 2, 3]);
  for (const name of [1, 3]) await converted(file(name));
  expect(given).toEqual([1, 2, 3]);
  const again = await converted(file(2));
  expect(given).toEqual([1, 2, 3, 2]);
  expect(again.ok && again.image.webp[0]).toBe(2);
});

test("a file larger than the memory is answered and not kept", async () => {
  const { given, convert } = worker();
  const converted = keepConversions(convert, 5_000);
  for (let at = 0; at < 2; at += 1) expect((await converted(file(1))).ok).toBe(true);
  expect(given).toEqual([1, 1]);
});

test("a file the worker cannot read is given to it once", async () => {
  const { given, convert } = worker({ ok: false, code: "unreadable" });
  const converted = keepConversions(convert);
  for (let at = 0; at < 2; at += 1) expect(await converted(file(1))).toEqual({ ok: false, code: "unreadable" });
  expect(given).toEqual([1]);
});

test("a worker that fails is asked again", async () => {
  let calls = 0;
  const converted = keepConversions(async () => {
    calls += 1;
    throw new Error("down");
  });
  for (let at = 0; at < 2; at += 1) await converted(file(1)).then(undefined, () => undefined);
  expect(calls).toBe(2);
});
