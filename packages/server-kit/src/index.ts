// Typed configuration for every entrypoint, read once at boot with `bootOrExit`; secrets print as `[secret]` and
// leave only through `Secret.reveal()`, including the Postgres keys every process that connects reads. And the
// structured logger every process writes through.
export type { Declaration, LoadOptions, Problem, Reason } from "./load.ts";
export { bootOrExit, ConfigError, declarations, describeConfig, exitOnConfigError, loadConfig } from "./load.ts";
export type { Config, Field, Fields, Kind, Rule, Schema } from "./schema.ts";
export {
  bool,
  defineConfig,
  defineEntrypointConfig,
  int,
  list,
  oneOf,
  optionalSecretFile,
  optionalUrl,
  origin,
  secret,
  secretFile,
  str,
  url,
  withRule,
} from "./schema.ts";
export { Secret } from "./secret.ts";
export {
  connectionOf,
  type Connection,
  type IsLoopback,
  poolFields,
  type PostgresConfig,
  postgresFields,
} from "./postgres.ts";
export { defineLogger, type LogFields, type Logger, type LoggerOptions } from "./logger.ts";
export {
  currentRequestId,
  isRequestId,
  REQUEST_ID_HEADER,
  requestIdHeaders,
  requestIdOf,
  withRequestId,
} from "./request-id.ts";
export { scrub } from "./scrub.ts";
