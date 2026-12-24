// Plugins: versioned packages (UI and backend stored by hash) that Core runs per member installation. Run tokens, the
// call checks and the install/remove ordering are described in docs/domains.md.
import {
  type EventName,
  grantOf,
  isOperation,
  isOutput,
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
import { type Authorizer, type Decision, principalOf } from "../../shared/authz/index.ts";
import type { SpaceValues } from "./space-values.ts";
import { type AccountUser, type Did, parseDid } from "../../shared/identity/index.ts";

/**
 * What a member chose for one plugin. No record: not installed. `author` is the DID they consented to; absent on a
 * record from before it was kept, which is nobody's: the plugin is off until the member accepts its author.
 */
export type InstallationState = {
  readonly enabled: boolean;
  readonly operations: readonly OperationName[];
  readonly author?: string;
  /** The consent lapsed (consents.ts, or a restored database): off, whatever `enabled` says, until the member accepts it again. */
  readonly askAgain?: true;
};

/**
 * An installation as read now. `version` changes with every save, and with a removal and a new install, so a run can
 * tell that its permission was taken back even when it was given again since.
 */
export type HeldInstallation = InstallationState & { readonly version: string };

/**
 * Whether the member's consent is to this plugin: one whose author changed, or whose consent lapsed, is off until they
 * accept it again. New package bytes by the same author, asking for the same, need no new consent: Core approved them by
 * their hash. This and `widens` are the only places that decide when consent is asked for.
 */
const consented = (state: InstallationState, manifest: Manifest): boolean =>
  state.author === manifest.author && state.askAgain !== true;

/** A plugin as the member's data export shows it: its installation, if any, and the values it stored for them. */
export type HeldPlugin = {
  readonly name: string;
  readonly installed: InstallationState | null;
  readonly values: Readonly<Record<string, object>>;
};

/** The authority on installations (libs/postgres). */
export type InstallationStore = {
  list(did: Did): Promise<ReadonlyMap<string, HeldInstallation>>;
  get(did: Did, plugin: string): Promise<HeldInstallation | null>;
  /**
   * Writes the installation when it still has the version `since`, or, for null, when there is none, and answers its new
   * version. Null, and nothing written, when it changed since that was read: read it again and decide again. Throws once
   * the account of `who` is being deleted or is another user's.
   */
  save(who: AccountUser, plugin: string, state: InstallationState, since: string | null): Promise<string | null>;
  /** With `version`, only the installation that has it. */
  remove(did: Did, plugin: string, version?: string): Promise<void>;
};

/** Every installation a member holds, each with its version, as one read; none once the member's erasure began. */
export type HeldInstallations = { held(did: Did): Promise<ReadonlyMap<string, HeldInstallation>> };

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

/** A plugin Core approved; `operations` is what it asks for, null when its package cannot be read. */
export type ApprovedPlugin = {
  readonly author: string;
  readonly name: string;
  readonly operations: readonly OperationName[] | null;
};
/** Every approved plugin, offered or not; null while it cannot be told whether one is missing. */
export type Approvals = () => Promise<readonly ApprovedPlugin[] | null>;

/**
 * How one package of a plugin stands for everyone: whether it is off, because the plugin is switched off or another
 * package is the approved one, and which change made it so (0: none). A run, its result and a queued event belong to the
 * change they began under; off and on again is another one.
 */
export type SwitchState = { readonly off: boolean; readonly change: number };
/** Reads how `approved`, one package of an author's plugin, stands now (libs/postgres/plugin-switch.ts). Throws when it cannot. */
export type PluginSwitch = { read(author: string, plugin: string, approved: string): Promise<SwitchState> };

/** What a plugin offers now, by the package and the switch's last change: an event raised for another is not run. */
const releaseOf = (entry: Pick<CatalogEntry, "package">, change: number): string => `${entry.package}.${change}`;

/** What a member opened, as its page names it when it runs the plugin: their installation and what the plugin offered then. */
const openedAs = ({ version }: HeldInstallation, release: string): string => `${version}/${release}`;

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
   * to Core, for `member`, whose runs share a limit on calls at once. Once `signal` aborts the run is stopped and answers
   * `unavailable`.
   */
  run(
    plugin: string,
    module: string,
    input: unknown,
    call: RunCall,
    signal: AbortSignal | undefined,
    member: Did,
  ): Promise<RunOutcome>;
};

/**
 * Answers one call a run's plugin makes to Core: the run it was made for decides whose it is. Once `late` aborts the
 * plugin has its answer, so a write not begun by then is not made.
 */
export type RunCall = (operation: unknown, input: unknown, late?: AbortSignal) => Promise<OperationResult>;

/** How long a run may take, a member's own or an event's. */
export const PLUGIN_RUN_TIMEOUT_MS = LIMITS.runMs;
/** Past a run's timeout, how long its calls are still answered: the runner client's own wait for a silent runner. */
export const RUN_GRACE_MS = 5_000;
/** Core calls one run may make; past it every call is denied. */
export const MAX_CALLS = LIMITS.callsPerRun;

/** A run in this process, from its start until the runner answers: whom its calls act for, and until when. */
type Run = {
  readonly member: Did;
  readonly manifest: Manifest;
  /** The operations granted when the run began; a grant added later is not in it, one revoked since still refuses. */
  readonly operations: readonly OperationName[];
  /** The installation it began under: once that was changed, removed or installed again, every call is refused. */
  readonly version: string;
  /** The package it runs. */
  readonly package: string;
  /** The change of the plugin's switch it began under: once another was made, every call is refused. */
  readonly change: number;
  /** Ends the run at the runner: its plugin was switched off. */
  readonly stop: () => void;
  /** Epoch milliseconds. */
  readonly expires: number;
  /** The event it was started for, by name and time; absent for a member's own run. */
  readonly event?: string;
  /** What it was started for: the event, the same each time Core runs it again, or this run alone. */
  readonly cause: RunCause;
  /** How many times it asked to send a notice. */
  notices: number;
  calls: number;
  ended: boolean;
};

