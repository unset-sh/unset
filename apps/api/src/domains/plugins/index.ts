// Plugins: a package of one name and exact version that Core runs for one member's installation of it. The plugin
// reaches Core only through `broker`, which answers each operation it calls after two decisions on the authorizer:
// the installation holds the member's grant for that operation, and the member may do it on the resource. Neither
// alone is enough, and nothing the plugin sends names who it acts for.
import type { Authorizer, Decision, PluginOperation } from "../authz/index.ts";
import { type Did, parseDid } from "../identity/index.ts";

/** The Core contract this build offers; a manifest names the one it was built against. */
export const CORE_CONTRACT = 1;

/** Each operation Core offers, by its versioned name, and the grant it needs. */
const OPERATIONS = {
  "profile.read@1": "profile_read",
  "notifications.read@1": "notifications_read",
} as const satisfies Record<string, PluginOperation>;
export type OperationName = keyof typeof OPERATIONS;
const isOperation = (name: unknown): name is OperationName =>
  typeof name === "string" && Object.hasOwn(OPERATIONS, name);

export type Manifest = {
  readonly name: string;
  readonly version: string;
  readonly core: number;
  /** The operations it may ask its member to grant; any other is refused unasked. */
  readonly operations: readonly OperationName[];
  /** The backend's entry file, relative to the package root. */
  readonly backend: string;
};

const NAME = /^[a-z][a-z0-9-]{1,39}$/;
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const ENTRY = /^[a-z0-9-]+(\/[a-z0-9-]+)*\.js$/;

/** A manifest as the package states it, or why it is refused. */
export const parseManifest = (raw: unknown): Manifest | { readonly refused: string } => {
  if (typeof raw !== "object" || raw === null) return { refused: "not an object" };
  const m = raw as Record<string, unknown>;
  if (typeof m.name !== "string" || !NAME.test(m.name)) return { refused: "name" };
  if (typeof m.version !== "string" || !VERSION.test(m.version)) return { refused: "version" };
  if (m.core !== CORE_CONTRACT) return { refused: "core" };
  if (!Array.isArray(m.operations) || !m.operations.every(isOperation)) return { refused: "operations" };
  if (typeof m.backend !== "string" || !ENTRY.test(m.backend)) return { refused: "backend" };
  return { name: m.name, version: m.version, core: m.core, operations: [...new Set(m.operations)], backend: m.backend };
};

/** One member's installation of one plugin; it comes from the runner that started the plugin, never from the plugin. */
export type Installation = { readonly member: Did; readonly manifest: Manifest };

/** The member's choices, recorded where the authorizer decides from them. Each throws when it could not record. */
export type PluginGrants = {
  enable(did: Did, plugin: string): Promise<void>;
  disable(did: Did, plugin: string): Promise<void>;
  grant(did: Did, plugin: string, operation: OperationName): Promise<void>;
  revoke(did: Did, plugin: string, operation: OperationName): Promise<void>;
};
export const grantOf = (operation: OperationName): PluginOperation => OPERATIONS[operation];

/** What Core does for each operation once both decisions allow; the member is the installation's. */
export type CoreOperations = {
  readProfile(member: Did, profile: Did): Promise<unknown>;
  readNotifications(member: Did): Promise<unknown>;
};

export type OperationResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: "undeclared" | "invalid" | "denied" | "unavailable" };

const both = (a: Decision, b: Decision): Decision =>
  a === "unavailable" || b === "unavailable" ? "unavailable" : a === "allow" && b === "allow" ? "allow" : "deny";

const refusal = (d: Exclude<Decision, "allow">): OperationResult => ({
  ok: false,
  error: d === "deny" ? "denied" : "unavailable",
});

/** Answers the operations one running installation calls. Never throws for what the plugin sends. */
export const broker =
  (installation: Installation, authorizer: Authorizer, core: CoreOperations) =>
  async (operation: unknown, input: unknown): Promise<OperationResult> => {
    if (!isOperation(operation) || !installation.manifest.operations.includes(operation)) {
      return { ok: false, error: "undeclared" };
    }
    const member = installation.member;
    const principal = { kind: "member", did: member } as const;
    const granted = authorizer.may(principal, grantOf(operation), {
      kind: "installation",
      id: `${member}/${installation.manifest.name}`,
    });
    switch (operation) {
      case "profile.read@1": {
        const did = typeof input === "object" && input !== null ? (input as { did?: unknown }).did : undefined;
        const profile = typeof did === "string" ? parseDid(did) : null;
        if (profile === null) return { ok: false, error: "invalid" };
        const decision = both(await granted, await authorizer.may(principal, "read", { kind: "profile", id: profile }));
        return decision === "allow" ? { ok: true, value: await core.readProfile(member, profile) } : refusal(decision);
      }
      case "notifications.read@1": {
        const own = { kind: "account", id: member } as const;
        const decision = both(await granted, await authorizer.may(principal, "read_notifications", own));
        return decision === "allow" ? { ok: true, value: await core.readNotifications(member) } : refusal(decision);
      }
    }
  };
