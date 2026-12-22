import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  check,
  deployedImages,
  exitCode,
  headersFor,
  readSources,
  summary,
  type Source,
} from "./repository-advisories.ts";
import { triagedIds } from "./prerelease-watch.ts";

const root = join(import.meta.dirname, "..");

// Cut from GitHub's answers on 2026-12-22 (api.github.com/repos/<repository>/security-advisories).
const saved = {
  nodemailer: [
    advisory("GHSA-ppgq-hq5v-jvjg", "npm", "nodemailer", ">= 9.0.6, <= 10.6.10", "10.6.11"),
    advisory("GHSA-88gx-fmgj-xx9h", "npm", "nodemailer", ">= 3.0.0, <= 10.6.8", "10.6.9"),
  ],
  traefik: [
    advisory("GHSA-aaaa-aaaa-aaaa", "go", "github.com/traefik/traefik/v2", ">= v2.4.10, <= v2.11.64", "v2.11.65"),
    advisory("GHSA-jh7r-pf92-7jp8", "go", "github.com/traefik/traefik/v3", ">= v3.0.2, <= v3.7.22", "v3.7.23"),
  ],
  valkey: "<= 9.2.0-rc2, <= 9.1.3, <= 9.0.7, <= 8.1.11, <= 8.0.12, <= 7.2.15",
};
function advisory(id: string, ecosystem: string, name: string, range: string | null, patched: string | null) {
  const vulnerabilities = [
    { package: { ecosystem, name }, vulnerable_version_range: range, patched_versions: patched },
  ];
  return {
    ghsa_id: id,
    severity: "high",
    summary: "A made-up summary",
    state: "published",
    withdrawn_at: null,
    vulnerabilities,
  };
}

let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => server?.stop(true));
type Reply = (url: URL, api: string) => Response;
/** Runs the check against a server that answers as GitHub does; returns what it reports and which paths it asked. */
async function checked(sources: Source[], reply: Reply, triaged: string[] = [], waiting: Record<string, string> = {}) {
  const asked: string[] = [];
  const api = (server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request): Response => {
      const url = new URL(request.url);
      asked.push(url.pathname);
      expect(request.headers.get("authorization")).toBeNull();
      return reply(url, api.url.origin);
    },
  }));
  const rows = await check(sources, new Set(triaged), { api: api.url.origin, token: "a-token" });
  return { rows, asked, table: summary(rows, [], waiting), exit: exitCode(rows) };
}
const nodemailer = (version: string): Source => ({
  repository: "nodemailer/nodemailer",
  holds: [{ name: "nodemailer", version, npm: true }],
});
const image = (repository: string, name: string, version?: string): Source => ({
  repository,
  holds: [{ name, version, npm: false }],
});
const answers = (body: unknown) => () => Response.json(body);

describe("a version against its repository's advisories", () => {
  test.each([
    ["10.6.1", ["GHSA-ppgq-hq5v-jvjg", "GHSA-88gx-fmgj-xx9h"], 1],
    ["10.6.9", ["GHSA-ppgq-hq5v-jvjg"], 1],
    ["10.6.11", [], 0],
  ])("nodemailer %s", async (version, ids, exit) => {
    const run = await checked([nodemailer(version)], answers(saved.nodemailer));
    expect(run.rows.flatMap((row) => row.applies.map(({ id }) => id))).toEqual(ids);
    expect<number>(run.exit).toBe(exit);
    for (const id of ids) expect(run.table).toContain(id);
  });

  test("an image is compared with the ranges of its own major version", async () => {
    const old = await checked([image("traefik/traefik", "traefik", "3.7.21")], answers(saved.traefik));
    expect(old.rows[0]?.applies.map(({ id }) => id)).toEqual(["GHSA-jh7r-pf92-7jp8"]);
    expect((await checked([image("traefik/traefik", "traefik", "3.7.23")], answers(saved.traefik))).exit).toBe(0);
  });

  test("an advisory about another package of the same repository does not count", async () => {
    const other = [advisory("GHSA-bbbb-bbbb-bbbb", "npm", "nodemailer-other", "< 99.0.0", null)];
    expect((await checked([nodemailer("10.6.1")], answers(other))).exit).toBe(0);
  });

  test("a prerelease counts as older than its release", async () => {
    const range = [advisory("GHSA-cccc-cccc-cccc", "npm", "nodemailer", "< 11.0.0", "11.0.0")];
    expect((await checked([nodemailer("11.0.0-rc.2")], answers(range))).exit).toBe(1);
  });

  test("a withdrawn advisory and a triaged one do not fail the check; the triaged one is still shown", async () => {
    const withdrawn = { ...saved.nodemailer[1], withdrawn_at: "2026-12-22T00:00:00Z" };
    const run = await checked([nodemailer("10.6.1")], answers([saved.nodemailer[0], withdrawn]), [
      "GHSA-ppgq-hq5v-jvjg",
    ]);
    expect(run.exit).toBe(0);
    expect(run.table).toContain("GHSA-ppgq-hq5v-jvjg (triaged)");
    expect(run.table).not.toContain("GHSA-88gx-fmgj-xx9h");
  });
});

