// The CI job of each workspace, read from .github/ci-workspaces.json: the services it starts, the packages it builds
// first, its command, its time limit and its coverage floor. ci.yml runs the affected entries as one matrix job.

import { readFileSync } from "node:fs";
import { join } from "node:path";

export type ServiceName = "postgres" | "openfga" | "valkey";

export type ServiceSpec = {
  /** The image, pinned by digest. */
  image: string;
  /** The ci-check.yml input that starts it. */
  input: `${ServiceName}-image`;
  /** The variables ci-check.yml sets for it, which the tests read. */
  env: string[];
};

export type WorkspaceJob = {
  services?: ServiceName[];
  /** Packages built before the command, in order, by package name. */
  build?: string[];
  command: string;
  /** Steps after the coverage floor that are not this workspace's own tests. */
  then?: string;
  /** Workspace-wide variables the tests read, such as REQUIRE_IPV6. */
  set?: Record<string, string>;
  timeoutMinutes: number;
  coverageFloor?: number;
  /** Why the workspace has no coverage floor. */
  noCoverage?: string;
};

export type CiWorkspaces = {
  services: Record<ServiceName, ServiceSpec>;
  workspaces: Record<string, WorkspaceJob>;
};

/** One row of the matrix: the inputs of tooling's ci-check.yml. An image input left empty starts no service. */
export type MatrixRow = {
  id: string;
  command: string;
  "timeout-minutes": number;
  "postgres-image": string;
  "openfga-image": string;
  "valkey-image": string;
};

export const CONFIG_PATH = ".github/ci-workspaces.json";

export function loadCiWorkspaces(root: string): CiWorkspaces {
  return JSON.parse(readFileSync(join(root, CONFIG_PATH), "utf8")) as CiWorkspaces;
}

export function coverageFloor(config: CiWorkspaces, id: string): number {
  const job = config.workspaces[id];
  if (job === undefined) throw new Error(`${CONFIG_PATH} has no entry for ${id}`);
  if (job.coverageFloor === undefined) throw new Error(`${id} has no coverage floor: ${job.noCoverage ?? "no reason"}`);
  return job.coverageFloor;
}

const shellValue = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

/** The shell command the workspace's job runs: variables, builds, its command, its coverage floor, then the rest. */
export function jobCommand(id: string, job: WorkspaceJob): string {
  const set = Object.entries(job.set ?? {}).map(([name, value]) => `export ${name}=${shellValue(value)}`);
  const builds = (job.build ?? []).map((name) => `bun run --filter ${name} build`);
  const floor = job.coverageFloor === undefined ? [] : [`bun scripts/coverage-floor.ts ${id}`];
  return [...set, ...builds, job.command, ...floor, ...(job.then === undefined ? [] : [job.then])].join(" && ");
}

export function matrixRows(config: CiWorkspaces, ids: Iterable<string>): MatrixRow[] {
  const rows: MatrixRow[] = [];
  for (const id of [...ids].sort()) {
    const job = config.workspaces[id];
    if (job === undefined) throw new Error(`${CONFIG_PATH} has no entry for ${id}`);
    const services = new Set(job.services ?? []);
    const image = (name: ServiceName): string => (services.has(name) ? config.services[name].image : "");
    rows.push({
      id,
      command: jobCommand(id, job),
      "timeout-minutes": job.timeoutMinutes,
      "postgres-image": image("postgres"),
      "openfga-image": image("openfga"),
      "valkey-image": image("valkey"),
    });
  }
  return rows;
}
