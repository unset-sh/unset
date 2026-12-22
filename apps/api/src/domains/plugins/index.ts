// Plugins: versioned packages (UI and backend stored by hash) that Core runs per member installation. Run tokens, the
// call checks and the install/remove ordering are described in docs/domains.md.
import {
  type EventName,
  grantOf,
  isOperation,
  LIMITS,
  type Manifest,
  type OperationName,
  parseInput,
  parseSettingValues,
  type Setting,
  type SettingValues,
  settingValues,
} from "@unset-sh/plugin-contract";
import type { OperationResult, RunOutcome } from "@unset-sh/plugin-sdk";
import { type Authorizer, type Decision, principalOf } from "../authz/index.ts";
import { type Did, parseDid } from "../identity/index.ts";

/**
 * What a member chose for one plugin. No record: not installed. `author` is the DID they consented to; absent on a
 * record from before it was kept, which counts as consented until the next install fills it.
 */
export type InstallationState = {
  readonly enabled: boolean;
  readonly operations: readonly OperationName[];
  readonly author?: string;
};

/** Whether the member consented to this manifest's author: a plugin whose author changed is off until they do again. */
const consented = (state: InstallationState, manifest: Manifest): boolean =>
  state.author === undefined || state.author === manifest.author;

/** A plugin as the member's data export shows it: its installation, if any, and the values it stored for them. */
export type HeldPlugin = {
  readonly name: string;
  readonly installed: InstallationState | null;
  readonly values: Readonly<Record<string, object>>;
};

/** The authority on installations (libs/postgres). */
export type InstallationStore = {
  list(did: Did): Promise<ReadonlyMap<string, InstallationState>>;
  get(did: Did, plugin: string): Promise<InstallationState | null>;
  save(did: Did, plugin: string, state: InstallationState): Promise<void>;
  remove(did: Did, plugin: string): Promise<void>;
  /** Enabled installations that hold `operation`, ordered by member then plugin, `limit` after `after`. */
  granting(
    operation: OperationName,
    after: { readonly did: Did; readonly plugin: string } | undefined,
    limit: number,
  ): Promise<readonly { readonly did: Did; readonly plugin: string }[]>;
};

/** OpenFGA's copy of an installation; `null` deletes it. Throws when it could not write. */
export type InstallationProjection = {
  project(did: Did, plugin: string, state: InstallationState | null): Promise<void>;
};

/** A SHA-256, lowercase hex: a package is named by its index's, and each of its files by its own. */
export const HASH = /^[0-9a-f]{64}$/;

/** A plugin Core offers: its package, its manifest, and the hashes of the backend and UI files the manifest names. */
export type CatalogEntry = {
  readonly package: string;
  readonly manifest: Manifest;
  readonly backend: string;
  readonly ui: string;
};
export type PluginCatalog = { list(): Promise<readonly CatalogEntry[]> };

const FILE = /^[a-z0-9-]+(\/[a-z0-9-]+)*\.(js|html|json)$/;

/**
 * A package's index, `{"files":{"<path>":"<sha256>"}}` (written by deploy/services/unset/plugin-store/publish.ts); null when
 * it is not one.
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

/** Where package files are stored (libs/plugin-store), each by the SHA-256 of its bytes. */
export type PackageStore = {
  /** The file whose SHA-256 is `hash`, checked against it; null when missing, too large or not that content. */
  file(hash: string): Promise<string | null>;
};

/** Where plugins run (libs/plugin-sandbox): never in the API's own process or with its credentials. */
export type PluginRunner = {
  /** How long a run may take; the runner stops it then. */
  readonly timeoutMs: number;
  /**
   * Runs the plugin's bundled `module` once; `plugin` names the package. `call` answers each call this run's plugin makes
   * to Core; `token` is an older runner's credential for the same calls, made on the plugin-call listener.
   */
  run(plugin: string, module: string, input: unknown, token: string, call: RunCall): Promise<RunOutcome>;
};

/** Answers one call a run's plugin makes to Core: the run it was made for decides whose it is. */
export type RunCall = (operation: unknown, input: unknown) => Promise<OperationResult>;

/** How long a run may take, in the API and the plugin worker alike. */
export const PLUGIN_RUN_TIMEOUT_MS = LIMITS.runMs;
/** Past a run's timeout, how long its token still answers: the runner client's own wait for a silent runner. */
export const RUN_GRACE_MS = 5_000;
/** Core calls one run may make; past it the token is revoked. */
export const MAX_CALLS = LIMITS.callsPerRun;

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

