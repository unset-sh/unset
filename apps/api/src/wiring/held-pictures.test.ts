// Which list pictures are matched against at start: the file's, or an empty one where every account is a test account.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "../shared/log/index.ts";
import { wireHeldPictures } from "./held-pictures.ts";

let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "held-pictures-"));
});
afterAll(() => rm(directory, { recursive: true, force: true }));

async function listOf(config: { PICTURE_CHECK?: "skip" }, text?: string) {
  const file = join(directory, crypto.randomUUID());
  if (text !== undefined) await Bun.write(file, text);
  const held = await wireHeldPictures({
    config: {
      WEB_ORIGIN: "https://unset.example",
      ...config,
      ...(text === undefined ? {} : { PICTURE_HASH_LIST: file }),
    } as never,
    log: createLogger({ service: "api", commit: "test", env: "test", write: () => {} }),
    pool: undefined as never,
    guard: undefined as never,
    valkey: undefined,
    serviceIdentity: undefined,
  });
  return held.list;
}

test("a stack of test accounts without a list matches against an empty one", async () => {
  expect((await listOf({ PICTURE_CHECK: "skip" }))?.size).toBe(0);
});

test("a list without a hash stops the start where members are real, and only there", async () => {
  await expect(listOf({}, "# none yet\n")).rejects.toThrow("picture hash list: no hash");
  expect((await listOf({ PICTURE_CHECK: "skip" }, "# none yet\n"))?.size).toBe(0);
  expect((await listOf({}, `${"5".repeat(64)} held\n`))?.size).toBe(1);
});
