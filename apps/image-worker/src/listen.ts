// Where and how the worker listens: mutual TLS from deployment's <KEY>_FILE paths, loopback-only without them in dev
// and test. See docs/design.md.
import { type Config, defineEntrypointConfig, int, optionalSecretFile, withRule } from "@unset-sh/server-kit";

const TLS_KEYS = ["INTERNAL_TLS_CERT", "INTERNAL_TLS_KEY", "INTERNAL_TLS_CLIENT_CA"] as const;

const dev = (config: Readonly<Record<string, unknown>>) => config.UNSET_ENV === "dev" || config.UNSET_ENV === "test";
const tlsHolds = (config: Readonly<Record<string, unknown>>): boolean => {
  const set = TLS_KEYS.filter((key) => config[key] !== undefined).length;
  return set === TLS_KEYS.length || (set === 0 && dev(config));
};
const tlsFile = () => withRule(optionalSecretFile({ minBytes: 1 }), tlsHolds);

export const configSchema = defineEntrypointConfig("image-worker", {
  PROBE_PORT: int({ min: 1024, max: 65535, default: 8091 }),
  INTERNAL_TLS_CERT: tlsFile(),
  INTERNAL_TLS_KEY: tlsFile(),
  INTERNAL_TLS_CLIENT_CA: tlsFile(),
});

export type Listen = {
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
};

export function listenOf(config: Config<typeof configSchema.fields>): Listen {
  const { LISTEN_PORT: port, PROBE_PORT: probePort } = config;
  const [cert, key, ca] = [config.INTERNAL_TLS_CERT, config.INTERNAL_TLS_KEY, config.INTERNAL_TLS_CLIENT_CA];
  if (cert === undefined || key === undefined || ca === undefined) {
    return { hostname: "127.0.0.1", port, probePort };
  }
  return {
    hostname: "0.0.0.0",
    port,
    probePort,
    tls: {
      cert: cert.reveal(),
      key: key.reveal(),
      ca: ca.reveal(),
      requestCert: true,
      rejectUnauthorized: true,
    },
  };
}
