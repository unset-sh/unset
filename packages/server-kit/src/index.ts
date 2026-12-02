// Typed configuration for every entrypoint, read once at boot with `bootOrExit`; secrets print as `[secret]` and
// leave only through `Secret.reveal()`. And the scrubber every logger runs its strings through.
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
export { scrub } from "./scrub.ts";
