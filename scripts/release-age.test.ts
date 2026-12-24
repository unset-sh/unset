import { describe, expect, test } from "bun:test";
import { ageDecision, findProblems, lockedPackages, nonRegistryProblems } from "./release-age.ts";

const hour = 60 * 60 * 1000;
const now = Date.parse("2026-11-28T12:00:00Z");

describe("ageDecision", () => {
  test("accepts a package published at least 72 hours ago", () => {
    expect(ageDecision(now - 72 * hour, now, undefined, undefined)).toBe("ok");
  });

  test("rejects a younger package with no exception", () => {
    expect(ageDecision(now - 71 * hour, now, undefined, undefined)).toBe("too-new");
  });

  test("accepts a younger package that fixes an advisory", () => {
    expect(
      ageDecision(now - hour, now, undefined, {
        name: "example",
        version: "1.0.1",
        advisory: "GHSA-example",
      }),
    ).toBe("ok");
  });

  test("accepts an already adopted package until its exception expires", () => {
    expect(
      ageDecision(
        now - hour,
        now,
        { name: "example", version: "1.0.0", removeAfter: "2026-11-29T00:00:00Z" },
        undefined,
      ),
    ).toBe("ok");
  });

  test("rejects an adopted package after the exception expires", () => {
    expect(
      ageDecision(
        now - hour,
        now,
        { name: "example", version: "1.0.0", removeAfter: "2026-11-28T00:00:00Z" },
        undefined,
      ),
    ).toBe("expired-exception");
  });
});

describe("lockedPackages", () => {
  const lock = `{
    "lockfileVersion": 2,
    "workspaces": { "": { "name": "unset" } },
    "packages": {
      "@unset-sh/api": ["@unset-sh/api@workspace:apps/api"],
      "svelte": ["svelte@5.0.0", "", {}, "sha512-x"],
      "svelte/esrap": ["esrap@2.1.0", "", {}, "sha512-y"],
      "undici_v6": ["undici@6.29.1", "", {}, "sha512-z"],
      "dup": ["svelte@5.0.0", "", {}, "sha512-x"],
    },
  }`;

  test("lists every registry package once, including transitive and aliased ones", () => {
    expect(lockedPackages(lock).registry).toEqual([
      { name: "esrap", version: "2.1.0" },
      { name: "svelte", version: "5.0.0" },
      { name: "undici", version: "6.29.1" },
    ]);
  });

  test("skips workspace members", () => {
    const { registry, nonRegistry } = lockedPackages(lock);
    expect([...registry, ...nonRegistry].some((entry) => entry.name.startsWith("@unset-sh/"))).toBe(false);
  });

  // Each source form Bun writes for a dependency that is not on the npm registry.
  const sources: Record<string, string> = {
    git: "git+ssh://git@github.com/example/pkg.git#abc123",
    github: "github:example/pkg#abc123",
    tarball: "https://example.com/pkg-1.0.0.tgz",
    http: "http://example.com/pkg-1.0.0.tgz",
    file: "file:../vendored/pkg",
    link: "link:pkg",
    npm: "npm:other@1.0.0",
  };

  for (const [kind, source] of Object.entries(sources)) {
    test(`returns a ${kind} source as non-registry, not as a registry package`, () => {
      const text = `{ "packages": { "svelte": ["svelte@5.0.0", "", {}, "sha512-x"], "pkg": ["pkg@${source}"] } }`;
      const locked = lockedPackages(text);
      expect(locked.registry).toEqual([{ name: "svelte", version: "5.0.0" }]);
      expect(locked.nonRegistry).toEqual([{ name: "pkg", version: source }]);
    });
  }

  test("returns a package from another registry as non-registry, with the address it comes from", () => {
    const other = `{ "packages": {
      "svelte": ["svelte@5.0.0", "", {}, "sha512-x"],
      "esrap": ["esrap@2.1.0", "https://packages.example.com/esrap-2.1.0.tgz", {}, "sha512-y"],
    } }`;
    expect(lockedPackages(other)).toEqual({
      registry: [{ name: "svelte", version: "5.0.0" }],
      nonRegistry: [{ name: "esrap", version: "2.1.0 from https://packages.example.com/esrap-2.1.0.tgz" }],
    });
  });

  test("fails on a registry package whose entry does not say where it comes from", () => {
    expect(() => lockedPackages(`{ "packages": { "svelte": ["svelte@5.0.0"] } }`)).toThrow("svelte");
  });

  test("fails on a lockfile it cannot read", () => {
    expect(() => lockedPackages("{}")).toThrow();
    expect(() => lockedPackages('{ "packages": { "a": ["noversion"] } }')).toThrow();
  });
});