/** Runs going at once per member (libs/valkey/plugin-run-slots.ts). Each method throws when the store cannot answer. */
export type RunSlots = {
  /** Takes one of the member's MAX_RUNS_PER_MEMBER places for `ttlMs` at most; its lease, or null when all are taken. */
  take(member: Did, ttlMs: number): Promise<string | null>;
  /** Frees the place `lease` holds, and no other. */
  give(member: Did, lease: string): Promise<void>;
};

/** Running places held in this process alone: for tests, and a Core with no Valkey. */
export function createLocalSlots(): RunSlots {
  const running = new Map<Did, Set<string>>();
  return {
    take(member) {
      const mine = running.get(member) ?? new Set();
      if (mine.size >= MAX_RUNS_PER_MEMBER) return Promise.resolve(null);
      const lease = crypto.randomUUID();
      running.set(member, mine.add(lease));
      return Promise.resolve(lease);
    },
    give(member, lease) {
      const mine = running.get(member);
      mine?.delete(lease);
      if (mine?.size === 0) running.delete(member);
      return Promise.resolve();
    },
  };
}

/**
 * Whether a plugin's write may still be made, asked once its turn has come and right before it: the permission may have
 * been taken back and the run may have ended while it waited. Throws when that cannot be read.
 */
export type StillAllowed = () => Promise<boolean>;

/** The installation a run began under, for a write that checks it in its own transaction. */
export type RunPermission = { readonly allowed: StillAllowed; readonly version: string };

/**
 * A notice's run. `once` names the notice within the event the run is for: Core may run an event again, and the notice
 * is then kept once. Absent for a member's own run.
 */
export type NoticeRun = RunPermission & { readonly once?: string };

/** What a run was started for, and when that was, in epoch milliseconds. */
export type RunCause = { readonly id: string; readonly at: number };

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
    run: NoticeRun,
  ): Promise<"sent" | "rate_limited" | "no_inbox" | "denied">;
  /**
   * As sh.unset.plugin.bookmark.add saves it. `unavailable` when it cannot be counted or the member's space cannot be
   * reached; whether the member had saved it already is not said, here or in the answer. Asked again for the same
   * `cause` and address, also after an answer that was lost, it is one bookmark.
   */
  saveBookmark(
    member: Did,
    plugin: string,
    subject: string,
    cause: RunCause,
    allowed: StillAllowed,
  ): Promise<"saved" | "invalid" | "full" | "rate_limited" | "denied" | "unavailable">;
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

/** What one plugin stored for one member, and which copy of it was read: null when nothing is stored. */
export type StoredValues = { readonly values: Readonly<Record<string, object>>; readonly version: string | null };

/**
 * The values one plugin stored for one member (libs/plugin-data): one object, stored and replaced whole. Each throws
 * when the store cannot answer.
 */
export type PluginData = {
  read(member: Did, plugin: string): Promise<StoredValues>;
  /**
   * Stores no values yet where nothing is stored, and answers the version `write` replaces; throws when something is.
   * One already sent may still arrive after the values were removed.
   */
  create(member: Did, plugin: string): Promise<string>;
  /**
   * Replaces the copy that was read as `version`; throws when it is no longer the one stored. A write already sent
   * therefore changes nothing once the values were removed, however late it arrives.
   */
  write(member: Did, plugin: string, values: Readonly<Record<string, object>>, version: string): Promise<void>;
  /** Which copy is stored now, null for none; also of an object that holds no values. */
  version(member: Did, plugin: string): Promise<string | null>;
  /** Deletes the copy `version` and no other; false when it is not the one stored. */
  remove(member: Did, plugin: string, version: string): Promise<boolean>;
};

/**
 * Where Core keeps the member's options for a plugin, among the plugin's own values. The storage operations' keys
 * cannot name it, so only Core writes it and the plugin reads it through sh.unset.plugin.settings.read.
 */
export const SETTINGS_KEY = "$settings";

/** One plugin's values for one member together, as JSON: past it a write answers `too_large`. */
export const MAX_DATA_BYTES = LIMITS.storedBytes;

/** Runs `work` for one member's values of one plugin while no other run, in any API process, touches them. */
export type Serialize = <T>(key: string, work: () => Promise<T>) => Promise<T>;

