import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { latestStable, prereleasePins, row, summary, triagedIds } from "./prerelease-watch.ts";

const repo = join(import.meta.dirname, "..");

describe("prerelease watch", () => {
  test("finds the exact prerelease pins in the catalog and the workspaces", () => {
    const pins = prereleasePins(repo).map((pin) => `${pin.name}@${pin.version}`);
    for (const name of ["elysia", "@elysia/eden", "drizzle-orm", "@elysia/openapi", "drizzle-kit", "vaul-svelte"]) {
      expect(pins.some((pin) => pin.startsWith(`${name}@`))).toBe(true);
    }
    expect(pins.every((pin) => /@\d+\.\d+\.\d+-/.test(pin))).toBe(true);
  });

  test("reads the triaged ids from osv-scanner.toml", () => {
    const ids = triagedIds('[[IgnoredVulns]]\nid = "GHSA-aaaa"\nreason = "x"\n\n[[IgnoredVulns]]\nid = "GHSA-bbbb"\n');
    expect([...ids]).toEqual(["GHSA-aaaa", "GHSA-bbbb"]);
  });

  test("drops a triage entry once its effectiveUntil has passed", () => {
    const toml =
      '[[IgnoredVulns]]\nid = "GHSA-past"\neffectiveUntil = 2026-01-01T00:00:00Z\n\n' +
      '[[IgnoredVulns]]\nid = "GHSA-open"\neffectiveUntil = 2027-03-14T00:00:00Z\n';
    expect([...triagedIds(toml, new Date("2026-12-14T00:00:00Z"))]).toEqual(["GHSA-open"]);
    expect([...triagedIds(toml, new Date("2027-03-14T00:00:00Z"))]).toEqual([]);
  });

  test("names the newest stable release and whether it is newer than the pin", () => {
    expect(latestStable(["1.9.0", "2.0.0-rc.6", "1.10.2", "2.0.0-beta.1"])).toBe("1.10.2");
    const pin = { name: "elysia", version: "2.0.0-rc.6", where: "catalog" };
    expect(row(pin, ["1.4.0"], [], new Set()).newerStable).toBe(false);
    expect(row(pin, ["1.4.0", "2.0.0"], [], new Set()).newerStable).toBe(true);
    expect(row(pin, [], [], new Set()).latest).toBe("");
  });

  test("an advisory is untriaged unless its id or an alias is in osv-scanner.toml", () => {
    const pin = { name: "elysia", version: "2.0.0-rc.6", where: "catalog" };
    const advisories = [
      { id: "GHSA-one", aliases: ["CVE-1"] },
      { id: "GHSA-two", aliases: [] },
      { id: "GHSA-three", aliases: [] },
    ];
    const result = row(pin, [], advisories, new Set(["CVE-1", "GHSA-three"]));
    expect(result.untriaged).toEqual(["GHSA-two"]);
    expect(summary([result])).toContain("| elysia | 2.0.0-rc.6 | catalog | none | no | 3 | GHSA-two |");
  });
});