describe("findProblems", () => {
  const none = { adoptedBeforeRule: [], vulnerabilityFixes: [], nonRegistry: [] };
  const times = (table: Record<string, Record<string, string>>) => (name: string) => Promise.resolve(table[name] ?? {});
  const old = new Date(now - 100 * hour).toISOString();
  const fresh = new Date(now - hour).toISOString();

  test("accepts old packages and rejects a fresh transitive one", async () => {
    const problems = await findProblems(
      [
        { name: "svelte", version: "5.0.0" },
        { name: "esrap", version: "2.1.0" },
      ],
      none,
      now,
      times({ svelte: { "5.0.0": old }, esrap: { "2.1.0": fresh } }),
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("esrap@2.1.0");
  });

  test("rejects a version with no publish time", async () => {
    const problems = await findProblems([{ name: "ghost", version: "1.0.0" }], none, now, times({}));
    expect(problems).toEqual(["ghost@1.0.0 has no publish time on npm"]);
  });

  test("still honours a vulnerability exception", async () => {
    const exceptions = {
      adoptedBeforeRule: [],
      vulnerabilityFixes: [{ name: "esrap", version: "2.1.0", advisory: "GHSA-example" }],
      nonRegistry: [],
    };
    const problems = await findProblems(
      [{ name: "esrap", version: "2.1.0" }],
      exceptions,
      now,
      times({ esrap: { "2.1.0": fresh } }),
    );
    expect(problems).toEqual([]);
  });

  test("a failing registry lookup fails the check", async () => {
    const broken = (): Promise<Record<string, unknown>> => Promise.reject(new Error("npm returned 503"));
    const outcome = await findProblems([{ name: "a", version: "1.0.0" }], none, now, broken).catch((e: unknown) => e);
    expect(outcome).toBeInstanceOf(Error);
  });
});

describe("nonRegistryProblems", () => {
  const exceptions = (nonRegistry: { name: string; source: string; reason: string }[]) => ({
    adoptedBeforeRule: [],
    vulnerabilityFixes: [],
    nonRegistry,
  });
  const git = { name: "pkg", version: "github:example/pkg#abc123" };

  test("fails a git, tarball or file dependency with no entry", () => {
    const problems = nonRegistryProblems(
      [git, { name: "tar", version: "https://example.com/tar-1.0.0.tgz" }, { name: "loc", version: "file:../loc" }],
      exceptions([]),
    );
    expect(problems).toHaveLength(3);
    expect(problems[0]).toContain("does not come from the npm registry");
  });

  test("passes a non-registry dependency listed with its exact source and a reason", () => {
    const listed = exceptions([{ name: "pkg", source: git.version, reason: "Patched fork, reviewed 2026-11-30." }]);
    expect(nonRegistryProblems([git], listed)).toEqual([]);
  });

  test("an entry for another commit of the same package does not cover it", () => {
    const other = exceptions([{ name: "pkg", source: "github:example/pkg#def456", reason: "Older pin." }]);
    expect(nonRegistryProblems([git], other)).toHaveLength(1);
  });

  test("a workspace member is not reported", () => {
    const text = `{ "packages": { "svelte": ["svelte@5.0.0", "", {}, "sha512-x"], "@unset-sh/api": ["@unset-sh/api@workspace:apps/api"] } }`;
    expect(nonRegistryProblems(lockedPackages(text).nonRegistry, exceptions([]))).toEqual([]);
  });
});
