// The Postgres connection settings every process that connects reads (the API's pools and migrate CLI, the chat door,
// the indexer), so each takes the same keys under the same rules. Each field carries its cross-field rule.
import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { type Config, int, oneOf, secretFile, str, withRule } from "./schema.ts";

/** A lowercase hostname or a Compose service name; no scheme, port or trailing dot. */
const HOSTNAME = /[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*/;
/** A Compose service name: one label, no dot, colon or bracket. */
const SERVICE_NAME = /^[a-z][a-z0-9-]{0,62}$/;
/** An unquoted Postgres identifier. */
const IDENTIFIER = /[a-z_][a-z0-9_]{0,62}/;

/** A loopback address literal, by the caller's IP class table where it has one. */
export type IsLoopback = (address: string) => boolean;

const LOOPBACK_LITERALS = new Set(["127.0.0.1", "::1"]);

/**
 * The connection keys. `PG_SSLMODE=disable` reaches only a Compose service name or a loopback address literal, never a
 * name such as `localhost` or `.internal`, which can resolve outside the host; libpq's `require` (encrypt, check
 * nothing) is left out, as it stops no impostor.
 */
export function postgresFields(options: { readonly user?: string; readonly isLoopback?: IsLoopback } = {}) {
  const loopback = options.isLoopback ?? ((address: string) => LOOPBACK_LITERALS.has(address));
  const plainTcpAllowed = (host: string) => SERVICE_NAME.test(host) || (isIP(host) !== 0 && loopback(host));
  return {
    PG_HOST: str({ pattern: HOSTNAME }),
    PG_PORT: int({ min: 1, max: 65535, default: 5432 }),
    PG_DATABASE: str({ pattern: IDENTIFIER }),
    PG_USER: str(options.user === undefined ? { pattern: IDENTIFIER } : { pattern: IDENTIFIER, default: options.user }),
    PG_PASSWORD: secretFile({ minBytes: 16 }),
    PG_SSLMODE: withRule(
      oneOf(["disable", "verify-full"]),
      (config) => config.PG_SSLMODE !== "disable" || plainTcpAllowed(String(config.PG_HOST)),
    ),
    /** A private CA's certificate file for verify-full (a managed Postgres); empty means the system CAs. */
    PG_SSLROOTCERT: withRule(
      str({ pattern: /\/[A-Za-z0-9._/-]+/, default: "" }),
      (config) => config.PG_SSLROOTCERT === "" || config.PG_SSLMODE === "verify-full",
    ),
  };
}

/** Pool sizing, for processes that hold a pool; the API's migrate CLI has none. */
export function poolFields(options: { readonly max: number; readonly default?: number }) {
  return {
    PG_POOL_MAX: int(
      options.default === undefined
        ? { min: 1, max: options.max }
        : { min: 1, max: options.max, default: options.default },
    ),
    /** The longest wait for a new connection, in seconds. Bun.sql reads 0 as "wait forever", so it is outside the range. */
    PG_CONNECT_TIMEOUT_S: int({ min: 1, max: 30, default: 5 }),
  };
}

/**
 * What a client or pool needs to reach Postgres, in Bun.sql's option names (Bun 1.4.5 docs/runtime/sql.mdx,
 * "PostgreSQL Options"). Every field is set, so Bun never falls back to a PG* environment variable.
 */
export type Connection = {
  readonly hostname: string;
  readonly port: number;
  readonly database: string;
  readonly username: string;
  readonly password: string;
  readonly tls: false | { readonly rejectUnauthorized: true; readonly ca?: string };
};

export type PostgresConfig = Config<ReturnType<typeof postgresFields>>;

/**
 * libpq's sslmode in Bun.sql terms. A `tls` object with `rejectUnauthorized: true` (and `ca` for a private CA) is
 * verify-full: chain and host name checked (Bun 1.4.5 docs/runtime/sql.mdx, "SSL Modes"), and it keeps checking even
 * when NODE_TLS_REJECT_UNAUTHORIZED=0 is set. A missing CA file throws here, at boot.
 */
export function connectionOf(cfg: PostgresConfig): Connection {
  const tls =
    cfg.PG_SSLMODE === "disable"
      ? false
      : cfg.PG_SSLROOTCERT === ""
        ? ({ rejectUnauthorized: true } as const)
        : ({ rejectUnauthorized: true, ca: readFileSync(cfg.PG_SSLROOTCERT, "utf8") } as const);
  return {
    hostname: cfg.PG_HOST,
    port: cfg.PG_PORT,
    database: cfg.PG_DATABASE,
    username: cfg.PG_USER,
    password: cfg.PG_PASSWORD.reveal(),
    tls,
  };
}
