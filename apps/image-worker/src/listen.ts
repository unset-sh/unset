// Where and how the worker listens: mutual TLS from deployment's <KEY>_FILE paths, loopback-only without them in dev
// and test. See docs/design.md.
import {
  ConfigError,
  defineConfig,
  int,
  loadConfig,
  oneOf,
  optionalSecretFile,
  str,
  withRule,
} from "@unset-sh/server-kit";

const TLS_KEYS = ["INTERNAL_TLS_CERT", "INTERNAL_TLS_KEY", "INTERNAL_TLS_CLIENT_CA"] as const;

const dev = (config: Readonly<Record<string, unknown>>) => config.UNSET_ENV === "dev" || config.UNSET_ENV === "test";
const tlsHolds = (config: Readonly<Record<string, unknown>>): boolean => {
  const set = TLS_KEYS.filter((key) => config[key] !== undefined).length;
  return set === TLS_KEYS.length || (set === 0 && dev(config));
};
const tlsFile = () => withRule(optionalSecretFile({ minBytes: 1 }), tlsHolds);

export const configSchema = defineConfig({
  UNSET_ENV: { ...oneOf(["dev", "test", "prod"]), optional: true },
  UNSET_COMMIT: { ...str({ pattern: /^[0-9a-f]{40}$/ }), optional: true },
  PORT: int({ min: 1, max: 65535, default: 8090 }),
  PROBE_PORT: int({ min: 1, max: 65535, default: 8091 }),
  INTERNAL_TLS_CERT: tlsFile(),
  INTERNAL_TLS_KEY: tlsFile(),
  INTERNAL_TLS_CLIENT_CA: tlsFile(),
});

export type Listen =
  | {
      readonly ok: true;
      readonly hostname: string;
      readonly port: number;
      readonly probePort: number;
      readonly commit: string;
      readonly env: "dev" | "test" | "prod";
      readonly tls?: {
        readonly cert: string;
        readonly key: string;
        readonly ca: string;
        readonly requestCert: true;
        readonly rejectUnauthorized: true;
      };
    }
  | { readonly ok: false; readonly reason: string };

export function listenFrom(env: Readonly<Record<string, string | undefined>>): Listen {
  let config;
  try {
    config = loadConfig(configSchema, env, { onUnknownKeys: () => undefined });
  } catch (error) {
    if (error instanceof ConfigError) return { ok: false, reason: error.message };
    throw error;
  }
  const { PORT: port, PROBE_PORT: probePort } = config;
  const commit = config.UNSET_COMMIT ?? "0".repeat(40);
  const unsetEnv = config.UNSET_ENV ?? "prod";
  const [cert, key, ca] = [config.INTERNAL_TLS_CERT, config.INTERNAL_TLS_KEY, config.INTERNAL_TLS_CLIENT_CA];
  if (cert === undefined || key === undefined || ca === undefined) {
    return { ok: true, hostname: "127.0.0.1", port, probePort, commit, env: unsetEnv };
  }
  return {
    ok: true,
    hostname: "0.0.0.0",
    port,
    probePort,
    commit,
    env: unsetEnv,
    tls: {
      cert: cert.reveal(),
      key: key.reveal(),
      ca: ca.reveal(),
      requestCert: true,
      rejectUnauthorized: true,
    },
  };
}
