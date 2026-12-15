import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Service = { networks?: string[] | Record<string, unknown>; network_mode?: string };
type Compose = { services: Record<string, Service>; networks: Record<string, { internal?: boolean }> };

const staging = join(import.meta.dir, "..", "deploy", "environments", "staging");
const joins = (service: Service, network: string): boolean =>
  Array.isArray(service.networks) ? service.networks.includes(network) : network in (service.networks ?? {});

// compose.yaml only includes the groups; the flattened file holds the services (generate-coolify.py --check keeps them equal).
describe.each(["compose.coolify.yaml"])("%s", (file) => {
  const compose = Bun.YAML.parse(readFileSync(join(staging, file), "utf8")) as Compose;

  test("only_the_api_and_the_plugin_runner_join_the_internal_plugins_network", () => {
    const members = Object.entries(compose.services)
      .filter(([, service]) => joins(service, "plugins"))
      .map(([name]) => name)
      .sort();
    expect(members).toEqual(["api", "plugin-runner"]);
    expect(compose.networks.plugins?.internal).toBe(true);
  });

  test("no_service_shares_another's_network_or_the_host's", () => {
    const shared = Object.entries(compose.services)
      .filter(([, service]) => service.network_mode !== undefined && service.network_mode !== "none")
      .map(([name, service]) => `${name}: ${service.network_mode}`);
    expect(shared).toEqual([]);
  });
});
