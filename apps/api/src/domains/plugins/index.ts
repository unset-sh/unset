// Plugins: a package of one name and exact version, its UI and backend stored by hash, that Core runs for one member's
// installation of it. Each run gets a run token from Core (`RunGrant`): who the plugin acts for, which package, the
// operations granted when the run began, its call budget and the run's deadline. The runner presents it as the bearer
// credential of each call it makes to Core over HTTPS (server/plugin-calls.ts); plugin code never holds it, nor any
// session. The plugin reaches Core only through `call`, which answers an operation only for a live token that names it,
// after three more checks: the installation record (the authority) is enabled and holds the
// operation; OpenFGA's projection of it agrees; and the member may do it on the resource.
import type { OperationResult, RunOutcome } from "@unset-sh/plugin-sdk";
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

/** A SHA-256, lowercase hex: a package is named by its index's, and each of its files by its own. */
export const HASH = /^[0-9a-f]{64}$/;

/**
 * A plugin Core offers: its package (PLUGIN_PACKAGES), the manifest read from it, and the hashes of the backend and UI
 * files the manifest names, so the manifest and the code it describes are one artifact.
 */
export type CatalogEntry = {
  readonly package: string;
  readonly manifest: Manifest;
  readonly backend: string;
  readonly ui: string;
};
export type PluginCatalog = { list(): Promise<readonly CatalogEntry[]> };

const FILE = /^[a-z0-9-]+(\/[a-z0-9-]+)*\.(js|html|json)$/;

/**
 * A package's index, `{"files":{"<path>":"<sha256>"}}`, as the file paths and their hashes; null when it is not one.
 * deploy/services/plugin-store/publish.ts writes it.
 */
export const parsePackageIndex = (text: string): ReadonlyMap<string, string> | null => {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const files = typeof raw === "object" && raw !== null ? (raw as { files?: unknown }).files : undefined;
  if (typeof files !== "object" || files === null || Array.isArray(files)) return null;
  const entries = Object.entries(files);
  if (
    entries.length > 64 ||
    !entries.every(([path, hash]) => FILE.test(path) && typeof hash === "string" && HASH.test(hash))
  )
    return null;
  return new Map(entries as [string, string][]);
};

/** Where package files are stored (adapters/plugin-store), each by the SHA-256 of its bytes. */
export type PackageStore = {
  /** The file whose SHA-256 is `hash`, checked against it; null when missing, too large or not that content. */
  file(hash: string): Promise<string | null>;
};

/** Where plugins run (adapters/plugin-runner): never in the API's own process or with its credentials. */
export type PluginRunner = {
  /** How long a run may take; the runner stops it then. */
  readonly timeoutMs: number;
  /**
   * Runs `module`, the plugin's bundled backend, once; `plugin` names the package, whose runs share a process. `token`
   * goes with the run: the runner's credential for each call it makes to Core.
   */
  run(plugin: string, module: string, input: unknown, token: string): Promise<RunOutcome>;
};

/** Past a run's timeout, how long its token still answers: the runner client's own wait for a silent runner. */
export const RUN_GRACE_MS = 5_000;
/** Core calls one run may make; past it the token is revoked. */
export const MAX_CALLS = 50;

/** What a run token stands for. */
export type RunGrant = {
  readonly member: Did;
  readonly manifest: Manifest;
  readonly package: string;
  /** The operations granted when the run began; a grant added later is not in it, one revoked since still refuses. */
  readonly operations: readonly OperationName[];
  /** Epoch milliseconds. */
  readonly expires: number;
};
type Held = RunGrant & { calls: number };

/** Run tokens this process issued, each 256 random bits, kept only until its run ends or it expires. */
export function createRunTokens(now: () => number = Date.now) {
  // shortcut: held in this process, so only it answers a token; move to a shared store before the API has replicas.
  const grants = new Map<string, Held>();
  return {
    issue(grant: RunGrant): string {
      const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
      grants.set(token, { ...grant, calls: 0 });
      return token;
    },
    /** The grant for one more call under `token`; null once it is unknown, ended, expired or past MAX_CALLS. */
    spend(token: unknown): RunGrant | null {
      if (typeof token !== "string") return null;
      const grant = grants.get(token);
      if (grant === undefined) return null;
      grant.calls += 1;
      if (grant.expires > now() && grant.calls <= MAX_CALLS) return grant;
      grants.delete(token);
      return null;
    },
    revoke(token: string): void {
      grants.delete(token);
    },
  };
}
export type RunTokens = ReturnType<typeof createRunTokens>;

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