/**
 * Where run tokens (256 random bits) are kept until the run ends or expires (libs/valkey/plugin-runs.ts). Each
 * method throws when the store cannot answer.
 */
export type RunTokens = {
  issue(grant: RunGrant): Promise<string>;
  /** The grant for one more call under `token`; null once it is unknown, ended, expired or past MAX_CALLS. */
  spend(token: string): Promise<RunGrant | null>;
  revoke(token: string): Promise<void>;
};

/** Runs going at once per member (libs/valkey/plugin-runs.ts). Each method throws when the store cannot answer. */
export type RunSlots = {
  /** Takes one of the member's MAX_RUNS_PER_MEMBER places, or answers false when all are taken. */
  take(member: Did, ttlMs: number): Promise<boolean>;
  give(member: Did): Promise<void>;
};

/** A fresh run token: 256 random bits, base64url. */
export const newRunToken = (): string => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

/** Run tokens and places held in this process alone: for tests, and a Core with no Valkey. */
export function createLocalRuns(now: () => number = Date.now): {
  tokens: RunTokens;
  slots: RunSlots;
} {
  const grants = new Map<string, RunGrant & { calls: number }>();
  const running = new Map<Did, number>();
  return {
    tokens: {
      issue(grant) {
        const token = newRunToken();
        grants.set(token, { ...grant, calls: 0 });
        return Promise.resolve(token);
      },
      spend(token) {
        const grant = grants.get(token);
        if (grant === undefined) return Promise.resolve(null);
        grant.calls += 1;
        if (grant.expires > now() && grant.calls <= MAX_CALLS) return Promise.resolve(grant);
        grants.delete(token);
        return Promise.resolve(null);
      },
      revoke(token) {
        grants.delete(token);
        return Promise.resolve();
      },
    },
    slots: {
      take(member) {
        const mine = running.get(member) ?? 0;
        if (mine >= MAX_RUNS_PER_MEMBER) return Promise.resolve(false);
        running.set(member, mine + 1);
        return Promise.resolve(true);
      },
      give(member) {
        const left = (running.get(member) ?? 1) - 1;
        if (left <= 0) running.delete(member);
        else running.set(member, left);
        return Promise.resolve();
      },
    },
  };
}

/** What Core does for each operation once every check allows; the member is the installation's. */
export type CoreOperations = {
  /** As sh.unset.plugin.profile.read answers it; null when there is no profile Core can read at that DID. */
  readProfile(
    member: Did,
    profile: Did,
  ): Promise<{
    readonly did: Did;
    readonly displayName?: string;
    readonly handle?: string;
  } | null>;
  /**
   * As sh.unset.plugin.notify sends it: under the plugin's `title`, opening its page, unless NOTICES_PER_HOUR were
   * sent from it in the last hour; `no_inbox` when the member has no account here.
   */
  notify(
    member: Did,
    plugin: { readonly name: string; readonly title: string },
    notice: PluginNotice,
  ): Promise<"sent" | "rate_limited" | "no_inbox">;
  /**
   * As sh.unset.plugin.bookmark.add saves it: a record, or a place in the plugin's page, marked as the plugin's.
   * Throws when the member's space cannot be reached.
   */
  saveBookmark(
    member: Did,
    plugin: string,
    target: { readonly subject: string } | { readonly href: string },
  ): Promise<{ readonly key: string } | "invalid" | "full" | "rate_limited">;
  /** The bookmarks the plugin saved, newest first. Throws when the member's space cannot be reached. */
  listBookmarks(member: Did, plugin: string): Promise<readonly PluginBookmark[]>;
  /** Removes one the plugin saved; any other key is `not_found`. Throws when the member's space cannot be reached. */
  removeBookmark(member: Did, plugin: string, key: string): Promise<"removed" | "not_found">;
  /** Removes every place in the plugin's page the member keeps. Throws when the member's space cannot be reached. */
  clearBookmarkPlaces(member: Did, plugin: string): Promise<void>;
};

/** A bookmark a plugin saved, as sh.unset.plugin.bookmark.list shows it: exactly one of `subject` or `href`. */
export type PluginBookmark = {
  readonly key: string;
  readonly createdAt: string;
  readonly subject?: string;
  readonly href?: string;
};