test("an advisory that waits for somebody says for whom, and still fails the check", async () => {
  const waiting = { "GHSA-ppgq-hq5v-jvjg": "chat, waiting for Alex" };
  const run = await checked([nodemailer("10.6.10")], () => Response.json(saved.nodemailer), [], waiting);
  expect(run.table).toContain("GHSA-ppgq-hq5v-jvjg (chat, waiting for Alex) high, nodemailer 10.6.10");
  expect(run.exit).toBe(1);
});

describe("the token", () => {
  test("goes to GitHub's API and to no other address", () => {
    expect(headersFor("https://api.github.com/repos/a/b", "a-token").authorization).toBe("Bearer a-token");
    for (const url of ["http://api.github.com/x", "https://api.github.com.example/x", "https://github.com/x"])
      expect(headersFor(url, "a-token").authorization).toBeUndefined();
  });
  test.each([undefined, ""])("is not needed: %p", (token) => {
    expect(headersFor("https://api.github.com/repos/a/b", token).authorization).toBeUndefined();
  });
  test("does not follow a redirect, so a moved repository is not checked", async () => {
    const run = await checked([nodemailer("10.6.10")], (url) =>
      url.pathname.startsWith("/repos/") ? Response.redirect("/elsewhere", 301) : Response.json([]),
    );
    expect(run.rows[0]?.unchecked).toBe("GitHub answered 301");
    expect(run.asked).toHaveLength(1);
  });
});

describe("a range it cannot read for certain asks for a reader", () => {
  test.each([
    ["one bound for each release line", saved.valkey, null],
    ["words", "all versions", null],
    ["nothing", null, null],
  ])("%s", async (_, range, patched) => {
    const body = [advisory("GHSA-dddd-dddd-dddd", "other", "valkey-server", range, patched)];
    const run = await checked([image("valkey-io/valkey", "valkey/valkey", "8.1.5")], answers(body));
    expect(run.exit).toBe(1);
    expect(run.table).toContain("GHSA-dddd-dddd-dddd (read it: ");
  });

  // Ranges as projects wrote them on 2026-12-22.
  test.each([
    ">=5.6.3 <=5.8.0",
    "≤ 3.3.1",
    "3.0.1 through 3.3.3",
    "2.0.0-2.1.1, 3.0.0-3.0.2, 4.0.0",
    "1 <=1.28.1 || 2 <=2.0.5 || 3 <=3.20.3 || 4 <=4.9.1",
    ">=openfga-0.2.16, <openfga-0.2.32",
    ">= 1.113.0rc1, < 1.120.1",
    "1.0.0-alpha.56 - 1.0.0-alpha.82",
    "7.2.10 and below, 8.0.5 and below",
  ])("not when every version it names is older than ours: %s", async (range) => {
    const body = [advisory("GHSA-dddd-dddd-dddd", "other", "valkey-server", range, "")];
    expect((await checked([image("valkey-io/valkey", "valkey/valkey", "8.1.5")], answers(body))).exit).toBe(0);
  });

  test.each([
    ">= 17.1.0-rc.1, >= 17.1.0",
    "3.0.0 and above",
    "3.0.0 and later, 4.0.0",
    "3.x, 4.0.0",
    "3.0.0+",
    "after 3.0.0",
    "All versions",
    "alpha.13 - alpha.81",
    "7.2.10, 43.0.0",
    "<= 7.2.10, 99.0.0",
  ])("still when an older version may not be the end of it: %s", async (range) => {
    const body = [advisory("GHSA-dddd-dddd-dddd", "other", "matrix-js-sdk", range, "")];
    const run = await checked([image("matrix-org/matrix-js-sdk", "matrix-js-sdk", "43.0.0")], answers(body));
    expect(run.table).toContain("GHSA-dddd-dddd-dddd (read it: ");
  });

  test("not when it names a fix in our own release line that we have", async () => {
    const body = [advisory("GHSA-dddd-dddd-dddd", "other", "valkey-server", saved.valkey, "9.1.4, 9.0.8, 8.1.12")];
    const source = image("valkey-io/valkey", "valkey/valkey", "9.0.9");
    expect((await checked([source], answers(body))).exit).toBe(0);
  });

  test("an image without a known version has every advisory to read", async () => {
    expect(
      (await checked([image("traefik/traefik", "traefik")], answers(saved.traefik))).rows[0]?.applies,
    ).toHaveLength(2);
  });
});

