// Every event in the log catalog (logger.ts `EVENTS`) is one this app's own code writes, so the catalog never again
// names features the app does not have. The base events the logger writes itself are found in logger.ts.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const here = import.meta.dirname;
const logger = readFileSync(join(here, "logger.ts"), "utf8");
const list = logger.slice(logger.indexOf("const EVENTS = ["), logger.indexOf("] as const;"));
const events = [...list.matchAll(/^\s+"([a-z0-9_.]+)",$/gm)].map((m) => m[1] as string);
const sources = readdirSync(join(here, "../../../.."), { recursive: true, encoding: "utf8" })
  .filter(
    (path) =>
      /\.(ts|svelte)$/.test(path) &&
      !path.endsWith(".test.ts") &&
      !path.endsWith("log/logger.ts") &&
      !/^(node_modules|build|\.svelte-kit|scripts)\//.test(path),
  )
  .map((path) => readFileSync(join(here, "../../../..", path), "utf8"))
  .join("\n")
  .concat(logger.replace(list, ""))
  // The shared config loader writes events from this catalog too.
  .concat(readFileSync(join(dirname(fileURLToPath(import.meta.resolve("@unset-sh/server-kit"))), "load.ts"), "utf8"));

const unwritten = (names: readonly string[]) => names.filter((event) => !sources.includes(`"${event}"`));

describe("the log catalog", () => {
  test("names only events the app writes", () => {
    expect(events.length).toBeGreaterThan(5);
    expect(unwritten(events)).toEqual([]);
  });

  test("an event no code writes is found", () => {
    const planted = ["planted", "never_written"].join(".");
    expect(unwritten([...events, planted])).toEqual([planted]);
  });
});
