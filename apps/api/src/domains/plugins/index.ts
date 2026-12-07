// Plugins: a package of one name and exact version, its UI and backend in one image, that Core runs for one member's
// installation of it. The plugin reaches Core only through `broker`, which answers each operation after three checks:
// the installation record (the authority) is enabled and holds the operation; OpenFGA's projection of it agrees; and
// the member may do it on the resource. Nothing the plugin sends names who it acts for.
import type { Authorizer, Decision, PluginOperation } from "../authz/index.ts";
import { type Did, parseDid } from "../identity/index.ts";

/** The Core contract this build offers; a manifest names the one it was built against. */
export const CORE_CONTRACT = 1;

/** Each operation Core offers, by its versioned name, and the grant it needs. */
const OPERATIONS = {
  "profile.read@1": "profile_read",
} as const satisfies Record<string, PluginOperation>;
export type OperationName = keyof typeof OPERATIONS;
export const isOperation = (name: unknown): name is OperationName =>
  typeof name === "string" && Object.hasOwn(OPERATIONS, name);
export const grantOf = (operation: OperationName): PluginOperation => OPERATIONS[operation];

export type Manifest = {
  readonly name: string;
  readonly version: string;
  readonly core: number;
  readonly title: string;
  readonly description: string;
  /** The operations it may ask its member to grant; any other is refused unasked. */
  readonly operations: readonly OperationName[];
  /** The backend's entry file and the UI page, relative to the package root. */
  readonly backend: string;
  readonly ui: string;
};

const NAME = /^[a-z][a-z0-9-]{1,39}$/;
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const PATH = /^[a-z0-9-]+(\/[a-z0-9-]+)*\.(js|html)$/;
// eslint-disable-next-line no-control-regex -- the refused characters are the control characters
const PLAIN = /^[^\u0000-\u001f\u007f]+$/u;
const text = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max && PLAIN.test(value);

/** A manifest as the package states it, or why it is refused. */
export const parseManifest = (raw: unknown): Manifest | { readonly refused: string } => {
  if (typeof raw !== "object" || raw === null) return { refused: "not an object" };
  const m = raw as Record<string, unknown>;
  if (typeof m.name !== "string" || !NAME.test(m.name)) return { refused: "name" };
  if (typeof m.version !== "string" || !VERSION.test(m.version)) return { refused: "version" };
  if (m.core !== CORE_CONTRACT) return { refused: "core" };
  if (!text(m.title, 40)) return { refused: "title" };
  if (!text(m.description, 200)) return { refused: "description" };
  if (!Array.isArray(m.operations) || !m.operations.every(isOperation)) return { refused: "operations" };
  if (typeof m.backend !== "string" || !PATH.test(m.backend) || !m.backend.endsWith(".js"))
    return { refused: "backend" };
  if (typeof m.ui !== "string" || !PATH.test(m.ui) || !m.ui.endsWith(".html")) return { refused: "ui" };
  return {
    name: m.name,
    version: m.version,
    core: m.core,
    title: m.title,
    description: m.description,
    operations: [...new Set(m.operations)],
    backend: m.backend,
    ui: m.ui,
  };
};

/** What a member chose for one plugin. No record: not installed. */
export type InstallationState = { readonly enabled: boolean; readonly operations: readonly OperationName[] };

/** The authority on installations (adapters/postgres). */
export type InstallationStore = {
  list(did: Did): Promise<ReadonlyMap<string, InstallationState>>;
  get(did: Did, plugin: string): Promise<InstallationState | null>;
  save(did: Did, plugin: string, state: InstallationState): Promise<void>;
  remove(did: Did, plugin: string): Promise<void>;
};

/** OpenFGA's copy of an installation; `null` deletes it. Throws when it could not write. */
export type InstallationProjection = {
  project(did: Did, plugin: string, state: InstallationState | null): Promise<void>;
};

/** A plugin Core offers: its image, pinned by digest, and the manifest read from that image. */
export type CatalogEntry = { readonly image: string; readonly manifest: Manifest };
export type PluginCatalog = { list(): Promise<readonly CatalogEntry[]> };

export type OperationResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: "undeclared" | "invalid" | "denied" | "unavailable" };

export type RunOutcome =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: "failed" | "timeout" | "cancelled" | "crashed" | "protocol" | "unavailable" };

/** Where plugins run (adapters/plugin-runner): never in the API's own process or with its credentials. */
export type PluginRunner = {
  run(
    image: string,
    manifest: Manifest,
    input: unknown,
    broker: (operation: unknown, input: unknown) => Promise<OperationResult>,
  ): Promise<RunOutcome>;
  /** A file of the package, read from the image without running it; null when it is missing or too large. */
  file(image: string, path: string): Promise<string | null>;
};

/** What Core does for each operation once every check allows; the member is the installation's. */
export type CoreOperations = {
  readProfile(member: Did, profile: Did): Promise<unknown>;
};

const both = (a: Decision, b: Decision): Decision =>
  a === "unavailable" || b === "unavailable" ? "unavailable" : a === "allow" && b === "allow" ? "allow" : "deny";

const refusal = (d: Exclude<Decision, "allow">): OperationResult => ({
  ok: false,
  error: d === "deny" ? "denied" : "unavailable",
});