/** A plugin's notice, as sh.unset.plugin.notify takes it. */
export type PluginNotice = {
  readonly text: string;
  readonly topic?: string | undefined;
  /** A place in the plugin's page, which opens with it as its location hash. */
  readonly href?: string | undefined;
  /** Replaces the member's earlier notice from this plugin with the same key. */
  readonly dedupeKey?: string | undefined;
};

/** Notices one plugin may send one member in an hour; past it, notify answers `rate_limited`. */
export const NOTICES_PER_HOUR = LIMITS.noticesPerHour;

/**
 * The values one plugin stored for one member (libs/plugin-data): one object, stored and replaced whole. Both throw
 * when the store cannot answer.
 */
export type PluginData = {
  /** `{}` when nothing is stored. */
  read(member: Did, plugin: string): Promise<Readonly<Record<string, object>>>;
  /** Replaces what was stored; `{}` removes it. */
  write(member: Did, plugin: string, values: Readonly<Record<string, object>>): Promise<void>;
};

/**
 * Where Core keeps the member's options for a plugin, among the plugin's own values. The storage operations' keys
 * cannot name it, so only Core writes it and the plugin reads it through sh.unset.plugin.settings.read.
 */
const SETTINGS_KEY = "$settings";

/** One plugin's values for one member together, as JSON: past it a write answers `too_large`. */
export const MAX_DATA_BYTES = LIMITS.storedBytes;

/** Runs `work` for one member's values of one plugin while no other run, in any API process, touches them. */
export type Serialize = <T>(key: string, work: () => Promise<T>) => Promise<T>;

/** One queue per key in this process: enough with one API process, and for tests. */
function localQueue(): Serialize {
  const queues = new Map<string, Promise<unknown>>();
  return <T>(id: string, work: () => Promise<T>): Promise<T> => {
    const next = (queues.get(id) ?? Promise.resolve()).then(work, work);
    // The work's own caller gets its failure; the queue only waits for it to settle.
    // ast-grep-ignore: no-silent-catch
    const settled = next.catch(() => {});
    queues.set(id, settled);
    void settled.then(() => {
      if (queues.get(id) === settled) queues.delete(id);
    });
    return next;
  };
}

/** Reads and writes each member's plugin values one at a time, so two runs' writes never lose one another. */
function serialized(data: PluginData, serialize: Serialize) {
  const queued = <T>(member: Did, plugin: string, work: () => Promise<T>): Promise<T> =>
    serialize(`${member}/${plugin}`, work);
  return {
    read: (member: Did, plugin: string, key: string) =>
      queued(member, plugin, async () => (await data.read(member, plugin))[key]),
    write: (member: Did, plugin: string, key: string, value: object) =>
      queued(member, plugin, async (): Promise<"ok" | "too_large"> => {
        const values = { ...(await data.read(member, plugin)), [key]: value };
        if (new TextEncoder().encode(JSON.stringify(values)).length > MAX_DATA_BYTES) return "too_large";
        await data.write(member, plugin, values);
        return "ok";
      }),
    clear: (member: Did, plugin: string) => queued(member, plugin, () => data.write(member, plugin, {})),
    all: (member: Did, plugin: string) => queued(member, plugin, () => data.read(member, plugin)),
  };
}

const both = (a: Decision, b: Decision): Decision =>
  a === "unavailable" || b === "unavailable" ? "unavailable" : a === "allow" && b === "allow" ? "allow" : "deny";

const refusal = (d: Exclude<Decision, "allow">): OperationResult => ({
  ok: false,
  error: d === "deny" ? "denied" : "unavailable",
});

/** Whether `owner` blocked `viewer`; true when the block cannot be read. */
export type BlockedBy = (owner: Did, viewer: Did) => Promise<boolean>;

/** Answers one call a plugin makes, named by the run token presented with it. */
export type Broker = (token: unknown, operation: unknown, input: unknown) => Promise<OperationResult>;

/**
 * Answers each call by its run token: who the plugin acts for comes from the token alone, and the record is read again
 * on every call.
 */
