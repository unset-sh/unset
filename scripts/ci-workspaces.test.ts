import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadWorkspaces } from "./affected-workspaces.ts";
import { jobCommand, loadCiWorkspaces, matrixRows, type ServiceName, type WorkspaceJob } from "./ci-workspaces.ts";
import { SERVICES } from "./test-services.ts";

const repo = join(import.meta.dirname, "..");
const config = loadCiWorkspaces(repo);
const workspaces = loadWorkspaces(repo);
const entries = Object.entries(config.workspaces);
const names = new Map(workspaces.map((workspace) => [workspace.id, workspace.name]));

const listed = (names: readonly string[] | undefined): string =>
  names === undefined || names.length === 0 ? "none" : names.map((name) => `\`${name}\``).join(", ");

const docsLine = (id: string, job: WorkspaceJob): string => `- \`${id}\`: services ${listed(job.services)}`;

describe(".github/ci-workspaces.json", () => {
  test("has exactly one entry for every workspace", () => {
    expect(Object.keys(config.workspaces).sort()).toEqual(workspaces.map((workspace) => workspace.id).sort());
  });

  test("pins every service image by digest, the same image compose.yaml runs", () => {
    const compose = readFileSync(join(repo, "compose.yaml"), "utf8");
    for (const [name, service] of Object.entries(config.services)) {
      expect(service.image).toMatch(/^[a-z0-9/._-]+:[0-9A-Za-z.-]+@sha256:[0-9a-f]{64}$/);
      expect<string>(service.input).toBe(`${name}-image`);
      expect(compose).toContain(`image: ${service.image}\n`);
    }
  });

  test("gives every entry a coverage floor, or the reason it has none", () => {
    for (const [id, job] of entries) {
      const hasFloor = job.coverageFloor !== undefined;
      expect([id, hasFloor !== (job.noCoverage !== undefined)]).toEqual([id, true]);
      if (hasFloor) {
        expect(job.coverageFloor).toBeGreaterThanOrEqual(0);
        expect(job.coverageFloor).toBeLessThanOrEqual(100);
      }
    }
  });

  test("names only services it defines, with a time limit", () => {
    for (const [id, job] of entries) {
      for (const service of job.services ?? []) expect([id, service in config.services]).toEqual([id, true]);
      expect(job.timeoutMinutes).toBeGreaterThan(0);
    }
  });

  test("starts each service for every workspace whose tests need it, with the env those tests read", () => {
    for (const name of Object.keys(config.services) as ServiceName[]) {
      const declared = config.services[name].env;
      for (const variable of SERVICES[name].env) expect([name, declared.includes(variable)]).toEqual([name, true]);
      for (const pattern of SERVICES[name].files) {
        const owner = workspaces.find((workspace) => pattern.startsWith(`${workspace.dir}/`));
        if (owner === undefined) throw new Error(`${pattern} is in no workspace`);
        const job = config.workspaces[owner.id];
        const rows = [job, ...Object.values(job?.alongside ?? {})];
        if (!rows.some((row) => row?.services?.includes(name)))
          throw new Error(`${owner.id} needs ${name} for ${pattern}`);
      }
    }
  });

  test("generates what a workspace's dependencies produce before its command, in Bun's dependency order", () => {
    const api = config.workspaces.api;
    if (api === undefined) throw new Error("no api entry");
    expect(jobCommand("api", "@unset-sh/api", api)).toBe(
      "export REQUIRE_IPV6='1' && bun run --if-present --filter '@unset-sh/api^...' generate && bun run --filter @unset-sh/api check && bun scripts/coverage-floor.ts api",
    );
    for (const row of matrixRows(config, ["hello"], names)) {
      expect(row.command).toStartWith("bun run --if-present --filter '@unset-sh/plugin-hello^...' generate && ");
    }
  });

  test("never skips the IPv6 loopback tests in CI", () => {
    expect(config.workspaces.api?.set).toEqual({ REQUIRE_IPV6: "1" });
    expect(config.workspaces.web?.set).toEqual({ REQUIRE_IPV6: "1" });
  });

  test("runs chat's Synapse tests in their own row beside chat's, with Postgres and 40 minutes", () => {
    const [chat, synapse, ...rest] = matrixRows(config, ["chat"], names);
    expect(rest).toEqual([]);
    expect(chat?.command).not.toContain("synapse");
    expect(chat?.["timeout-minutes"]).toBe(10);
    expect(synapse?.id).toBe("chat-synapse");
    expect(synapse?.command).toContain("bun test ./apps/chat-server-policy/test ./apps/chat/test");
    expect(synapse?.command).not.toContain("coverage-floor");
    expect(synapse?.["timeout-minutes"]).toBe(40);
    expect(synapse?.["postgres-image"]).toBe(config.services.postgres.image);
  });

  test("exports a variable an entry sets before everything else, quoted for the shell", () => {
    expect(
      jobCommand("x", "@unset-sh/x", { command: "bun test", timeoutMinutes: 5, noCoverage: "-", set: { A: "it's" } }),
    ).toBe("export A='it'\\''s' && bun run --if-present --filter '@unset-sh/x^...' generate && bun test");
  });

  test("leaves the image empty for a service an entry does not start", () => {
    const [authz] = matrixRows(config, ["authz"], names);
    expect(authz?.["openfga-image"]).toBe(config.services.openfga.image);
    expect(authz?.["postgres-image"]).toBe("");
    expect(authz?.["valkey-image"]).toBe("");
  });

  test("docs/testing.md lists every entry's services", () => {
    const docs = readFileSync(join(repo, "docs/testing.md"), "utf8");
    for (const [id, job] of entries) {
      expect(docs).toContain(docsLine(id, job));
      for (const [extra, alongside] of Object.entries(job.alongside ?? {})) {
        expect(docs).toContain(`- \`${extra}\` (beside \`${id}\`): services ${listed(alongside.services)}`);
      }
    }
  });
});