/** Answers the operations one running installation calls. The record is read again on every call. */
export const broker =
  (
    member: Did,
    manifest: Manifest,
    authorizer: Authorizer,
    store: Pick<InstallationStore, "get">,
    core: CoreOperations,
  ) =>
  async (operation: unknown, input: unknown): Promise<OperationResult> => {
    if (!isOperation(operation) || !manifest.operations.includes(operation)) return { ok: false, error: "undeclared" };
    let state: InstallationState | null;
    try {
      state = await store.get(member, manifest.name);
    } catch {
      return { ok: false, error: "unavailable" };
    }
    if (state === null || !state.enabled || !state.operations.includes(operation))
      return { ok: false, error: "denied" };
    const principal = { kind: "member", did: member } as const;
    const granted = authorizer.may(principal, grantOf(operation), {
      kind: "installation",
      id: `${member}/${manifest.name}`,
    });
    switch (operation) {
      case "profile.read@1": {
        // No DID: the member's own profile.
        const did = typeof input === "object" && input !== null ? (input as { did?: unknown }).did : undefined;
        const profile = did === undefined ? member : typeof did === "string" ? parseDid(did) : null;
        if (profile === null) return { ok: false, error: "invalid" };
        const decision = both(await granted, await authorizer.may(principal, "read", { kind: "profile", id: profile }));
        return decision === "allow" ? { ok: true, value: await core.readProfile(member, profile) } : refusal(decision);
      }
    }
  };

export type PluginPorts = {
  readonly catalog: PluginCatalog;
  readonly store: InstallationStore;
  readonly projection: InstallationProjection;
  readonly runner: PluginRunner;
  readonly authorizer: Authorizer;
  readonly core: CoreOperations;
};

export type PluginListing = CatalogEntry & { readonly installation: InstallationState | null };
type Unknown = { readonly ok: false; readonly reason: "unknown" };

/** Runs one member may have going at once; past it a run answers `unavailable`. */
export const MAX_RUNS_PER_MEMBER = 2;

/** A member's plugins: what Core offers, what they installed, and running an installed one for them. */
export function createPlugins(ports: PluginPorts) {
  // shortcut: counted in this process only, so each API replica allows its own; move to a shared store with replicas.
  const running = new Map<Did, number>();
  const entry = async (name: string) => (await ports.catalog.list()).find((e) => e.manifest.name === name);
  const installed = async (did: Did, name: string) => {
    const found = await entry(name);
    if (found === undefined) return undefined;
    const state = await ports.store.get(did, name);
    return state?.enabled === true ? found : undefined;
  };
  return {
    async list(did: Did): Promise<PluginListing[]> {
      const [catalog, mine] = await Promise.all([ports.catalog.list(), ports.store.list(did)]);
      return catalog.map((e) => ({ ...e, installation: mine.get(e.manifest.name) ?? null }));
    },

    /**
     * Installs or changes the plugin with exactly these grants. The record is written first: until the projection
     * agrees, every call is refused, so a failed projection write never grants more than the member chose.
     */
    async install(
      did: Did,
      name: string,
      operations: readonly OperationName[],
    ): Promise<{ ok: true } | Unknown | { ok: false; reason: "not_requested" | "unavailable" }> {
      const found = await entry(name);
      if (found === undefined) return { ok: false, reason: "unknown" };
      if (!operations.every((op) => found.manifest.operations.includes(op)))
        return { ok: false, reason: "not_requested" };
      const state = { enabled: true, operations: [...new Set(operations)] };
      await ports.store.save(did, name, state);
      try {
        await ports.projection.project(did, name, state);
      } catch {
        return { ok: false, reason: "unavailable" };
      }
      return { ok: true };
    },

    /** Removes the record, then the projection; a projection left behind grants nothing without the record. */
    async remove(did: Did, name: string): Promise<void> {
      await ports.store.remove(did, name);
      try {
        await ports.projection.project(did, name, null);
      } catch {
        // shortcut: a stale projection is inert without its record; a reconciler should delete it if any are seen.
      }
    },

    /** The plugin's UI page, for a member who has it enabled; null otherwise. */
    async ui(did: Did, name: string): Promise<string | null> {
      const found = await installed(did, name);
      return found === undefined ? null : ports.runner.file(found.image, found.manifest.ui);
    },

    /** The plugin's answer, or null when the caller has no enabled installation of it. */
    async invoke(did: Did, name: string, input: unknown): Promise<RunOutcome | null> {
      const found = await installed(did, name);
      if (found === undefined) return null;
      const mine = running.get(did) ?? 0;
      if (mine >= MAX_RUNS_PER_MEMBER) return { ok: false, error: "unavailable" };
      running.set(did, mine + 1);
      try {
        const answer = broker(did, found.manifest, ports.authorizer, ports.store, ports.core);
        return await ports.runner.run(found.image, found.manifest, input, answer);
      } finally {
        const left = (running.get(did) ?? 1) - 1;
        if (left === 0) running.delete(did);
        else running.set(did, left);
      }
    },
  };
}
export type Plugins = ReturnType<typeof createPlugins>;
