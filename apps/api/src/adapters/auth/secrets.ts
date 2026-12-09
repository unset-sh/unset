// Better Auth's versioned secrets (`secrets`, better-auth 1.7.25 context/secret-utils): read once at boot from the
// secret file BETTER_AUTH_SECRETS_FILE, `<version>:<secret>` entries separated by commas, the current one first.
import { inspect } from "node:util";
import type { Field } from "@unset-sh/server-kit";

const MIN_BYTES = 32;
const MAX_ENTRIES = 4;
const VERSION = /^\d{1,6}$/;
const HIDDEN = "[auth secrets]";

export type AuthSecret = { readonly version: number; readonly value: string };

/** The secrets, the current first; every way of printing them gives `[auth secrets]`. */
export class AuthSecrets {
  readonly current: number;
  readonly #entries: readonly AuthSecret[];

  constructor(entries: readonly AuthSecret[]) {
    const [first] = entries;
    if (first === undefined) throw new Error("no auth secret");
    this.current = first.version;
    this.#entries = entries;
    Object.freeze(this);
  }

  /** The list Better Auth takes as `secrets`. Call it only where it is handed over. */
  reveal(): AuthSecret[] {
    return this.#entries.map((entry) => ({ ...entry }));
  }

  toString(): string {
    return HIDDEN;
  }

  toJSON(): string {
    return HIDDEN;
  }

  [inspect.custom](): string {
    return HIDDEN;
  }
}

/** One to four entries, each a whole-number version and a secret of at least 32 bytes, no version twice. */
export function parseAuthSecrets(raw: string): AuthSecrets | undefined {
  const entries: AuthSecret[] = [];
  const parts = raw.trim().split(",");
  if (parts.length > MAX_ENTRIES) return undefined;
  for (const part of parts) {
    const entry = part.trim();
    const colon = entry.indexOf(":");
    const version = entry.slice(0, colon);
    const value = entry.slice(colon + 1).trim();
    if (colon === -1 || !VERSION.test(version) || Buffer.byteLength(value, "utf8") < MIN_BYTES) return undefined;
    if (entries.some((seen) => seen.version === Number(version))) return undefined;
    entries.push({ version: Number(version), value });
  }
  return new AuthSecrets(entries);
}

/** The secrets as a config field, read from the file `<KEY>_FILE` names; absent, it loads as undefined. */
export const authSecretsFile = (): Field<AuthSecrets | undefined> => ({
  kind: "secretFile",
  parse: parseAuthSecrets,
  allowed: "`<version>:<secret>` entries, comma-separated, current first; 1 to 4, each secret at least 32 bytes",
  optional: true,
});
