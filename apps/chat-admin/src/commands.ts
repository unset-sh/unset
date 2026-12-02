// chat-admin's commands, who may sign each, their quotas, and what each does in MAS once its envelope passed. The
// scope of a minted session is a constant here and never taken from a caller: an admin client can mint any scope,
// urn:mas:admin included, so this constant keeps a token to one device's client API (old ADR 0093 decision 1).
import type { VerifiedEnvelope } from "@unset-sh/chat-envelope";
import { type Mas, MasUnavailable } from "./mas.ts";

/** The signers: the API for accounts, the door for the sessions of the browsers it signs in. */
export type Signer = "api" | "door";
type Spec = {
  readonly signers: readonly Signer[];
  /** The body's own fields beside aud, jti, exp, kid, cmd and user, each with its form. */
  readonly fields: Readonly<Record<string, RegExp>>;
  /** Calls per rolling hour, for one account and for the whole service. */
  readonly perUser: number;
  readonly global: number;
};

/** A Matrix device id goes into the session's scope, so only letters and digits (MAS docs/reference/scopes.md). */
const DEVICE_ID = /^[A-Za-z0-9]{10,32}$/;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
/** The chat localpart the API makes: 24 random lower-case letters and digits, never derived from the DID. */
const LOCALPART = /^[a-z0-9]{24}$/;

export const COMMANDS = {
  create_account: { signers: ["api"], fields: {}, perUser: 3, global: 300 },
  mint_session: { signers: ["door"], fields: { deviceId: DEVICE_ID }, perUser: 30, global: 3_000 },
  revoke_session: { signers: ["door"], fields: { sessionId: ULID }, perUser: 60, global: 6_000 },
  lock: { signers: ["api"], fields: {}, perUser: 10, global: 1_000 },
  unlock: { signers: ["api"], fields: {}, perUser: 10, global: 1_000 },
  deactivate: { signers: ["api"], fields: {}, perUser: 5, global: 500 },
} as const satisfies Record<string, Spec>;
export type CommandName = keyof typeof COMMANDS;

const BASE_KEYS = ["aud", "cmd", "exp", "jti", "kid", "user"];

export type Command =
  | { readonly cmd: "create_account" | "lock" | "unlock" | "deactivate"; readonly user: string }
  | { readonly cmd: "mint_session"; readonly user: string; readonly deviceId: string }
  | { readonly cmd: "revoke_session"; readonly user: string; readonly sessionId: string };

/** A verified body's command, if its signer may send it ("signer") and its fields are exactly its own ("fields"). */
export function commandOf(body: VerifiedEnvelope): Command | "signer" | "fields" {
  const cmd = String(body.cmd);
  const spec: Spec | undefined = Object.hasOwn(COMMANDS, cmd) ? COMMANDS[cmd as CommandName] : undefined;
  if (spec === undefined) return "fields";
  if (!(spec.signers as readonly string[]).includes(body.kid)) return "signer";
  const own = Object.entries(spec.fields);
  const keys = Object.keys(body).sort().join();
  const expected = [...BASE_KEYS, ...own.map(([key]) => key)].sort().join();
  const formed = own.every(([key, form]) => typeof body[key] === "string" && form.test(body[key]));
  if (keys !== expected || !formed || typeof body.user !== "string" || !LOCALPART.test(body.user)) return "fields";
  return body as unknown as Command;
}

const WINDOW_MS = 3_600_000;
export type Quotas = { readonly spend: (command: Command, now: number) => boolean };

/** Rolling-hour quotas held in memory; a slot is spent before MAS is called, whatever it answers.
 * shortcut: per process, so N replicas allow N times the quota; move to a shared store before running two. */
export function createQuotas(): Quotas {
  const spent = new Map<string, number[]>();
  const recent = (key: string, now: number) => (spent.get(key) ?? []).filter((at) => at > now - WINDOW_MS);
  return {
    spend: ({ cmd, user }, now) => {
      const mine = recent(`${cmd} ${user}`, now);
      const all = recent(cmd, now);
      if (mine.length >= COMMANDS[cmd].perUser || all.length >= COMMANDS[cmd].global) return false;
      spent.set(`${cmd} ${user}`, [...mine, now]);
      spent.set(cmd, [...all, now]);
      return true;
    },
  };
}

export const sessionScope = (deviceId: string): string =>
  `urn:matrix:client:api:* urn:matrix:client:device:${deviceId}`;

export type Outcome =
  | { readonly kind: "ok"; readonly body: Readonly<Record<string, string | boolean>> }
  | { readonly kind: "conflict"; readonly code: "no_account" | "account_inactive" }
  | { readonly kind: "unavailable"; readonly reason: string };

const ok = (body: Readonly<Record<string, string | boolean>> = {}): Outcome => ({ kind: "ok", body });

/** Runs one command against MAS. Every command is safe to repeat; MAS failures become `unavailable`. */
export async function run(mas: Mas, command: Command, ttlSeconds: number, now: () => number): Promise<Outcome> {
  try {
    if (command.cmd === "create_account") return ok({ created: (await mas.createUser(command.user)) === "created" });
    if (command.cmd === "revoke_session") {
      await mas.revokeSession(command.sessionId);
      return ok();
    }
    const account = await mas.findUser(command.user);
    if (command.cmd === "deactivate" && account === null) return ok();
    if (account === null) return { kind: "conflict", code: "no_account" };
    if (command.cmd !== "mint_session") {
      await mas.setState(account.id, command.cmd);
      return ok();
    }
    if (!account.active) return { kind: "conflict", code: "account_inactive" };
    // expires_in is always sent: without it MAS mints a token that never expires (CreatePersonalSessionRequest).
    const expiresAt = new Date(now() + ttlSeconds * 1000).toISOString();
    const session = await mas.mintSession(account.id, sessionScope(command.deviceId), ttlSeconds);
    return ok({ token: session.token, sessionId: session.id, expiresAt });
  } catch (error) {
    if (error instanceof MasUnavailable) return { kind: "unavailable", reason: error.message };
    throw error;
  }
}
