// Where and how the worker listens. Every service hop is mutual TLS (Alex's standing rule), so the worker answers only
// a caller whose certificate verifies against INTERNAL_TLS_CLIENT_CA, as the API's own server does (apps/api
// src/server/serve.ts `serverTls`; Bun 1.4.5 bun-types TLSOptions: `requestCert` asks for the certificate and
// `rejectUnauthorized`, true by default, refuses one that does not verify against `ca`). The three files come from
// deployment as <KEY>_FILE paths, all or none; none is allowed only when UNSET_ENV is dev or test, and then the worker
// listens on loopback only. Any other mix refuses to start. The image's health check uses a plain loopback probe.
const TLS_FILES = ["INTERNAL_TLS_CERT_FILE", "INTERNAL_TLS_KEY_FILE", "INTERNAL_TLS_CLIENT_CA_FILE"] as const;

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

const port = (raw: string | undefined, fallback: number) => {
  const value = Number(raw ?? fallback);
  return Number.isInteger(value) && value > 0 && value < 65536 ? value : undefined;
};

export function listenFrom(env: Readonly<Record<string, string | undefined>>, read: (path: string) => string): Listen {
  const api = port(env.PORT, 8090);
  const probePort = port(env.PROBE_PORT, 8091);
  if (api === undefined || probePort === undefined) return { ok: false, reason: "PORT and PROBE_PORT must be ports" };
  const paths = TLS_FILES.map((key) => env[key]).filter((path) => path !== undefined && path !== "");
  if (paths.length === 0) {
    if (env.UNSET_ENV === "dev" || env.UNSET_ENV === "test") {
      return { ok: true, hostname: "127.0.0.1", port: api, probePort };
    }
    return { ok: false, reason: `${TLS_FILES.join(", ")} are required unless UNSET_ENV is dev or test` };
  }
  if (paths.length !== TLS_FILES.length) return { ok: false, reason: `set all of ${TLS_FILES.join(", ")} or none` };
  const [cert, key, ca] = paths.map((path) => read(path as string)) as [string, string, string];
  return {
    ok: true,
    hostname: "0.0.0.0",
    port: api,
    probePort,
    tls: { cert, key, ca, requestCert: true, rejectUnauthorized: true },
  };
}
