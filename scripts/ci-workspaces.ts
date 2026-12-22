// The CI job of each workspace, read from .github/ci-workspaces.json: the services it starts, the packages it builds
// first, its command, its time limit and its coverage floor, and any job that runs beside it. ci.yml runs the affected
// entries as one matrix job.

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

/** A second job a workspace runs in parallel with its own, such as chat's Synapse tests. */
export type AlongsideJob = {
  services?: ServiceName[];
  command: string;
  timeoutMinutes: number;
};

export type WorkspaceJob = {
  services?: ServiceName[];
  command: string;
  /** Workspace-wide variables the tests read, such as REQUIRE_IPV6. */
  set?: Record<string, string>;
  timeoutMinutes: number;
  coverageFloor?: number;
  /** Why the workspace has no coverage floor. */
  noCoverage?: string;
  /** Jobs that run whenever this workspace's job runs, each its own matrix row and status check, by id. */
  alongside?: Record<string, AlongsideJob>;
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

/**
 * The shell command the workspace's job runs: variables, what its dependencies generate (Bun's `name^...` selects them
 * and runs their `generate` scripts in dependency order), its command, then its coverage floor.
 */
export function jobCommand(id: string, packageName: string, job: WorkspaceJob): string {
  const set = Object.entries(job.set ?? {}).map(([name, value]) => `export ${name}=${shellValue(value)}`);
  const generate = `bun run --if-present --filter '${packageName}^...' generate`;
  const floor = job.coverageFloor === undefined ? [] : [`bun scripts/coverage-floor.ts ${id}`];
  return [...set, generate, job.command, ...floor].join(" && ");
}

function row(config: CiWorkspaces, id: string, command: string, job: AlongsideJob): MatrixRow {
  const services = new Set(job.services ?? []);
  const image = (name: ServiceName): string => (services.has(name) ? config.services[name].image : "");
  return {
    id,
    command,
    "timeout-minutes": job.timeoutMinutes,
    "postgres-image": image("postgres"),
    "openfga-image": image("openfga"),
    "valkey-image": image("valkey"),
  };
}

/** The affected workspaces' rows, each followed by the rows of the jobs that run alongside it. */
export function matrixRows(
  config: CiWorkspaces,
  ids: Iterable<string>,
  /** Package name by workspace id. */
  names: ReadonlyMap<string, string>,
): MatrixRow[] {
  const rows: MatrixRow[] = [];
  for (const id of [...ids].sort()) {
    const job = config.workspaces[id];
    const name = names.get(id);
    if (job === undefined || name === undefined) throw new Error(`${CONFIG_PATH} has no entry for ${id}`);
    rows.push(row(config, id, jobCommand(id, name, job), job));
    for (const [extra, alongside] of Object.entries(job.alongside ?? {})) {
      rows.push(row(config, extra, alongside.command, alongside));
    }
  }
  return rows;
}