export const broker =
  (
    tokens: Pick<RunTokens, "spend">,
    authorizer: Authorizer,
    store: Pick<InstallationStore, "get">,
    core: CoreOperations,
    data: ReturnType<typeof serialized> | undefined,
    blockedBy: BlockedBy,
    log?: PluginPorts["log"],
  ): Broker =>
  async (token, operation, input) => {
    if (typeof token !== "string") return { ok: false, error: "denied" };
    const grant = await tokens.spend(token).catch((error: unknown) => void log?.logError(error));
    if (grant === undefined) return { ok: false, error: "unavailable" };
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
    if (state === null || !state.enabled || !consented(state, manifest) || !state.operations.includes(operation))
      return { ok: false, error: "denied" };
    const principal = { kind: "member", did: member } as const;
    const granted = authorizer.may(principal, grantOf(operation), {
      kind: "installation",
      id: `${member}/${manifest.name}`,
    });
    switch (operation) {
      case "sh.unset.plugin.event.hourly":
      case "sh.unset.plugin.event.daily":
      case "sh.unset.plugin.event.profileChanged":
        return { ok: false, error: "undeclared" };
      case "sh.unset.plugin.profile.read": {
        const params = parseInput(operation, input);
        const profile = params === null ? null : params.did === undefined ? member : parseDid(params.did);
        if (profile === null) return { ok: false, error: "invalid" };
        const reader = profile !== member && (await blockedBy(profile, member)) ? principalOf(null) : principal;
        const decision = both(
          await granted,
          await authorizer.may(reader, "read", {
            kind: "profile",
            id: profile,
          }),
        );
        if (decision !== "allow") return refusal(decision);
        const value = await core.readProfile(member, profile);
        return value === null ? { ok: false, error: "not_found" } : { ok: true, value };
      }
      case "sh.unset.plugin.storage.read": {
        const params = parseInput(operation, input);
        if (params === null) return { ok: false, error: "invalid" };
        const decision = await granted;
        if (decision !== "allow") return refusal(decision);
        if (data === undefined) return { ok: false, error: "unavailable" };
        const value = await data.read(member, manifest.name, params.key).catch(() => null);
        if (value === null) return { ok: false, error: "unavailable" };
        return {
          ok: true,
          value: value === undefined ? { key: params.key } : { key: params.key, value },
        };
      }
      case "sh.unset.plugin.settings.read": {
        if (parseInput(operation, input) === null) return { ok: false, error: "invalid" };
        const decision = await granted;
        if (decision !== "allow") return refusal(decision);
        if (data === undefined) return { ok: false, error: "unavailable" };
        const stored = await data.read(member, manifest.name, SETTINGS_KEY).then(
          (value) => ({ value }),
          () => null,
        );
        if (stored === null) return { ok: false, error: "unavailable" };
        return { ok: true, value: { values: settingValues(manifest.settings ?? [], stored.value) } };
      }
      case "sh.unset.plugin.storage.write": {
        const body = parseInput(operation, input);
        if (body === null) return { ok: false, error: "invalid" };
        const decision = await granted;
        if (decision !== "allow") return refusal(decision);
        if (data === undefined) return { ok: false, error: "unavailable" };
        const written = await data.write(member, manifest.name, body.key, body.value as object).catch(() => null);
        if (written === null) return { ok: false, error: "unavailable" };
        return written === "too_large" ? { ok: false, error: "too_large" } : { ok: true, value: undefined };
      }
      case "sh.unset.plugin.notify": {
        const body = parseInput(operation, input);
        if (body === null) return { ok: false, error: "invalid" };
        const decision = await granted;
        if (decision !== "allow") return refusal(decision);
        const sent = await core.notify(member, { name: manifest.name, title: manifest.title }, body).catch(() => null);
        if (sent === null) return { ok: false, error: "unavailable" };
        if (sent === "no_inbox") return { ok: false, error: "not_found" };
        return sent === "rate_limited" ? { ok: false, error: "rate_limited" } : { ok: true, value: undefined };
      }
      case "sh.unset.plugin.bookmark.add": {
        const body = parseInput(operation, input);
        if (body === null) return { ok: false, error: "invalid" };
        const decision = await granted;
        if (decision !== "allow") return refusal(decision);
        const target = body.subject === undefined ? { href: body.href as string } : { subject: body.subject };
        const saved = await core.saveBookmark(member, manifest.name, target).catch(() => null);
        if (saved === null) return { ok: false, error: "unavailable" };
        if (saved === "invalid") return { ok: false, error: "invalid" };
        if (saved === "full") return { ok: false, error: "too_large" };
        if (saved === "rate_limited") return { ok: false, error: "rate_limited" };
        return { ok: true, value: { key: saved.key } };
      }
      case "sh.unset.plugin.bookmark.list": {
        const params = parseInput(operation, input);
        if (params === null) return { ok: false, error: "invalid" };
        const decision = await granted;
        if (decision !== "allow") return refusal(decision);
        const all = await core.listBookmarks(member, manifest.name).catch(() => null);
        if (all === null) return { ok: false, error: "unavailable" };
        const from = Number(params.cursor ?? "0");
        const to = from + (params.limit ?? 50);
        return {
          ok: true,
          value: { bookmarks: all.slice(from, to), ...(to < all.length ? { cursor: String(to) } : {}) },
        };
      }
      case "sh.unset.plugin.bookmark.remove": {
        const body = parseInput(operation, input);
        if (body === null) return { ok: false, error: "invalid" };
        const decision = await granted;
        if (decision !== "allow") return refusal(decision);
        const removed = await core.removeBookmark(member, manifest.name, body.key).catch(() => null);
        if (removed === null) return { ok: false, error: "unavailable" };
        return removed === "not_found" ? { ok: false, error: "not_found" } : { ok: true, value: undefined };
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
  /** A member a profile's owner blocked reads that profile through a plugin as a visitor would. */
  readonly blockedBy: BlockedBy;
  /** Where plugins' values are kept; without it, storage calls answer `unavailable`. */
  readonly data?: PluginData;
  /** Keeps one member's values of one plugin to one writer at a time; this process's own queue when absent. */
  readonly serialize?: Serialize;
  /** Keeps one member's installs and removals of one plugin to one at a time; a removal takes `serialize` inside it. */
  readonly serializeInstall?: Serialize;
  /** Shared with the plugin worker when Valkey is configured; this process's own otherwise. */
  readonly runs?: { readonly tokens: RunTokens; readonly slots: RunSlots };
  readonly now?: () => number;
  /** Where a failure answered as `unavailable` is logged, by its kind only. */
  readonly log?: { readonly logError: (error: unknown) => void };
  /** Told when a failed install could not put the earlier record back. */
  readonly onRollbackFailed?: () => void;
  /** The author's handle, verified both ways (domains/identity); null when it does not verify or cannot be checked. */
  readonly handleOf?: (did: string) => Promise<string | null>;
};

export type { OperationResult, RunOutcome };

export type PluginListing = CatalogEntry & {
  readonly installation: InstallationState | null;
  /** The installation's consent was to another author: it runs nothing until the member installs it again. */
  readonly authorChanged: boolean;
  readonly authorHandle: string | null;
};
type Unknown = { readonly ok: false; readonly reason: "unknown" };

/** Runs one member may have going at once; past it a run answers `unavailable`. */
export const MAX_RUNS_PER_MEMBER = LIMITS.runsAtOnce;

/** A member's plugins: what Core offers, what they installed, and running an installed one for them. */
export function createPlugins(ports: PluginPorts) {
  const now = ports.now ?? Date.now;
  const { tokens, slots } = ports.runs ?? createLocalRuns(now);
  const serialize = ports.serialize ?? localQueue();
  const data = ports.data === undefined ? undefined : serialized(ports.data, serialize);
  const serializeInstall = ports.serializeInstall ?? localQueue();
  const oneChange = <T>(did: Did, name: string, work: () => Promise<T>) => serializeInstall(`${did}/${name}`, work);
  const answer = broker(tokens, ports.authorizer, ports.store, ports.core, data, ports.blockedBy, ports.log);
  const entry = async (name: string) => (await ports.catalog.list()).find((e) => e.manifest.name === name);
  const installed = async (did: Did, name: string) => {
    const found = await entry(name);
    if (found === undefined) return undefined;
    const state = await ports.store.get(did, name);
    return state?.enabled === true && consented(state, found.manifest) ? { ...found, state } : undefined;
  };
  const start = async (
    did: Did,
    found: CatalogEntry & { readonly state: InstallationState },
    input: unknown,
  ): Promise<RunOutcome> => {
    const deadline = ports.runner.timeoutMs + RUN_GRACE_MS;
    const placed = await slots.take(did, deadline).catch(() => null);
    if (placed !== true) return { ok: false, error: "unavailable" };
    let token: string | undefined;
    try {
      const module = await ports.packages.file(found.backend);
      if (module === null) return { ok: false, error: "unavailable" };
      token = await tokens.issue({
        member: did,
        manifest: found.manifest,
        package: found.package,
        operations: found.state.operations.filter((op) => found.manifest.operations.includes(op)),
        expires: now() + deadline,
      });
      const issued = token;
      const call: RunCall = (operation, sent) => answer(issued, operation, sent);
      return await ports.runner.run(found.package, module, input, issued, call);
    } catch (error) {
      ports.log?.logError(error);
      return { ok: false, error: "unavailable" };
    } finally {
      // A call already past `spend` may still finish; a token or place the store could not release expires with the
      // run.
      // ast-grep-ignore: no-silent-catch
      if (token !== undefined) await tokens.revoke(token).catch(() => {});
      // ast-grep-ignore: no-silent-catch
      await slots.give(did).catch(() => {});
    }
  };
  return {
    async list(did: Did): Promise<PluginListing[]> {
      const [catalog, mine] = await Promise.all([ports.catalog.list(), ports.store.list(did)]);
      const authors = [...new Set(catalog.map((e) => e.manifest.author))];
      const handles = new Map(
        await Promise.all(
          authors.map(async (author) => [author, (await ports.handleOf?.(author).catch(() => null)) ?? null] as const),
        ),
      );
      return catalog.map((e) => {
        const installation = mine.get(e.manifest.name) ?? null;
        return {
          ...e,
          installation,
          authorChanged: installation !== null && !consented(installation, e.manifest),
          authorHandle: handles.get(e.manifest.author) ?? null,
        };
      });
    },

    /**
     * Installs or changes the plugin with exactly these grants, consenting to `author`, the one the member was shown:
     * it is compared with the catalogue inside the lock, so a package swapped since is `author_changed`. The record is
     * written first, so a failed projection write never grants more than chosen; the earlier record is then put back,
     * so the sign-in sync never projects an install the member was told had failed. Installs and removals of one plugin
     * for one member run one at a time, so a rollback never undoes another tab's change.
     */
    async install(
      did: Did,
      name: string,
      operations: readonly OperationName[],
      author: string,
    ): Promise<{ ok: true } | Unknown | { ok: false; reason: "not_requested" | "author_changed" | "unavailable" }> {
      return oneChange(did, name, async () => {
        const found = await entry(name);
        if (found === undefined) return { ok: false, reason: "unknown" } as const;
        if (found.manifest.author !== author) return { ok: false, reason: "author_changed" } as const;
        if (!operations.every((op) => found.manifest.operations.includes(op)))
          return { ok: false, reason: "not_requested" } as const;
        const state = { enabled: true, operations: [...new Set(operations)], author };
        const previous = await ports.store.get(did, name);
        await ports.store.save(did, name, state);
        try {
          await ports.projection.project(did, name, state);
          return { ok: true } as const;
        } catch {
          try {
            await (previous === null ? ports.store.remove(did, name) : ports.store.save(did, name, previous));
            await ports.projection.project(did, name, previous);
          } catch {
            ports.onRollbackFailed?.();
          }
          return { ok: false, reason: "unavailable" } as const;
        }
      });
    },

    /**
     * Revokes the grants, deletes the plugin's stored values and the places in its page among the member's bookmarks,
     * then the record. Records it bookmarked stay the member's. A failing step leaves the plugin installed, so removing
     * again finishes the job.
     */
    async remove(did: Did, name: string): Promise<"removed" | "authorization_unavailable" | "data_unavailable"> {
      return oneChange(did, name, async () => {
        try {
          await ports.projection.project(did, name, null);
        } catch {
          return "authorization_unavailable";
        }
        if (data !== undefined) {
          try {
            await data.clear(did, name);
          } catch {
            return "data_unavailable";
          }
        }
        try {
          await ports.core.clearBookmarkPlaces(did, name);
        } catch {
          return "data_unavailable";
        }
        await ports.store.remove(did, name);
        return "removed";
      });
    },

    /**
     * Every plugin the member installed, with what it may do, and what any plugin stored for them, for their data
     * export. Throws when the store cannot answer.
     */
    async held(did: Did): Promise<readonly HeldPlugin[]> {
      const [catalog, mine] = await Promise.all([ports.catalog.list(), ports.store.list(did)]);
      const names = [...new Set([...mine.keys(), ...catalog.map((e) => e.manifest.name)])].toSorted();
      const held = await Promise.all(
        names.map(async (name): Promise<HeldPlugin | null> => {
          const values = data === undefined ? {} : await data.all(did, name);
          const installed = mine.get(name) ?? null;
          return installed === null && Object.keys(values).length === 0 ? null : { name, installed, values };
        }),
      );
      return held.filter((plugin) => plugin !== null);
    },

    /** Each plugin Core offers, by name, with its title. */
    async titles(): Promise<ReadonlyMap<string, string>> {
      return new Map((await ports.catalog.list()).map((e) => [e.manifest.name, e.manifest.title]));
    },

    /** Writes each of the member's installations to the authorizer again, so its tuples match what they chose. */
    async sync(did: Did): Promise<void> {
      const mine = await ports.store.list(did);
      await Promise.all([...mine].map(([name, state]) => ports.projection.project(did, name, state)));
    },

    /**
     * Deletes what every plugin stored for the member, as their account is erased. Throws when the store cannot answer;
     * repeating is harmless.
     */
    async forget(did: Did): Promise<void> {
      if (data === undefined) return;
      const [catalog, mine] = await Promise.all([ports.catalog.list(), ports.store.list(did)]);
      const names = new Set([...catalog.map((e) => e.manifest.name), ...mine.keys()]);
      await Promise.all([...names].map((name) => data.clear(did, name)));
    },

    /** The plugin's UI page and its hash, for a member who has it enabled; null otherwise. */
    async ui(did: Did, name: string): Promise<{ readonly html: string; readonly hash: string } | null> {
      const found = await installed(did, name);
      const html = found === undefined ? null : await ports.packages.file(found.ui);
      return found === undefined || html === null ? null : { html, hash: found.ui };
    },

    /**
     * The options the member set for an enabled plugin, each with its value; null when it is not installed and enabled,
     * `unavailable` when the values cannot be read. A plugin with no settings answers an empty list.
     */
    async settings(
      did: Did,
      name: string,
    ): Promise<{ readonly settings: readonly Setting[]; readonly values: SettingValues } | null | "unavailable"> {
      const found = await installed(did, name);
      if (found === undefined) return null;
      const { settings } = found.manifest;
      if (settings.length === 0) return { settings, values: {} };
      if (data === undefined) return "unavailable";
      const stored = await data.read(did, name, SETTINGS_KEY).then(
        (value) => ({ value }),
        () => null,
      );
      return stored === null ? "unavailable" : { settings, values: settingValues(settings, stored.value) };
    },

    /** Saves the options the member sent for an enabled plugin, each checked against its setting. */
    async saveSettings(
      did: Did,
      name: string,
      sent: unknown,
    ): Promise<"saved" | "not_found" | { readonly refused: string } | "too_large" | "unavailable"> {
      const found = await installed(did, name);
      if (found === undefined || found.manifest.settings.length === 0) return "not_found";
      const parsed = parseSettingValues(found.manifest.settings, sent);
      if (!parsed.ok) return { refused: parsed.refused };
      if (data === undefined) return "unavailable";
      const written = await data.write(did, name, SETTINGS_KEY, parsed.values).catch(() => null);
      if (written === null) return "unavailable";
      return written === "too_large" ? "too_large" : "saved";
    },

    /** One call a running plugin makes to Core, presented with its run's token (server/plugin-calls.ts). */
    call: answer,

    /** The plugin's answer, or null when the caller has no enabled installation of it. */
    async invoke(did: Did, name: string, input: unknown): Promise<RunOutcome | null> {
      const found = await installed(did, name);
      return found === undefined ? null : await start(did, found, input);
    },

    /**
     * Runs the plugin for an event Core raised (the plugin worker); null when the member did not grant it or it is no
     * longer enabled.
     */
    async runEvent(did: Did, name: string, event: EventName, input: unknown): Promise<RunOutcome | null> {
      const found = await installed(did, name);
      if (found === undefined || !found.manifest.operations.includes(event) || !found.state.operations.includes(event))
        return null;
      const decision = await ports.authorizer.may({ kind: "member", did }, grantOf(event), {
        kind: "installation",
        id: `${did}/${name}`,
      });
      if (decision === "deny") return null;
      if (decision === "unavailable") return { ok: false, error: "unavailable" };
      return await start(did, found, input);
    },
  };
}
export type Plugins = ReturnType<typeof createPlugins>;
