// .github/scripts/staging-edge-check.sh against recorded edge answers, through a stub curl on PATH.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "..", ".github", "scripts", "staging-edge-check.sh");
const STAGING_HSTS = "max-age=86400; includeSubDomains";

type Edge = Record<string, { hsts?: string; body?: string }>;

const good = (): Edge => ({
  "https://staging.unset.sh/": { hsts: STAGING_HSTS },
  "https://staging.unset.cc/": { hsts: "max-age=63072000; includeSubDomains" },
  "https://staging.unset.ac/xrpc/_health": { hsts: STAGING_HSTS },
  "https://staging.unset.sh/robots.txt": { body: "User-agent: *\nDisallow: /\n" },
});

let bin: string;
beforeAll(() => {
  bin = mkdtempSync(join(tmpdir(), "stub-curl-"));
  const stub = `#!/usr/bin/env bun
const edge = JSON.parse(await Bun.file(process.env.STUB_EDGE).text());
const url = process.argv.at(-1);
const answer = edge[url];
if (answer === undefined) process.exit(7);
if (process.argv.includes("-D")) {
  const lines = ["HTTP/2 200", ...(answer.hsts === undefined ? [] : ["Strict-Transport-Security: " + answer.hsts])];
  process.stdout.write(lines.map((line) => line + "\\r\\n").join("") + "\\r\\n");
} else {
  process.stdout.write(answer.body ?? "");
}
`;
  writeFileSync(join(bin, "curl"), stub);
  chmodSync(join(bin, "curl"), 0o755);
});
afterAll(() => rmSync(bin, { recursive: true, force: true }));

const check = async (edge: Edge) => {
  const file = join(bin, "edge.json");
  writeFileSync(file, JSON.stringify(edge));
  const child = Bun.spawn(["bash", script], {
    env: { PATH: `${bin}:${process.env.PATH ?? ""}`, STUB_EDGE: file, EDGE_CHECK_PAUSE_S: "0", EDGE_CHECK_TRIES: "2" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, out] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  return { code, out };
};

describe("staging-edge-check.sh", () => {
  test("passes when every host sends staging's HSTS and robots.txt refuses every crawler", async () => {
    expect(await check(good())).toEqual({ code: 0, out: "" });
  });

  test.each([
    ["https://staging.unset.sh/", { hsts: `${STAGING_HSTS}; preload` }],
    ["https://staging.unset.sh/", { hsts: "max-age=63072000; includeSubDomains" }],
    ["https://staging.unset.cc/", { hsts: "max-age=63072000; includeSubDomains; preload" }],
    ["https://staging.unset.cc/", {}],
    ["https://staging.unset.sh/", {}],
    ["https://staging.unset.ac/xrpc/_health", { hsts: "max-age=86400; preload" }],
    ["https://staging.unset.ac/xrpc/_health", { hsts: "max-age=864000" }],
    ["https://staging.unset.sh/robots.txt", { body: "User-agent: *\nAllow: /\n" }],
  ])("fails when %s answers %j", async (url, answer) => {
    const { code, out } = await check({ ...good(), [url]: answer });
    expect(code).toBe(1);
    expect(out.trim().split("\n")).toHaveLength(1);
    expect(out).toStartWith(`::error::${url} `);
  });

  test("names every host that cannot be reached", async () => {
    const { code, out } = await check({});
    expect(code).toBe(1);
    expect(out.trim().split("\n")).toHaveLength(4);
  });

  test("accepts the PDS's one-day HSTS without subdomains", async () => {
    const edge = { ...good(), "https://staging.unset.ac/xrpc/_health": { hsts: "max-age=86400" } };
    expect((await check(edge)).code).toBe(0);
  });
});