describe("what it could not ask is not checked, never clean", () => {
  const limited = () =>
    Response.json(
      { message: "API rate limit exceeded" },
      { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1797941007" } },
    );
  const second: Source = { ...nodemailer("10.6.1"), repository: "sveltejs/kit" };

  test("a rate limit ends the asking and marks the rest", async () => {
    let first = true;
    const reply = () => (first ? ((first = false), Response.json([])) : limited());
    const run = await checked([nodemailer("10.6.11"), second, { ...second, repository: "sveltejs/svelte" }], reply);
    expect(run.asked).toHaveLength(2);
    expect(run.table.match(/not checked: rate limit/g)).toHaveLength(2);
    expect(run.table.toLowerCase()).not.toContain("clean");
    expect(run.exit).toBe(0);
  });

  test("a check that reached nothing fails", async () => {
    expect((await checked([nodemailer("10.6.11")], limited)).exit).toBe(1);
  });

  test.each([
    ["an error", () => new Response("no", { status: 500 })],
    ["a page that is not JSON", () => new Response("<html>")],
    ["an answer that is not a list", answers({ message: "hello" })],
    ["a list of something else", answers([{ id: 1 }])],
  ])("%s", async (_, reply) => {
    const run = await checked([nodemailer("10.6.11"), second], reply);
    expect(run.rows.map((row) => row.unchecked !== undefined)).toEqual([true, true]);
  });

  test("a later page that fails leaves the whole source unchecked, with what the first page showed", async () => {
    const reply: Reply = (url, api) =>
      url.searchParams.has("after")
        ? new Response("no", { status: 502 })
        : Response.json(saved.nodemailer, { headers: { link: `<${api}${url.pathname}?after=x>; rel="next"` } });
    const run = await checked([nodemailer("10.6.1")], reply);
    expect(run.rows[0]?.unchecked).toBeDefined();
    expect(run.rows[0]?.applies).toHaveLength(2);
    expect(run.exit).toBe(1);
  });

  test("a next page on another host is not asked", async () => {
    const reply = () => Response.json([], { headers: { link: '<https://elsewhere.test/x>; rel="next"' } });
    expect((await checked([nodemailer("10.6.11")], reply)).rows[0]?.unchecked).toBeDefined();
  });
});

describe("the list", () => {
  const { sources, elsewhere } = readSources(root);

  test("has every image we take from others, at the version we run", () => {
    const listed = new Set([
      ...sources.flatMap(({ holds }) => holds.map(({ name }) => name)),
      ...elsewhere.map(({ image }) => image),
    ]);
    expect(deployedImages(root).filter(({ name }) => !listed.has(name))).toEqual([]);
    expect(deployedImages(root).length).toBeGreaterThan(10);
  });

  test("says who waits only for advisories nobody has triaged", () => {
    const { waiting } = readSources(root);
    const triaged = triagedIds(readFileSync(join(root, "scripts/scan/osv-scanner.toml"), "utf8"));
    expect(Object.keys(waiting).filter((id) => triaged.has(id))).toEqual([]);
  });

  test("names only packages that bun.lock holds, and fits GitHub's 60 requests an hour", () => {
    const lock = readFileSync(join(root, "bun.lock"), "utf8");
    const names = sources.flatMap(({ holds }) => holds.filter(({ npm, version }) => npm && version !== undefined));
    expect(names.length).toBeGreaterThan(30);
    expect(names.filter(({ name }) => !lock.includes(`"${name}@`) && name !== "@atproto/pds")).toEqual([]);
    expect(new Set(sources.map(({ repository }) => repository)).size).toBeLessThan(50);
  });
});
