// Web's backend client, compiled as a consumer that has only what the API publishes: its manifest and the one
// declaration that `exports` names, none of its sources. Calls that match the routes compile and wrong ones are
// refused, with both TypeScript versions web installs: 6 (editors, lint) and 7 (svelte-check).
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const WEB = join(import.meta.dirname, "..", "..", "..", "..");
const API = join(WEB, "..", "api");

const CLIENT = `import { createBackendClient } from "./client.ts";
const { api } = createBackendClient({ url: "http://backend" });
`;

const GOOD = `${CLIENT}
type IsAny<T> = 0 extends 1 & T ? true : false;
const read = await api.me.profile.get();
export const dataIsAny: IsAny<typeof read.data> = false;
if (read.error?.status === 401) {
  const code: "no_session" | "session_ended" = read.error.value.code;
  console.log(code);
}
if (read.data) {
  const did: string = read.data.did;
  console.log(did);
}
const saved = await api.me.profile.patch({ displayName: "Alice", cid: "" });
if (saved.error?.status === 409) {
  const code: "conflict" = saved.error.value.code;
  console.log(code);
}
`;

/** Each wrong call, and the TypeScript error that refuses it. */
const BAD = {
  "wrong-path": [`await api.me.nowhere.get();`, "TS2339"],
  "wrong-method": [`await api.me.profile.put({});`, "TS2339"],
  "wrong-body-field": [`await api.me.profile.patch({ displayTitle: "x", cid: "" });`, "TS2353"],
  "wrong-body-type": [`await api.me.profile.patch({ displayName: 1, cid: "" });`, "TS2322"],
  "profile-edit-without-its-version": [
    `const edit: Parameters<typeof api.me.profile.patch>[0] = { displayName: "Alice" };\nawait api.me.profile.patch(edit);`,
    "TS2741",
  ],
  "look-edit-without-its-version": [
    `const edit: Parameters<typeof api.me.style.patch>[0] = { accent: "blue" };\nawait api.me.style.patch(edit);`,
    "TS2741",
  ],
  "undeclared-status": [
    `const r = await api.me.profile.get();\nif (r.error?.status === 418) console.log(r);`,
    "TS2367",
  ],
  "undeclared-code": [
    `const r = await api.me.profile.patch({ cid: "" });\nif (r.error?.status === 409 && r.error.value.code === "gone") console.log(r);`,
    "TS2367",
  ],
  "wrong-answer-type": [
    `const r = await api.me.profile.get();\nif (r.data) { const did: number = r.data.did; console.log(did); }`,
    "TS2322",
  ],
} as const;

let consumer: string;

beforeAll(() => {
  consumer = realpathSync(mkdtempSync(join(tmpdir(), "api-consumer-")));
  const modules = join(consumer, "node_modules");
  for (const name of ["elysia", "@elysia/eden", "@unset-sh/server-kit", "@types/bun"]) {
    mkdirSync(dirname(join(modules, name)), { recursive: true });
    symlinkSync(join(WEB, "node_modules", name), join(modules, name));
  }
  const published = join(modules, "@unset-sh/api");
  const manifest = JSON.parse(readFileSync(join(API, "package.json"), "utf8")) as {
    exports: { "./app": { types: string } };
  };
  const declaration = manifest.exports["./app"].types;
  mkdirSync(dirname(join(published, declaration)), { recursive: true });
  cpSync(join(API, "package.json"), join(published, "package.json"));
  cpSync(join(API, declaration), join(published, declaration));

  cpSync(join(import.meta.dirname, "client.ts"), join(consumer, "client.ts"));
  writeFileSync(join(consumer, "good.ts"), GOOD);
  for (const [name, [call]] of Object.entries(BAD)) writeFileSync(join(consumer, `${name}.ts`), `${CLIENT}${call}\n`);
  writeFileSync(
    join(consumer, "tsconfig.json"),
    JSON.stringify({ extends: join(WEB, "../../tsconfig.base.json"), include: ["*.ts"] }),
  );
});

afterAll(() => rmSync(consumer, { recursive: true, force: true }));

describe("the API's published type", () => {
  test.each([
    ["TypeScript 6", "typescript"],
    ["TypeScript 7", "@typescript/native"],
  ])(
    "accepts right calls and refuses each wrong one with %s",
    (_version, compiler) => {
      const tsc = join(WEB, "node_modules", compiler, "bin/tsc");
      const { stdout } = spawnSync(process.execPath, [tsc, "-p", consumer, "--pretty", "false"], {
        cwd: consumer,
        encoding: "utf8",
      });
      const refused = [...stdout.matchAll(/^(\S+)\.ts\(\d+,\d+\): error (TS\d+)/gm)].map((m) => [m[1], m[2]]);
      const expected = Object.entries(BAD).map(([name, [, error]]) => [name, error]);
      expect(refused.sort(), stdout).toEqual(expected.sort());
    },
    60_000,
  );

  test("gives web nothing to load at run time", () => {
    const { resolve } = createRequire(join(WEB, "package.json"));
    for (const name of ["@unset-sh/api/app", "@unset-sh/api", "@unset-sh/api/src/main.ts"]) {
      expect(() => resolve(name), name).toThrow(expect.objectContaining({ code: "ERR_PACKAGE_PATH_NOT_EXPORTED" }));
    }
  });
});
