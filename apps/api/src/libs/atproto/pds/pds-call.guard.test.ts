// The credential is restored in one file under src/. A planted source that calls client.restore, or
// builds an XRPC client, fails.

import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..", "..");
/** Session restore stays in pds-call.ts. repo-client.ts builds the official client, over a session or with none. */
const SESSION = "libs/atproto/pds/pds-call.ts";
const CLIENT = "libs/atproto/pds/repo-client.ts";
const ALLOWED = new Set([SESSION, CLIENT]);
const SKIP = new Set(["node_modules", "dist", ".git", "tests"]);

/** True when `source` restores an OAuth session or constructs an XRPC client. */
export function buildsPdsClient(source: string): boolean {
  return (
    source.includes("client.restore(") ||
    (source.includes("@atproto/api") && source.includes("new Agent(")) ||
    (source.includes("@atproto/lex-client") && source.includes("new Client("))
  );
}

function files(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name) || name.endsWith(".test.ts") || name.endsWith(".check.ts")) continue;
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) found.push(...files(path));
    else if (name.endsWith(".ts") || name.endsWith(".tsx")) found.push(path);
  }
  return found;
}

test("pdsCall.guard", () => {
  const offenders = files(ROOT)
    .map((path) => relative(ROOT, path))
    .filter((path) => !ALLOWED.has(path) && buildsPdsClient(readFileSync(join(ROOT, path), "utf8")));
  expect(offenders).toEqual([]);
  expect(buildsPdsClient(readFileSync(join(ROOT, SESSION), "utf8"))).toBe(true);
  const client = readFileSync(join(ROOT, CLIENT), "utf8");
  expect(client).not.toContain("client.restore(");
  expect(buildsPdsClient(client)).toBe(true);
  expect(buildsPdsClient("client.restore(did);")).toBe(true);
  expect(buildsPdsClient('import { Agent } from "@atproto/api";\nnew Agent(session);')).toBe(true);
  expect(buildsPdsClient('import { Client } from "@atproto/lex-client";\nnew Client(session);')).toBe(true);
});