/** One queue per key in this process: enough with one API process, and for tests. */
export function localQueue(): Serialize {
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

/**
 * Keeps changes of one installation to one at a time. The work may wait for the member's data server, so its turn can be
 * lost or run out: `stillHeld` is asked before each step that others should not see come late.
 */
export type OneChange = <T>(key: string, work: (stillHeld: () => Promise<boolean>) => Promise<T>) => Promise<T>;

const inThisProcess = (): OneChange => {
  const queue = localQueue();
  return (key, work) => queue(key, () => work(() => Promise.resolve(true)));
};

/** A plugin as it is known everywhere: its author's DID and its name. */
export type PluginId = { readonly author: string; readonly name: string };

/** Where a plugin's values are read and written as it runs. Each throws when the values cannot be reached. */
export type ValueStore = {
  readonly read: (member: Did, plugin: PluginId, key: string) => Promise<object | undefined>;
  /** Stores one value once `allowed` still says so, right before it is sent. */
  readonly write: (
    member: Did,
    plugin: PluginId,
    key: string,
    value: object,
    allowed: StillAllowed,
  ) => Promise<"ok" | "too_large" | "denied" | "rate_limited">;
};

/** The values kept by unset, by the plugin's name alone: a removal deletes them, and so does another author's plugin. */
const keptByName = (held: ReturnType<typeof serialized>): ValueStore => ({
  read: (member, { name }, key) => held.read(member, name, key),
  write: (member, { name }, key, value, allowed) => held.write(member, name, key, value, allowed),
});

/** How often `clear` starts again when what it read was replaced. */
const CLEAR_TRIES = 3;

/** Reads and writes each member's plugin values one at a time, so two runs' writes never lose one another. */
export function serialized(data: PluginData, serialize: Serialize) {
  const queued = <T>(member: Did, plugin: string, work: () => Promise<T>): Promise<T> =>
    serialize(`${member}/${plugin}`, work);
  return {
    read: (member: Did, plugin: string, key: string) =>
      queued(member, plugin, async () => {
        const { values } = await data.read(member, plugin);
        return Object.hasOwn(values, key) ? values[key] : undefined;
      }),
    write: (member: Did, plugin: string, key: string, value: object, allowed: StillAllowed) =>
      queued(member, plugin, async (): Promise<"ok" | "too_large" | "denied"> => {
        const held = await data.read(member, plugin);
        const values = { ...held.values, [key]: value };
        if (new TextEncoder().encode(JSON.stringify(values)).length > MAX_DATA_BYTES) return "too_large";
        // Asked inside the turn a removal's `clear` also takes, so one of the two always sees the other.
        if (!(await allowed())) return "denied";
        const version = held.version ?? (await data.create(member, plugin));
        // The turn is lost with its connection, and a removal may have finished before the empty object arrived. From
        // here on a removal deletes that object, and the store then refuses the values.
        if (held.version === null && !(await allowed())) return "denied";
        await data.write(member, plugin, values, version);
        return "ok";
      }),
    /**
     * Deletes what is stored while `allowed`. The turn can be lost with its connection, and new values stored since. So
     * it asks after it read which copy is there and deletes only that one. Throws when `allowed` says no, or when
     * others kept storing.
     */
    clear: (member: Did, plugin: string, allowed: StillAllowed) =>
      queued(member, plugin, async () => {
        for (let tries = 0; tries < CLEAR_TRIES; tries += 1) {
          const version = await data.version(member, plugin);
          if (version === null) return;
          if (!(await allowed())) throw new Error("plugin data: no longer to be deleted");
          if (await data.remove(member, plugin, version)) return;
        }
        throw new Error("plugin data: stored again each time");
      }),
    all: (member: Did, plugin: string) => queued(member, plugin, async () => (await data.read(member, plugin)).values),
  };
}

const both = (a: Decision, b: Decision): Decision =>
  a === "unavailable" || b === "unavailable" ? "unavailable" : a === "allow" && b === "allow" ? "allow" : "deny";

const refusal = (d: Exclude<Decision, "allow">): OperationResult => ({
  ok: false,
  error: d === "deny" ? "denied" : "unavailable",
});

/** What a plugin needs to store values. */
const STORE = "sh.unset.plugin.storage.write" satisfies OperationName;

/** Whether installing with these grants gives the plugin more than `held`: turned on, a new grant or a new author. */
const widens = (held: InstallationState | null, operations: readonly OperationName[], author: string): boolean =>
  !held?.enabled ||
  held.askAgain === true ||
  held.author !== author ||
  operations.some((operation) => !held.operations.includes(operation));

/** Whether `owner` blocked `viewer`; true when the block cannot be read. */
export type BlockedBy = (owner: Did, viewer: Did) => Promise<boolean>;

/**
 * Answers each call of a run. Who the plugin acts for comes from the run alone, and the record and the authorizer are
 * asked again on every call.
 */
export const broker =
  (
    authorizer: Authorizer,
    store: Pick<InstallationStore, "get">,
    switches: PluginSwitch,
    core: CoreOperations,
    values: ValueStore,
    blockedBy: BlockedBy,
    mayOpen: PluginPorts["mayOpen"],
    now: () => number,
  ) =>
  async (run: Run, operation: unknown, input: unknown, late?: AbortSignal): Promise<OperationResult> => {
    const over = () => run.ended || run.expires <= now() || late?.aborted === true;
    if (over()) return { ok: false, error: "denied" };
    run.calls += 1;
    if (run.calls > MAX_CALLS) return { ok: false, error: "denied" };
    const { member, manifest } = run;
    if (!isOperation(operation) || !manifest.operations.includes(operation)) return { ok: false, error: "undeclared" };
    if (!run.operations.includes(operation)) return { ok: false, error: "denied" };
    const recorded = async (): Promise<Decision> => {
      const [state, standing] = await Promise.all([
        store.get(member, manifest.name),
        switches.read(manifest.author, manifest.name, run.package),
      ]);
      if (standing.off || standing.change !== run.change) {
        run.stop();
        return "deny";
      }
      return state?.enabled === true &&
        state.version === run.version &&
        consented(state, manifest) &&
        state.operations.includes(operation)
        ? "allow"
        : "deny";
    };
    const record = await recorded().catch((): Decision => "unavailable");
    if (record !== "allow") return refusal(record);
    const principal = { kind: "member", did: member } as const;
    // Read last, so a run that ended while the checks were made changes nothing.
    const projected = async (): Promise<Decision> => {
      const installation = { kind: "installation", id: `${member}/${manifest.name}` } as const;
      const decision = await authorizer.may(principal, grantOf(operation), installation);
      return over() ? "deny" : decision;
    };
    const granted = projected();
    const allowed: StillAllowed = async () => {
      const decision = both(await recorded(), await projected());
      if (decision === "unavailable") throw new Error("plugin permission not read");
      return decision === "allow";
    };
    // What was read, if the plugin still may have it: a read can wait for its turn or for another server.
    const handOver = async (value: unknown): Promise<OperationResult> => {
      const decision = await allowed().then(
        (yes): Decision => (yes ? "allow" : "deny"),
        (): Decision => "unavailable",
      );
      return decision === "allow" ? { ok: true, value } : refusal(decision);
    };
    switch (operation) {
      case "sh.unset.plugin.event.profileChanged":
        return { ok: false, error: "undeclared" };
      case "sh.unset.plugin.profile.read": {
        const params = parseInput(operation, input);
        const profile = params === null ? null : params.did === undefined ? member : parseDid(params.did);
        if (profile === null) return { ok: false, error: "invalid" };
        const reader = profile !== member && (await blockedBy(profile, member)) ? principalOf(null) : principal;
        const readable = both(
          profile === member ? "allow" : await mayOpen(profile),
          await authorizer.may(reader, "read", {
            kind: "profile",
            id: profile,
          }),
        );
        const decision = both(await granted, readable);
        if (decision !== "allow") return refusal(decision);
        const value = await core.readProfile(member, profile);
        return value === null ? { ok: false, error: "not_found" } : await handOver(value);
      }
      case "sh.unset.plugin.storage.read": {
        const params = parseInput(operation, input);
        if (params === null) return { ok: false, error: "invalid" };
        const decision = await granted;
        if (decision !== "allow") return refusal(decision);
        const value = await values.read(member, manifest, params.key).catch(() => null);
        if (value === null) return { ok: false, error: "unavailable" };
        return await handOver(value === undefined ? { key: params.key } : { key: params.key, value });
      }
      case "sh.unset.plugin.settings.read": {
        if (parseInput(operation, input) === null) return { ok: false, error: "invalid" };
        const decision = await granted;
        if (decision !== "allow") return refusal(decision);
        const stored = await values.read(member, manifest, SETTINGS_KEY).then(
          (value) => ({ value }),
          () => null,
        );
        if (stored === null) return { ok: false, error: "unavailable" };
        return await handOver({ values: settingValues(manifest.settings ?? [], stored.value) });
      }
      case "sh.unset.plugin.storage.write": {
        const body = parseInput(operation, input);
        if (body === null) return { ok: false, error: "invalid" };
        const decision = await granted;
        if (decision !== "allow") return refusal(decision);
        const written = await values.write(member, manifest, body.key, body.value as object, allowed).catch(() => null);
        if (written === null) return { ok: false, error: "unavailable" };
        return written === "ok" ? { ok: true, value: {} } : { ok: false, error: written };
      }
      case "sh.unset.plugin.notify": {
        const body = parseInput(operation, input);
        if (body === null) return { ok: false, error: "invalid" };
        const decision = await granted;
        if (decision !== "allow") return refusal(decision);
        const from = { name: manifest.name, title: manifest.title };
        // By its place among the run's notices: the text may differ when the event is run again.
        run.notices += 1;
        const once = run.event === undefined ? {} : { once: `${run.event}/${run.notices}` };
        const sent = await core
          .notify(member, from, body, { allowed, version: run.version, ...once })
          .catch(() => null);
        if (sent === null) return { ok: false, error: "unavailable" };
        if (sent === "no_inbox") return { ok: false, error: "not_found" };
        return sent === "sent" ? { ok: true, value: {} } : { ok: false, error: sent };
      }
      case "sh.unset.plugin.bookmark.add": {
        const body = parseInput(operation, input);
        if (body === null) return { ok: false, error: "invalid" };
        const decision = await granted;
        if (decision !== "allow") return refusal(decision);
        const saved = await core
          .saveBookmark(member, manifest.name, body.subject, run.cause, allowed)
          .catch(() => "unavailable" as const);
        if (saved === "full") return { ok: false, error: "too_large" };
        return saved === "saved" ? { ok: true, value: {} } : { ok: false, error: saved };
      }
    }
  };

/** Core made an answer its operation's lexicon does not allow, so the plugin is not given it. */
class AnswerOutsideLexicon extends Error {
  override readonly name = "AnswerOutsideLexicon";
}

export type PluginPorts = {
  readonly catalog: PluginCatalog;
  readonly packages: PackageStore;
  readonly store: InstallationStore;
  readonly switches: PluginSwitch;
  readonly runner: PluginRunner;
  /** OWN_PLACE_WAIT_MS unless a test shortens it. */
  readonly ownPlaceWaitMs?: number;
  readonly authorizer: Authorizer;
  readonly core: CoreOperations;
  /** A member a profile's owner blocked reads that profile through a plugin as a visitor would. */
  readonly blockedBy: BlockedBy;
  /** Whether a profile may be shown to anyone but its owner at all (shared/authz/public-page.ts). */
  readonly mayOpen: (owner: Did) => Promise<Decision>;
  /** Where plugins' values are kept, unless `inSpaces` is there. */
  readonly data: PluginData;
  /** Keeps values in the member's own data server instead, where they outlive a removal (space-values.ts). */
  readonly inSpaces?: Pick<SpaceValues, "store" | "state" | "delete" | "endWrites"> | undefined;
  /** Keeps one member's values of one plugin to one writer at a time; this process's own queue when absent. */
  readonly serialize?: Serialize;
  /** Keeps one member's installs and removals of one plugin to one at a time; a removal takes `serialize` inside it. */
  readonly serializeInstall?: OneChange;
  /** Shared by every API process when Valkey is configured; this process's own otherwise. */
  readonly slots?: RunSlots;
  readonly now?: () => number;
  /** Where a failure answered as `unavailable` is logged, by its kind only. */
  readonly log?: { readonly logError: (error: unknown) => void };
  /** The author's handle, verified both ways (shared/identity); null when it does not verify or cannot be checked. */
  readonly handleOf?: (did: string) => Promise<string | null>;
};

export type { OperationResult, RunOutcome };

export type PluginListing = CatalogEntry & {
  readonly installation: InstallationState | null;
  /** What `invoke` is asked with from a page showing this `ui`; null when it is not installed. */
  readonly opened: string | null;
  /** The installation's consent was to another author: it runs nothing until the member installs it again. */
  readonly authorChanged: boolean;
  /** Switched off for everyone: it runs nothing and cannot be added, but can be removed. */
  readonly switchedOff: boolean;
  readonly authorHandle: string | null;
};
export type InstallResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason:
        | "unknown"
        | "not_requested"
        | "author_changed"
        | "removal_unfinished"
        | "switched_off"
        | "unconfirmed"
        | "values_kept"
        | "unavailable";
    };
