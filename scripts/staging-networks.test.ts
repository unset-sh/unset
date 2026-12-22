import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

type Service = {
  networks?: string[] | Record<string, unknown>;
  network_mode?: string;
  mem_limit?: string;
  memswap_limit?: string;
};
type Compose = { services: Record<string, Service>; networks: Record<string, { internal?: boolean }> };

const staging = join(import.meta.dir, "..", "deploy", "environments", "staging");
const joins = (service: Service, network: string): boolean =>
  Array.isArray(service.networks) ? service.networks.includes(network) : network in (service.networks ?? {});

// compose.yaml only includes the groups; the flattened file holds the services (generate-coolify.py --check keeps them equal).
describe.each(["compose.coolify.yaml"])("%s", (file) => {
  const compose = Bun.YAML.parse(readFileSync(join(staging, file), "utf8")) as Compose;

  const membersOf = (network: string): string[] =>
    Object.entries(compose.services)
      .filter(([, service]) => joins(service, network))
      .map(([name]) => name)
      .sort();

  test("only_the_api_and_the_plugin_runner_join_the_internal_plugins_network", () => {
    expect(membersOf("plugins")).toEqual(["api", "plugin-runner"]);
    expect(compose.networks.plugins?.internal).toBe(true);
    expect(Object.keys(compose.networks).filter((network) => membersOf(network).includes("plugin-runner"))).toEqual([
      "plugins",
    ]);
  });

  test("only_the_api_and_the_image_worker_join_the_internal_images_network_and_the_worker_joins_no_other", () => {
    expect(membersOf("images")).toEqual(["api", "image-worker"]);
    expect(compose.networks.images?.internal).toBe(true);
    expect(Object.keys(compose.networks).filter((network) => membersOf(network).includes("image-worker"))).toEqual([
      "images",
    ]);
  });

  test("the_image_worker_gets_no_swap", () => {
    const worker = compose.services["image-worker"];
    expect([worker?.mem_limit, worker?.memswap_limit]).toEqual(["1g", "1g"]);
  });

  test("tap_shares_a_network_with_the_pds_the_indexer_and_its_proxy_only", () => {
    const networks = Object.keys(compose.networks).filter((network) => membersOf(network).includes("tap"));
    expect(Object.fromEntries(networks.map((network) => [network, membersOf(network)]))).toEqual({
      index: ["indexer", "tap"],
      "pds-tap": ["pds", "tap"],
      "tap-egress": ["smokescreen-tap", "tap"],
    });
    expect(compose.networks.index?.internal).toBe(true);
    expect(compose.networks["pds-tap"]?.internal).toBe(true);
    expect(compose.networks["tap-egress"]?.internal).toBe(true);
    expect(membersOf("smokescreen-egress")).toEqual(["smokescreen", "smokescreen-tap"]);
  });

  test("the_pds_is_reached_by_traefik_ozone_tap_and_the_testers'_enrolment_only", () => {
    const testers = ["amara", "jordan", "kenji", "maya"].map((id) => `personas-${id}-enroll`);
    expect(membersOf("pds")).toEqual(["ozone", "pds", ...testers, "traefik"]);
    expect(membersOf("pds-egress")).toEqual(["pds"]);
    expect(compose.networks.pds?.internal).toBe(true);
  });

  test("no_service_shares_another's_network_or_the_host's", () => {
    const shared = Object.entries(compose.services)
      .filter(([, service]) => service.network_mode !== undefined && service.network_mode !== "none")
      .map(([name, service]) => `${name}: ${service.network_mode}`);
    expect(shared).toEqual([]);
  });
});

// `internal` alone leaves the host reachable (deploy/README.md).
test.each([join(staging, "compose.coolify.yaml"), join(staging, "..", "chatbrowser", "compose.yaml")])(
  "the_image_worker's_network_has_no_address_of_the_docker_host_in_%s",
  (file) => {
    const { networks } = Bun.YAML.parse(readFileSync(file, "utf8")) as {
      networks: Record<string, { internal?: boolean; driver_opts?: Record<string, string> }>;
    };
    expect(networks.images).toMatchObject({
      internal: true,
      driver_opts: { "com.docker.network.bridge.gateway_mode_ipv4": "isolated" },
    });
  },
);

// Every environment includes these files, and Docker does not start a container with a swap limit and no memory limit.
test("a_shared_service_with_a_swap_limit_has_its_memory_limit_beside_it", () => {
  const services = join(import.meta.dir, "..", "deploy", "services");
  const limited = readdirSync(services)
    .map((name) => join(services, name, "compose.yaml"))
    .filter((file) => existsSync(file))
    .flatMap((file) => Object.entries((Bun.YAML.parse(readFileSync(file, "utf8")) as Compose).services))
    .filter(([, service]) => service.memswap_limit !== undefined);
  expect(limited.map(([name]) => name)).toContain("image-worker");
  for (const [name, service] of limited) expect([name, service.mem_limit]).toEqual([name, service.memswap_limit]);
});
