// SvelteKit environment variables (src/env.ts) from server-kit fields: each field becomes a validator for one variable,
// and a secret file is read from the path its `<KEY>_FILE` variable names. A validator's error message is a reason,
// never a value, because SvelteKit prints it when the app refuses to start.
import { ConfigError, type Field, type Fields, type Reason, readSecretFile, SECRET_KINDS } from "@unset-sh/server-kit";

type Value<F> = F extends Field<infer T> ? T : never;
type SecretFileKey<F extends Fields> = {
  [K in keyof F & string]: F[K] extends { readonly kind: "secretFile" } ? K : never;
}[keyof F & string];
type Variable<T> = { readonly schema: (raw: string | undefined) => T; readonly description?: string };

/** Each field's variable, `<KEY>_FILE` for a secret file, and the secret file's own name refused as a plain value. */
export type EnvVars<F extends Fields> = {
  readonly [K in keyof F & string as K extends SecretFileKey<F> ? `${K}_FILE` : K]: Variable<Value<F[K]>>;
} & { readonly [K in SecretFileKey<F>]: Variable<undefined> };

function valueOf<T>(field: Field<T>, raw: string | undefined): T | undefined {
  if (raw === undefined || raw.trim() === "") {
    if (field.optional === true) return undefined;
    if (field.default === undefined || SECRET_KINDS.has(field.kind)) throw new Error("missing");
    return Array.isArray(field.default) ? ([...field.default] as T) : field.default;
  }
  const value = field.parse(raw);
  if (value === undefined) throw new Error("invalid");
  return value;
}

function fromFile<T>(field: Field<T>, path: string | undefined): T | undefined {
  if (path === undefined || path.trim() === "") return valueOf(field, undefined);
  const read = readSecretFile(path);
  if ("problem" in read) throw new Error(read.problem);
  return valueOf(field, read.text);
}

const whileBuilding = (): undefined => undefined;

const refusedInEnv = (raw: string | undefined): undefined => {
  if (raw !== undefined) throw new Error("forbidden_in_env");
  return undefined;
};

/**
 * While SvelteKit builds, it runs the app with the build's environment, which holds no runtime settings: every variable
 * is then left unset, as SvelteKit's docs show for a value only the running app has, and no secret file is read.
 */
export function envVars<F extends Fields>(fields: F, options: { building: boolean }): EnvVars<F> {
  const variables: Record<string, Variable<unknown>> = {};
  for (const [key, field] of Object.entries(fields)) {
    if (field.kind === "secret") throw new Error(`${key}: web reads secrets from files only`);
    if (field.kind === "secretFile") {
      variables[`${key}_FILE`] = { schema: options.building ? whileBuilding : (raw) => fromFile(field, raw) };
      variables[key] = { schema: options.building ? whileBuilding : refusedInEnv };
    } else {
      variables[key] = { schema: options.building ? whileBuilding : (raw) => valueOf(field, raw) };
    }
  }
  return variables as EnvVars<F>;
}

/** The config the fields describe, from the variables' values: a secret file's value under its own key. */
export function fieldValues<F extends Fields>(
  fields: F,
  values: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).map(([key, field]) => [key, values[field.kind === "secretFile" ? `${key}_FILE` : key]]),
  );
}

/**
 * Runs the variables over `env` as SvelteKit does when the app starts, for code outside the app (server.ts, tests):
 * every refused variable is a problem at once, named with its reason, never its value.
 */
export function readVariables<F extends Fields>(
  fields: F,
  env: Readonly<Record<string, string | undefined>>,
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  const problems: { key: string; reason: Reason }[] = [];
  const variables: Record<string, Variable<unknown>> = envVars(fields, { building: false });
  for (const [key, { schema }] of Object.entries(variables)) {
    try {
      values[key] = schema(Object.hasOwn(env, key) ? env[key] : undefined);
    } catch (error) {
      problems.push({ key, reason: (error as Error).message as Reason });
    }
  }
  if (problems.length > 0) throw new ConfigError(problems);
  return values;
}