/**
 * A plugin the member installed that Core offers no longer, by the author they consented to, if one was recorded. Not
 * `enabled`: a removal of it did not finish.
 */
export type WithdrawnPlugin = { readonly name: string; readonly author?: string; readonly enabled: boolean };
/** What Core offers a member and what they installed besides, from one read of each: a plugin is in one of them. */
/** What the member chose when they were asked while adding a plugin. */
export type InstallChoices = {
  /** What to do with what this author's plugin stored in their data server before. */
  readonly kept?: "use" | "delete" | undefined;
  /** To add a plugin whose removal did not finish. */
  readonly again?: boolean | undefined;
};

export type MemberPlugins = {
  readonly offered: readonly PluginListing[];
  readonly withdrawn: readonly WithdrawnPlugin[];
};

/**
 * Runs one member may have going at once: fewer than the runner has places for one plugin (MAX_PER_PLUGIN), so nobody
 * alone keeps a plugin from the others. One more from a page waits OWN_PLACE_WAIT_MS for its turn, then answers
 * `unavailable`; an event's is `busy` at once, and its job asks again.
 */
export const MAX_RUNS_PER_MEMBER = LIMITS.runsAtOnce;
/** How long a run from a page waits for the member's other one to end, as when an event's run and their own meet. */
export const OWN_PLACE_WAIT_MS = 3_000;
/** How often it asks meanwhile. */
const OWN_PLACE_ASK_MS = 100;

