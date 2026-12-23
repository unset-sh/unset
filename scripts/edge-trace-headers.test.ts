// Trace headers from outside never reach a service (docs/rules/config-and-observability.md, Traces): each public way
// into Traefik takes them off, so a route added later cannot miss it.
import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { YAML } from "bun";

const root = `${import.meta.dir}/../deploy/`;
const read = async (path: string): Promise<unknown> => YAML.parse(await Bun.file(root + path).text());

type Middlewares = { http?: { middlewares?: Record<string, { headers?: { customRequestHeaders?: object } }> } };
type Compose = { services: { traefik: { command: string[] } } };
type Pod = { kind: string; spec: { template: { spec: { containers: { args: string[] }[] } } } };

const staging = "environments/staging";
const edges = {
  "staging's": {
    flags: async () => ((await read(`${staging}/traefik.override.yaml`)) as Compose).services.traefik.command,
    routes: readdirSync(`${root}${staging}/traefik`)
      .filter((file) => file.endsWith(".yaml"))
      .map((file) => `${staging}/traefik/${file}`),
  },
  "the cluster's": {
    flags: async () => {
      const documents = (await read("services/traefik/kubernetes.yaml")) as Pod[];
      return documents.find(({ kind }) => kind === "DaemonSet")?.spec.template.spec.containers[0]?.args ?? [];
    },
    routes: ["environments/k3s-staging/edge/routes.yaml"],
  },
};
/** Answers health checks inside the pod, and nothing is routed there. */
const NOT_PUBLIC = "ping";

test.each(Object.entries(edges))("%s edge takes trace headers off at every entry point", async (_name, edge) => {
  const flags = await edge.flags();
  const entries = flags.flatMap((flag) => /^--entrypoints\.(\w+)\.address=/.exec(flag)?.[1] ?? []);
  expect(entries).toContain("websecure");
  expect(
    entries.filter(
      (entry) =>
        entry !== NOT_PUBLIC && !flags.includes(`--entrypoints.${entry}.http.middlewares=no-outside-trace@file`),
    ),
  ).toEqual([]);
  const files = (await Promise.all(edge.routes.map(read))) as Middlewares[];
  // An empty value removes the header.
  // https://doc.traefik.io/traefik/v3.7/reference/routing-configuration/http/middlewares/headers/
  expect(files.flatMap(({ http }) => http?.middlewares?.["no-outside-trace"] ?? [])).toEqual([
    { headers: { customRequestHeaders: { traceparent: "", tracestate: "", baggage: "" } } },
  ]);
});
