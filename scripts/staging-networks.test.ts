import { expect, test } from "bun:test";
import { join } from "node:path";

type Service = { networks?: string[] | Record<string, unknown> };
const compose = Bun.YAML.parse(
  await Bun.file(join(import.meta.dir, "..", "deploy", "environments", "staging", "compose.coolify.yaml")).text(),
) as { services: Record<string, Service>; networks: Record<string, { internal?: boolean }> };

const joins = (service: Service, network: string): boolean =>
  Array.isArray(service.networks) ? service.networks.includes(network) : network in (service.networks ?? {});

test("only_the_api_and_the_plugin_runner_join_the_internal_plugins_network", () => {
  const members = Object.entries(compose.services)
    .filter(([, service]) => joins(service, "plugins"))
    .map(([name]) => name)
    .sort();
  expect(members).toEqual(["api", "plugin-runner"]);
  expect(compose.networks.plugins?.internal).toBe(true);
});