/** What an installation starts with: nothing, or what its author's plugin stored before and the member lets it have. */
async function settleKept(
  inSpaces: Pick<SpaceValues, "state" | "delete">,
  who: AccountUser,
  plugin: PluginId,
  kept: "use" | "delete" | undefined,
  stillHeld: () => Promise<boolean>,
): Promise<"settled" | "values_kept" | "unavailable"> {
  const state = await inSpaces.state(who.did, plugin);
  // The member asked for the deletion and it goes on where Settings lists it; nothing is written there until it is done.
  if (state === "deleting") return "unavailable";
  if (state === "none" || kept === "use") return "settled";
  if (kept === undefined) return "values_kept";
  await inSpaces.delete(who, `${plugin.name}:${plugin.author}`, stillHeld);
  return "settled";
}

/** How often a change starts over because the installation changed since it was read, before it is given up. */
const CHANGE_TRIES = 3;

/** What an installation was before it was switched off, and its version since. */
type SwitchedOff = { readonly was: InstallationState; readonly version: string };

/** Switches an installation off, before anything else of its removal; null when there is none. */
async function switchOff(store: InstallationStore, who: AccountUser, name: string): Promise<SwitchedOff | null> {
  for (let attempt = 0; attempt < CHANGE_TRIES; attempt += 1) {
    const installation = await store.get(who.did, name);
    if (installation === null) return null;
    const version = await store.save(who, name, { ...installation, enabled: false }, installation.version);
    if (version !== null) return { was: installation, version };
  }
  throw new Error("plugin installation: changed at every try");
}

