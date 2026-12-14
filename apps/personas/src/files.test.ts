import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readJson, writeJson } from "./files.ts";

test("two writes to one file at once both finish and one of them wins whole", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "personas-")), "memory.json");
  await Promise.all([writeJson(path, { from: "a" }), writeJson(path, { from: "b" })]);
  expect(["a", "b"]).toContain((await readJson<{ from: string }>(path))?.from ?? "");
});
