import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

const workspaces = ["apps", "packages"].flatMap((group) =>
  readdirSync(join(ROOT, group))
    .map((name) => `${group}/${name}`)
    .filter((folder) => existsSync(join(ROOT, folder, "package.json"))),
);
const scriptsOf = (folder: string) =>
  Object.entries((JSON.parse(read(`${folder}/package.json`)) as { scripts?: Record<string, string> }).scripts ?? {});

test("bun test runs in random order from the root", () => {
  const config = Bun.TOML.parse(read("bunfig.toml")) as { test?: { randomize?: boolean } };
  expect(config.test?.randomize).toBe(true);
});

test("a workspace script that runs bun test from its own folder asks for random order", () => {
  const runsBunTest = (command: string) => /\bbun test\b/.test(command);
  const inFixedOrder = (command: string) => runsBunTest(command) && !command.includes("--randomize");
  const scripts = workspaces.flatMap((folder) =>
    scriptsOf(folder).map(([name, command]) => ({ name: `${folder} ${name}`, command })),
  );
  expect(scripts.some(({ command }) => runsBunTest(command))).toBe(true);
  expect(scripts.filter(({ command }) => inFixedOrder(command)).map(({ name }) => name)).toEqual([]);
  expect(["bun test src", "bun test --randomize src", "vitest run"].filter(inFixedOrder)).toEqual(["bun test src"]);
});

test("a workspace that runs Vitest shuffles its tests", () => {
  const vitest = workspaces.filter((folder) => scriptsOf(folder).some(([, command]) => /\bvitest\b/.test(command)));
  expect(vitest.length).toBeGreaterThan(0);
  for (const folder of vitest)
    expect(read(`${folder}/vite.config.ts`)).toMatch(/sequence:\s*\{\s*shuffle:\s*true\s*\}/);
});
