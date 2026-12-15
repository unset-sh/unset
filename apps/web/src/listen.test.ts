// The built server's actual sockets: an omitted host must never mean Bun's wildcard listener. IPv4 and IPv6
// loopback keep these checks independent of a machine's LAN interfaces; no external service is needed.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { ipv6Loopback } from "@unset-sh/server-kit/test-net";
import { describe, expect, test } from "vitest";

const WEB = join(import.meta.dirname, "..");

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, () => {
      const port = (server.address() as { port: number }).port;
      server.close(() => done(port));
    });
  });
}

const origin = (host: string, port: number) => `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
const health = (host: string, port: number) =>
  fetch(`${origin(host, port)}/health`, { signal: AbortSignal.timeout(1_000) });

type Listen = { name: string; host: string | undefined; accepts: string; refuses: string | undefined };

async function listensOn({ host, accepts, refuses }: Listen) {
  const port = await freePort();
  const web = spawn("bun", ["server.ts"], {
    cwd: WEB,
    env: {
      PATH: process.env.PATH ?? "",
      UNSET_ENV: "test",
      UNSET_SERVICE: "web",
      UNSET_COMMIT: "c".repeat(40),
      LISTEN_PORT: String(port),
      ...(host === undefined ? {} : { LISTEN_HOST: host }),
      PUBLIC_ORIGIN: "https://unset.test",
      HTTP_ALLOWED_HOSTS: "unset.test",
      TRUSTED_PROXY_MODE: "socket",
      BACKEND_URL: "http://127.0.0.1:9",
    },
  });
  let output = "";
  for (const stream of [web.stdout, web.stderr]) {
    stream?.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
  }
  try {
    for (let tries = 0; ; tries += 1) {
      const response = await health(accepts, port).catch(() => undefined);
      if (response) {
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ status: "ok" });
        break;
      }
      if (tries > 100 || web.exitCode !== null) throw new Error(`web did not start:\n${output}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (refuses) await expect(health(refuses, port)).rejects.toMatchObject({ cause: { code: "ECONNREFUSED" } });
  } finally {
    const stopped = new Promise<void>((resolve) => web.once("exit", () => resolve()));
    if (web.exitCode === null) {
      web.kill("SIGKILL");
      await stopped;
    }
  }
}

const ipv6 = await ipv6Loopback();

test.each<Listen>([{ name: "explicit_container_ipv4", host: "0.0.0.0", accepts: "127.0.0.1", refuses: undefined }])(
  "$name",
  listensOn,
  15_000,
);

describe.skipIf(!ipv6)("needs IPv6 loopback", () => {
  test.each<Listen>([
    { name: "default_ipv4_loopback", host: undefined, accepts: "127.0.0.1", refuses: "::1" },
    { name: "explicit_ipv6_loopback", host: "::1", accepts: "::1", refuses: "127.0.0.1" },
  ])("$name", listensOn, 15_000);
});