/** Those of the installations `mine` whose plugin is not in `offered`, by name. */
function notOffered(mine: ReadonlyMap<string, InstallationState>, offered: ReadonlySet<string>): WithdrawnPlugin[] {
  return [...mine]
    .filter(([name]) => !offered.has(name))
    .map(([name, { author, enabled }]) => ({ name, ...(author === undefined ? {} : { author }), enabled }))
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

/** What an API without a plugin runner still answers about a member's own installations. */
export function createPluginsWhenOff(ports: Pick<PluginPorts, "store">) {
  return {
    /** Nothing is offered, so every installation is withdrawn. */
    list: async (did: Did): Promise<MemberPlugins> => ({
      offered: [],
      withdrawn: notOffered(await ports.store.list(did), new Set()),
    }),
    /**
     * The part of a removal it can do: the installation is switched off, so it runs nothing once plugins are on again.
     * What the plugin stored is out of its reach, so the installation stays for the removal that finishes. False when
     * there is none.
     */
    switchOff: async (who: AccountUser, name: string): Promise<boolean> =>
      (await switchOff(ports.store, who, name)) !== null,
  };
}
export type PluginsWhenOff = ReturnType<typeof createPluginsWhenOff>;

/** A member's plugins: what Core offers, what they installed, and running an installed one for them. */
export function createPlugins(ports: PluginPorts) {
  const now = ports.now ?? Date.now;
  const slots = ports.slots ?? createLocalSlots();
  const serialize = ports.serialize ?? localQueue();
  const data = serialized(ports.data, serialize);
  const { inSpaces } = ports;
  const values = inSpaces?.store ?? keptByName(data);
  const serializeInstall = ports.serializeInstall ?? inThisProcess();
  const oneChange = <T>(did: Did, name: string, work: (stillHeld: () => Promise<boolean>) => Promise<T>) =>
    serializeInstall(`${did}/${name}`, work);
  const answer = broker(
    ports.authorizer,
    ports.store,
    ports.switches,
    ports.core,
    values,
    ports.blockedBy,
    ports.mayOpen,
    now,
  );
  const entry = async (name: string) => (await ports.catalog.list()).find((e) => e.manifest.name === name);
  const installed = async (did: Did, name: string) => {
    const found = await entry(name);
    if (found === undefined) return undefined;
    const [state, { off, change }] = await Promise.all([
      ports.store.get(did, name),
      ports.switches.read(found.manifest.author, name, found.package),
    ]);
    return !off && state?.enabled === true && consented(state, found.manifest)
      ? { ...found, state, change }
      : undefined;
  };
  /** Whether a release this copy does not offer is still the approved one, for an installation that still stands. */
  const offeredElsewhere = async (raised: {
    readonly did: Did;
    readonly plugin: string;
    readonly version: string;
    readonly release: string;
  }): Promise<boolean> => {
    const { did, plugin, version, release } = raised;
    const [id = ""] = release.split(".");
    if ((await entry(plugin))?.package === id) return false;
    const held = await ports.store.get(did, plugin);
    if (held?.enabled !== true || held.version !== version || held.author === undefined) return false;
    const { off, change } = await ports.switches.read(held.author, plugin, id);
    return !off && releaseOf({ package: id }, change) === release;
  };

  type Startable = CatalogEntry & { readonly state: HeldInstallation; readonly change: number };
  /** Whether the installation and the approval are still the ones a run was started for, not only ones that allow it. */
  const stands = async (did: Did, found: Startable): Promise<boolean> => {
    const { manifest, state } = found;
    const [held, { off, change }] = await Promise.all([
      ports.store.get(did, manifest.name),
      ports.switches.read(manifest.author, manifest.name, found.package),
    ]);
    if (off || change !== found.change) return false;
    return held?.enabled === true && held.version === state.version && consented(held, manifest);
  };
  /** One of the member's own running places: `busy` when none came free in `waitMs`, `unavailable` when none can be told. */
  const ownPlace = async (
    did: Did,
    ttlMs: number,
    waitMs: number,
  ): Promise<{ readonly lease: string } | "busy" | "unavailable"> => {
    const until = performance.now() + waitMs;
    for (;;) {
      const over = performance.now() >= until;
      try {
        const lease = await slots.take(did, ttlMs);
        if (lease !== null) return { lease };
        if (over) return "busy";
      } catch (error) {
        // The store may answer the next time; only the last failure ends the run.
        if (over) {
          ports.log?.logError(error);
          return "unavailable";
        }
      }
      await Bun.sleep(OWN_PLACE_ASK_MS);
    }
  };
  const start = async (
    did: Did,
    found: Startable,
    input: unknown,
    signal?: AbortSignal,
    raised?: { readonly event: EventName; readonly at: string },
  ): Promise<RunOutcome | "busy" | null> => {
    const event = raised === undefined ? undefined : `${raised.event}/${raised.at}`;
    const deadline = ports.runner.timeoutMs + RUN_GRACE_MS;
    // An event's job holds one of the few workers that every member's events share, so it does not wait here.
    const place = await ownPlace(did, deadline, raised === undefined ? (ports.ownPlaceWaitMs ?? OWN_PLACE_WAIT_MS) : 0);
    if (place === "busy") return place;
    if (place === "unavailable") return { ok: false, error: place };
    let run: Run | undefined;
    const stopped = new AbortController();
    try {
      const module = await ports.packages.file(found.backend);
      if (module === null) return { ok: false, error: "unavailable" };
      const mine: Run = {
        member: did,
        manifest: found.manifest,
        operations: found.state.operations.filter((op) => found.manifest.operations.includes(op)),
        version: found.state.version,
        package: found.package,
        change: found.change,
        stop: () => stopped.abort(),
        expires: now() + deadline,
        ...(event === undefined ? {} : { event }),
        cause: { id: event ?? crypto.randomUUID(), at: raised === undefined ? now() : Date.parse(raised.at) },
        notices: 0,
        calls: 0,
        ended: false,
      };
      run = mine;
      const call: RunCall = async (operation, sent, late) => {
        const result = await answer(mine, operation, sent, late);
        if (!result.ok || (isOperation(operation) && isOutput(operation, result.value))) return result;
        ports.log?.logError(new AnswerOutsideLexicon());
        return { ok: false, error: "unavailable" };
      };
      const until = signal === undefined ? stopped.signal : AbortSignal.any([signal, stopped.signal]);
      // Read again last: it may have been taken away or switched while this run waited for its place or its module.
      if (!(await stands(did, found))) return null;
      const outcome = await ports.runner.run(found.package, module, input, call, until, did);
      // Read after the run, so nothing it answered passes a removal or a switch made while it went on.
      return (await stands(did, found)) ? outcome : null;
    } catch (error) {
      ports.log?.logError(error);
      return { ok: false, error: "unavailable" };
    } finally {
      // A step a call already sent to another service may still take effect.
      if (run !== undefined) run.ended = true;
      // A place the store could not release expires with the run.
      // ast-grep-ignore: no-silent-catch
      await slots.give(did, place.lease).catch(() => {});
    }
  };
  /** Ends what a plugin is still writing in the member's data server; false when that cannot be told. */
  const endWrites = async (did: Did, plugin: PluginId): Promise<boolean> => {
    try {
      await inSpaces?.endWrites(did, plugin);
      return true;
    } catch {
      return false;
    }
  };
  /**
   * After an installation was switched off, as `off`: deletes what unset kept for the plugin, by its name, while that is
   * still how it stands (null: there is none); false when it could not be. Bookmarks it saved stay the member's. What is in the member's own data server stays theirs, and nothing the plugin was still writing there arrives any
   * more.
   */
  const clearKept = async (did: Did, name: string, off: SwitchedOff | null): Promise<boolean> => {
    try {
      // One that names no author never wrote there.
      if (off?.was.author !== undefined) await inSpaces?.endWrites(did, { author: off.was.author, name });
      const still = async () => ((await ports.store.get(did, name))?.version ?? null) === (off?.version ?? null);
      await data.clear(did, name, still);
      return await still();
    } catch {
      return false;
    }
  };
  return {
    async list(did: Did): Promise<MemberPlugins> {
      const [catalog, mine] = await Promise.all([ports.catalog.list(), ports.store.list(did)]);
      const authors = [...new Set(catalog.map((e) => e.manifest.author))];
      const handles = new Map(
        await Promise.all(
          authors.map(async (author) => [author, (await ports.handleOf?.(author).catch(() => null)) ?? null] as const),
        ),
      );
      const switches = await Promise.all(
        catalog.map((e) => ports.switches.read(e.manifest.author, e.manifest.name, e.package)),
      );
      const offered = catalog.map((e, i): PluginListing => {
        const installation = mine.get(e.manifest.name) ?? null;
        return {
          ...e,
          installation,
          opened: installation === null ? null : openedAs(installation, releaseOf(e, switches[i]?.change ?? 0)),
          authorChanged: installation !== null && installation.author !== e.manifest.author,
          switchedOff: switches[i]?.off !== false,
          authorHandle: handles.get(e.manifest.author) ?? null,
        };
      });
      return { offered, withdrawn: notOffered(mine, new Set(catalog.map((e) => e.manifest.name))) };
    },

    /**
     * Installs or changes the plugin with exactly these grants, consenting to `author`, the one the member was shown:
     * it is compared with the catalogue inside the lock, so a package swapped since is `author_changed`. Whether this
     * gives the plugin more than it holds is decided there too, from the record as it is by then, and refused as
     * `unconfirmed` when the member did not just confirm, so a removal or revoke that came first stands. Installs
     * and removals of one plugin for one member run one at a time, each for a limited time: past it, what was not done is
     * `unavailable`. A plugin is its author's: when the member accepts
     * another author, or the record names none, what was kept for them is deleted first, as a removal does, and while
     * that fails the plugin stays off. One whose removal did not finish is off under the same author: it is
     * `removal_unfinished` unless the member chose to add it `again`, and then the deletion is finished first. One
     * switched off for everyone is given nothing (`switched_off`); its grants can still be taken back. When the member's
     * data server still holds what this author's plugin stored before, adding it asks what to do with it (`values_kept`),
     * and gives it to the plugin only when `kept` says `use`. What the member takes back is gone with one write; taking
     * back storing also ends what the plugin was still storing, and is `unavailable` while the member's data server
     * cannot be told, until it is asked again. A record
     * that changed since it was read, as when the consent lapsed, is read and decided on again. Throws when the record
     * cannot be read or written.
     */
    async install(
      who: AccountUser,
      name: string,
      operations: readonly OperationName[],
      author: string,
      confirmed: boolean,
      { kept, again = false }: InstallChoices = {},
    ): Promise<InstallResult> {
      const { did } = who;
      /** Decides and writes on one read of the record; null when it changed before it was written. */
      const attempt = async (stillHeld: () => Promise<boolean>): Promise<InstallResult | null> => {
        const found = await entry(name);
        if (found === undefined) return { ok: false, reason: "unknown" };
        if (found.manifest.author !== author) return { ok: false, reason: "author_changed" };
        const previous = await ports.store.get(did, name);
        if (previous?.enabled === false && previous.author === author && !again)
          return { ok: false, reason: "removal_unfinished" };
        const wider = widens(previous, operations, author);
        if (wider && (await ports.switches.read(author, name, found.package)).off)
          return { ok: false, reason: "switched_off" };
        if (!confirmed && wider) return { ok: false, reason: "unconfirmed" };
        if (!operations.every((op) => found.manifest.operations.includes(op)))
          return { ok: false, reason: "not_requested" };
        let since = previous?.version ?? null;
        const anew = previous !== null && (previous.author !== author || !previous.enabled);
        if (inSpaces !== undefined && (previous === null || anew)) {
          // What this author's plugin was still writing when it was switched off is ended first: it would come after the
          // look at what is stored, and the plugin would have it without the member being asked.
          if (previous?.enabled === false && previous.author === author) {
            if (!(await endWrites(did, { author, name }))) return { ok: false, reason: "unavailable" };
          }
          const held = await settleKept(inSpaces, who, { author, name }, kept, stillHeld).catch(
            () => "unavailable" as const,
          );
          if (held !== "settled") return { ok: false, reason: held };
        }
        if (anew) {
          // Off first, so no run of what was installed writes after this. A process that stops anywhere below
          // leaves that: the values gone or not, the plugin off under its earlier author, and the next try clearing again.
          since = await ports.store.save(who, name, { ...previous, enabled: false }, since);
          if (since === null) return null;
          if (!(await clearKept(did, name, { was: previous, version: since })))
            return { ok: false, reason: "unavailable" };
        }
        const chosen = { enabled: true, operations: [...new Set(operations)], author };
        if ((await ports.store.save(who, name, chosen, since)) === null) return null;
        // After the save, so no write is allowed any more once those under way are ended. Asked for the grants as they
        // are and not for what this took, so one that failed here is made up for by asking again.
        const mayHaveStored = !anew && previous !== null && found.manifest.operations.includes(STORE);
        if (mayHaveStored && !operations.includes(STORE) && !(await endWrites(did, { author, name })))
          return { ok: false, reason: "unavailable" };
        return { ok: true };
      };
      return oneChange(did, name, async (stillHeld) => {
        for (let tries = 0; tries < CHANGE_TRIES; tries += 1) {
          const result = await attempt(stillHeld);
          if (result !== null) return result;
          if (!(await stillHeld())) break;
        }
        return { ok: false, reason: "unavailable" };
      });
    },

    /**
     * Switches the plugin off, deletes its stored values, then the record. Bookmarks it saved stay the member's. Off
     * comes first, before its turn among the installation's other changes, so whichever step fails or waits the plugin can
     * do nothing more; it stays installed, and removing again finishes the job.
     * Without a record it is `not_installed`, and anything still kept under the name is deleted all the same. Throws
     * when the record cannot be read or written.
     */
    async remove(who: AccountUser, name: string): Promise<"removed" | "not_installed" | "data_unavailable"> {
      const { did } = who;
      // One that is off already is left as it is, or a removal under way would take it for changed.
      if ((await ports.store.get(did, name))?.enabled === true) await switchOff(ports.store, who, name);
      return oneChange(did, name, async () => {
        const off = await switchOff(ports.store, who, name);
        if (!(await clearKept(did, name, off))) return "data_unavailable";
        if (off === null) return "not_installed";
        await ports.store.remove(did, name, off.version);
        return "removed";
      });
    },

    /** The plugin's UI page and its hash, for a member who has it enabled; null otherwise. */
    async ui(did: Did, name: string): Promise<{ readonly html: string; readonly hash: string } | null> {
      const found = await installed(did, name);
      const html = found === undefined ? null : await ports.packages.file(found.ui);
      return found === undefined || html === null ? null : { html, hash: found.ui };
    },

    /**
     * The options the member set for an enabled plugin, each with its value, and the `version` of the installation they
     * are of, which saving them names; null when it is not installed and enabled, `unavailable` when the values cannot
     * be read. A plugin with no settings answers an empty list.
     */
    async settings(
      did: Did,
      name: string,
    ): Promise<
      | { readonly settings: readonly Setting[]; readonly values: SettingValues; readonly version: string }
      | null
      | "unavailable"
    > {
      const found = await installed(did, name);
      if (found === undefined) return null;
      const { settings } = found.manifest;
      const { version } = found.state;
      if (settings.length === 0) return { settings, values: {}, version };
      const stored = await values.read(did, found.manifest, SETTINGS_KEY).then(
        (value) => ({ value }),
        () => null,
      );
      return stored === null ? "unavailable" : { settings, values: settingValues(settings, stored.value), version };
    },

    /**
     * Saves the options the member sent for an enabled plugin, each checked against its setting. `version` names the
     * installation whose options they were shown; any other, another author's plugin of this name included, is `changed`.
     */
    async saveSettings(
      did: Did,
      name: string,
      version: string,
      sent: unknown,
    ): Promise<"saved" | "not_found" | "changed" | { readonly refused: string } | "too_large" | "unavailable"> {
      const found = await installed(did, name);
      if (found === undefined || found.manifest.settings.length === 0) return "not_found";
      if (found.state.version !== version) return "changed";
      const parsed = parseSettingValues(found.manifest.settings, sent);
      if (!parsed.ok) return { refused: parsed.refused };
      const allowed = async () => (await installed(did, name))?.state.version === version;
      const written = await values.write(did, found.manifest, SETTINGS_KEY, parsed.values, allowed).catch(() => null);
      if (written === null || written === "rate_limited") return "unavailable";
      if (written === "denied") return "changed";
      return written === "too_large" ? "too_large" : "saved";
    },

    /**
     * What an event raised now for the plugin names (`runEvent`); null when Core does not offer it or it is switched off.
     */
    async release(name: string): Promise<string | null> {
      const found = await entry(name);
      if (found === undefined) return null;
      const { off, change } = await ports.switches.read(found.manifest.author, name, found.package);
      return off ? null : releaseOf(found, change);
    },

    /**
     * The plugin's answer, or null when the caller has no enabled installation of it, or before it answered they removed
     * or changed the one it was started for, or it was switched off for everyone. `opened` is what the page asking shows
     * (`list`): an installation made or changed since, another author's included, and another package or approval are
     * `changed`, so no page is answered by a plugin other than its own.
     */
    async invoke(did: Did, name: string, input: unknown, opened: string): Promise<RunOutcome | "changed" | null> {
      const found = await installed(did, name);
      if (found === undefined) return null;
      if (openedAs(found.state, releaseOf(found, found.change)) !== opened) return "changed";
      const outcome = await start(did, found, input);
      return outcome === "busy" ? { ok: false, error: "unavailable" } : outcome;
    },

    /**
     * Runs the plugin for an event Core raised for the installation `version` names and the `release` it was then; null
     * when either is another by now, or the plugin is off or does not hold the event, as read now. `elsewhere`: both
     * still stand, but the release is of a package this copy of the API does not offer, as while images are rolled out,
     * so only a copy that offers it can tell. `busy`: the member's other run is still going. Once `signal` aborts the
     * run is stopped and answers `unavailable`.
     */
    async runEvent(
      raised: {
        readonly did: Did;
        readonly plugin: string;
        readonly event: EventName;
        readonly at: string;
        readonly version: string;
        readonly release: string;
      },
      input: unknown,
      signal?: AbortSignal,
    ): Promise<RunOutcome | "elsewhere" | "busy" | null> {
      const { did, plugin: name, event } = raised;
      if (await offeredElsewhere(raised)) return "elsewhere";
      const found = await installed(did, name);
      if (found === undefined || found.state.version !== raised.version) return null;
      if (releaseOf(found, found.change) !== raised.release) return null;
      if (!found.manifest.operations.includes(event) || !found.state.operations.includes(event)) return null;
      const decision = await ports.authorizer.may({ kind: "member", did }, grantOf(event), {
        kind: "installation",
        id: `${did}/${name}`,
      });
      if (decision === "deny") return null;
      if (decision === "unavailable") return { ok: false, error: "unavailable" };
      return await start(did, found, input, signal, raised);
    },
  };
}
export type Plugins = ReturnType<typeof createPlugins>;
