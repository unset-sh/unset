// Typed configuration for every entrypoint, read once at boot with `bootOrExit`; secrets print as `[secret]` and
// leave only through `Secret.reveal()`. And the structured logger every process writes through.
export type { LoadOptions, Problem, Reason } from "./load.ts";
export { bootOrExit, ConfigError, describeConfig, exitOnConfigError, loadConfig } from "./load.ts";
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
export { defineLogger, type LogFields, type Logger, type LoggerOptions } from "./logger.ts";
export { scrub } from "./scrub.ts";
