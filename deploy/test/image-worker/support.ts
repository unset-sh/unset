// What the tests here share: docker commands, throwaway certificates, and the built converter run alone under the
// limits of staging's flattened file, with the API beside it or not.
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testPki } from "../../../packages/server-kit/src/test-pki.ts";

export const ROOT = join(import.meta.dir, "../../..");
export const IMAGE = "unset-image-worker-test";
export const BUN_IMAGE = "oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d";

export function run(command: readonly string[], stdin?: string): string {
  const done = Bun.spawnSync([...command], {
    stderr: "pipe",
    ...(stdin === undefined ? {} : { stdin: Buffer.from(stdin) }),
  });
  if (done.exitCode !== 0) throw new Error(`${command.slice(0, 8).join(" ")}: ${done.stderr.toString().slice(-2_000)}`);
  return done.stdout.toString().trim();
}

/** Writes the worker's certificate, its caller's (`api`) and both CAs into `dir`, readable by the containers' users. */
export function writePki(dir: string): void {
  const pki = testPki("unset-image-worker-pki-");
  try {
    pki.ca("server-ca");
    pki.ca("worker-ca");
    pki.leaf(
      "image-worker",
      "worker-ca",
      "subjectAltName=DNS:image-worker,DNS:localhost\nextendedKeyUsage=serverAuth\n",
    );
    pki.leaf("api", "server-ca", "subjectAltName=DNS:localhost\nextendedKeyUsage=serverAuth,clientAuth\n");
    chmodSync(dir, 0o755);
    for (const name of [
      "server-ca.crt",
      "worker-ca.crt",
      "image-worker.crt",
      "image-worker.key",
      "api.crt",
      "api.key",
    ]) {
      writeFileSync(join(dir, name), pki.pem(name));
      chmodSync(join(dir, name), 0o644);
    }
  } finally {
    pki.remove();
  }
}

type Service = {
  readonly user?: string;
  readonly read_only: boolean;
  readonly cap_drop: readonly string[];
  readonly security_opt: readonly string[];
  readonly tmpfs?: readonly string[];
  readonly mem_limit: string;
  /** Unset, swap is up to the machine; the tests then give none. */
  readonly memswap_limit?: string;
  readonly pids_limit: number;
  readonly cpus: number;
  readonly environment: Readonly<Record<string, string>>;
};
const flat = Bun.YAML.parse(await Bun.file(join(ROOT, "deploy/environments/staging/compose.coolify.yaml")).text()) as {
  services: Record<"api" | "image-worker", Service>;
};

/** `docker run` flags for a service as staging runs it: its user, its closed file system, its limits. */
export function limitsOf(name: "api" | "image-worker"): string[] {
  const service = flat.services[name];
  return [
    ...(service.user === undefined ? [] : ["--user", service.user]),
    ...(service.read_only ? ["--read-only"] : []),
    ...service.cap_drop.flatMap((each) => ["--cap-drop", each]),
    ...service.security_opt.flatMap((each) => ["--security-opt", each]),
    ...(service.tmpfs ?? []).flatMap((each) => ["--tmpfs", each]),
    ...["--memory", service.mem_limit, "--memory-swap", service.memswap_limit ?? service.mem_limit],
    ...["--pids-limit", String(service.pids_limit), "--cpus", String(service.cpus)],
  ];
}

/** The converter's settings and its three mounted files, as staging gives them. */
export const workerSettings = (pki: string): string[] => [
  ...Object.entries({ ...flat.services["image-worker"].environment, UNSET_COMMIT: "ab".repeat(20) }).flatMap(
    ([key, value]) => ["-e", `${key}=${value}`],
  ),
  ...["-v", `${join(pki, "image-worker.crt")}:/run/secrets/image_worker_tls_cert:ro`],
  ...["-v", `${join(pki, "image-worker.key")}:/run/secrets/image_worker_tls_key:ro`],
  ...["-v", `${join(pki, "server-ca.crt")}:/run/secrets/api_server_ca:ro`],
];

/** Runs `script` in the built converter image, with no network and no limits: what makes the test pictures. */
export const inImage = (script: string) => run(["docker", "run", "--rm", "--network", "none", IMAGE, "-e", script]);

export async function healthy(container: string): Promise<void> {
  for (const until = Date.now() + 90_000; Date.now() < until; await Bun.sleep(300))
    if (run(["docker", "inspect", "--format", "{{.State.Health.Status}}", container]) === "healthy") return;
  throw new Error(`${container} is not healthy: ${run(["docker", "logs", "--tail", "20", container])}`);
}
