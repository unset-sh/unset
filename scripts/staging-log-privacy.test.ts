// The privacy notice says server logs hold no IP address or account identifier. Our own loggers redact both; these are
// the settings that keep them out of the logs of the services we do not write, in both staging environments.
import { expect, test } from "bun:test";
import { join } from "node:path";

const environments = join(import.meta.dir, "..", "deploy", "environments");
const compose = Bun.YAML.parse(await Bun.file(join(environments, "staging", "compose.coolify.yaml")).text()) as {
  services: Record<string, { image?: string; environment?: Record<string, string>; command?: string[] }>;
};
const kustomization = Bun.YAML.parse(
  await Bun.file(join(environments, "k3s-staging", "app", "kustomization.yaml")).text(),
) as { configMapGenerator: { name: string; literals?: string[] }[] };

// What each setting does is in the file that has it. The cluster's databases are in k3s-staging.test.ts.
test("no database outside chat logs a refused row's key, and each logs the error's code", () => {
  const databases = Object.entries(compose.services).filter(([, { image }]) => image?.startsWith("postgres:"));
  const names = databases.map(([name]) => name).filter((name) => name !== "synapse-db");
  expect(names.toSorted()).toEqual(["ozone-db", "plc-db", "postgres"]);
  for (const name of names) {
    expect(compose.services[name]?.command, name).toContain("log_error_verbosity=terse");
    expect(compose.services[name]?.command, name).toContain("log_line_prefix=%m [%p] %e ");
  }
});

test("a slow statement is logged without its values", () => {
  expect(compose.services.postgres?.command).toContain("log_parameter_max_length=0");
});

test("Ozone, the group host and Tap log no request and no repo they read", () => {
  expect(compose.services.ozone?.environment?.LOG_LEVEL).toBe("warn");
  expect(compose.services["group-host"]?.environment?.RUST_LOG).toBe("warn");
  expect(compose.services.tap?.environment?.TAP_LOG_LEVEL).toBe("warn");
  expect(kustomization.configMapGenerator.find(({ name }) => name === "tap")?.literals).toContain("TAP_LOG_LEVEL=warn");
});

test("SearXNG logs no address with what was searched for", async () => {
  const services = join(import.meta.dir, "..", "deploy", "services", "searxng");
  const settings = Bun.YAML.parse(await Bun.file(join(services, "settings.yml")).text()) as {
    plugins: Record<string, { active: boolean }>;
  };
  expect(settings.plugins["searx.plugins.unset_private_log.SXNGPlugin"]).toEqual({ active: true });
  // Without its file, SearXNG would not know the plugin (its mounts on the cluster: k3s-staging.test.ts).
  expect(JSON.stringify(compose.services["searxng"])).toContain("/searx/plugins/unset_private_log.py");
});