/** Answers one call a plugin makes, named by the run token presented with it. */
export type Broker = (token: unknown, operation: unknown, input: unknown) => Promise<OperationResult>;

/**
 * Answers each call by its run token: who the plugin acts for comes from the token alone. The record is read again on
 * every call.
 */
export const broker =
  (
    tokens: Pick<RunTokens, "spend">,
    authorizer: Authorizer,
    store: Pick<InstallationStore, "get">,
    core: CoreOperations,
  ): Broker =>
  async (token, operation, input) => {
    const grant = tokens.spend(token);
    if (grant === null) return { ok: false, error: "denied" };
    const { member, manifest } = grant;
    if (!isOperation(operation) || !manifest.operations.includes(operation)) return { ok: false, error: "undeclared" };
    if (!grant.operations.includes(operation)) return { ok: false, error: "denied" };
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
  readonly packages: PackageStore;
  readonly store: InstallationStore;
  readonly projection: InstallationProjection;
  readonly runner: PluginRunner;
  readonly authorizer: Authorizer;
  readonly core: CoreOperations;
  readonly now?: () => number;
};

export type { OperationResult, RunOutcome };

export type PluginListing = CatalogEntry & { readonly installation: InstallationState | null };
type Unknown = { readonly ok: false; readonly reason: "unknown" };

/** Runs one member may have going at once; past it a run answers `unavailable`. */
export const MAX_RUNS_PER_MEMBER = 2;

/** A member's plugins: what Core offers, what they installed, and running an installed one for them. */
export function createPlugins(ports: PluginPorts) {
  // shortcut: counted in this process only, so each API replica allows its own; move to a shared store with replicas.
  const running = new Map<Did, number>();
  const now = ports.now ?? Date.now;
  const tokens = createRunTokens(now);
  const answer = broker(tokens, ports.authorizer, ports.store, ports.core);
  const entry = async (name: string) => (await ports.catalog.list()).find((e) => e.manifest.name === name);
  const installed = async (did: Did, name: string) => {
    const found = await entry(name);
    if (found === undefined) return undefined;
    const state = await ports.store.get(did, name);
    return state?.enabled === true ? { ...found, state } : undefined;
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

    /** The plugin's UI page and its hash, for a member who has it enabled; null otherwise. */
    async ui(did: Did, name: string): Promise<{ readonly html: string; readonly hash: string } | null> {
      const found = await installed(did, name);
      const html = found === undefined ? null : await ports.packages.file(found.ui);
      return found === undefined || html === null ? null : { html, hash: found.ui };
    },

    /** One call a running plugin makes to Core, presented with its run's token (server/plugin-calls.ts). */
    call: answer,

    /** The plugin's answer, or null when the caller has no enabled installation of it. */
    async invoke(did: Did, name: string, input: unknown): Promise<RunOutcome | null> {
      const found = await installed(did, name);
      if (found === undefined) return null;
      const mine = running.get(did) ?? 0;
      if (mine >= MAX_RUNS_PER_MEMBER) return { ok: false, error: "unavailable" };
      running.set(did, mine + 1);
      let token: string | undefined;
      try {
        const module = await ports.packages.file(found.backend);
        if (module === null) return { ok: false, error: "unavailable" };
        token = tokens.issue({
          member: did,
          manifest: found.manifest,
          package: found.package,
          operations: found.state.operations.filter((op) => found.manifest.operations.includes(op)),
          expires: now() + ports.runner.timeoutMs + RUN_GRACE_MS,
        });
        return await ports.runner.run(found.package, module, input, token);
      } finally {
        // A call already past `spend` may still finish; it was checked in full, and none starts after this.
        if (token !== undefined) tokens.revoke(token);
        const left = (running.get(did) ?? 1) - 1;
        if (left === 0) running.delete(did);
        else running.set(did, left);
      }
    },
  };
}
export type Plugins = ReturnType<typeof createPlugins>;
