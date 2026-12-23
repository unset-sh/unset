// Test support: how long Compose and the cluster let a service stop before they kill it, for each app's test that its
// own stop takes less.
import { join } from "node:path";

const read = (path: string) => Bun.file(join(import.meta.dir, "../../..", path)).text();

type Compose = { services: Record<string, { stop_grace_period?: string }> };
type Resource = {
  kind: string;
  metadata: { name: string };
  spec: {
    template: {
      spec: {
        terminationGracePeriodSeconds?: number;
        containers: { lifecycle?: { preStop?: { sleep?: { seconds: number } } } }[];
      };
    };
  };
};

/** The shorter of the two in milliseconds, from the signal on: the pause before it counts against the cluster's. */
export async function deployedGraceMs(service: string): Promise<number> {
  const { services } = Bun.YAML.parse(await read("deploy/environments/staging/compose.coolify.yaml")) as Compose;
  const resources = Bun.YAML.parse(await read("deploy/services/unset/kubernetes.yaml")) as Resource[];
  const pod = resources.find(({ kind, metadata }) => kind === "Deployment" && metadata.name === service)?.spec.template
    .spec;
  if (services[service] === undefined || pod === undefined) throw new Error(`${service} is not deployed`);
  // Docker's default is 10 s (docs.docker.com/reference/compose-file/container-spec, stop_grace_period), Kubernetes' 30 s.
  const compose = /^(\d+)s$/.exec(services[service].stop_grace_period ?? "10s")?.[1];
  const pause = pod.containers[0]?.lifecycle?.preStop?.sleep?.seconds ?? 0;
  const seconds = Math.min(Number(compose), (pod.terminationGracePeriodSeconds ?? 30) - pause);
  if (!Number.isFinite(seconds)) throw new Error(`${service}'s grace period is not in whole seconds`);
  return seconds * 1_000;
}
