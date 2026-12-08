// Where and how the worker listens. Every service hop is mutual TLS, so the worker answers only
// a caller whose certificate verifies against INTERNAL_TLS_CLIENT_CA, as the API's own server does (apps/api
// src/server/serve.ts `serverTls`; Bun 1.4.5 bun-types TLSOptions: `requestCert` asks for the certificate and
// `rejectUnauthorized`, true by default, refuses one that does not verify against `ca`). The three files come from
// deployment as <KEY>_FILE paths, all or none; none is allowed only when UNSET_ENV is dev or test, and then the worker
// listens on loopback only. Any other mix refuses to start. The image's health check uses a plain loopback probe.
import { ConfigError, defineConfig, int, loadConfig, oneOf, optionalSecretFile, withRule } from "@unset-sh/server-kit";

const TLS_KEYS = ["INTERNAL_TLS_CERT", "INTERNAL_TLS_KEY", "INTERNAL_TLS_CLIENT_CA"] as const;

const dev = (config: Readonly<Record<string, unknown>>) => config.UNSET_ENV === "dev" || config.UNSET_ENV === "test";
const tlsHolds = (config: Readonly<Record<string, unknown>>): boolean => {
  const set = TLS_KEYS.filter((key) => config[key] !== undefined).length;
  return set === TLS_KEYS.length || (set === 0 && dev(config));
};
const tlsFile = () => withRule(optionalSecretFile({ minBytes: 1 }), tlsHolds);

export const configSchema = defineConfig({
  UNSET_ENV: { ...oneOf(["dev", "test", "prod"]), optional: true },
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
  const [cert, key, ca] = [config.INTERNAL_TLS_CERT, config.INTERNAL_TLS_KEY, config.INTERNAL_TLS_CLIENT_CA];
  if (cert === undefined || key === undefined || ca === undefined) {
    return { ok: true, hostname: "127.0.0.1", port, probePort };
  }
  return {
    ok: true,
    hostname: "0.0.0.0",
    port,
    probePort,
    tls: { cert: cert.reveal(), key: key.reveal(), ca: ca.reveal(), requestCert: true, rejectUnauthorized: true },
  };
}
