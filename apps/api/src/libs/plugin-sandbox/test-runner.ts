// The plugin runner (apps/plugin-runner) as its own process, for tests: runs in it are real workerd isolates.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loopbackFetch } from "../egress/test-loopback.ts";

const RUNNER = join(import.meta.dirname, "../../../../plugin-runner/src/main.ts");

/** A port the system has just handed out and nothing holds, for the runner, which takes its port from LISTEN_PORT. */
const freePort = () => {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const free = probe.port;
  if (free === undefined) throw new Error("no free port");
  void probe.stop(true);
  return free;
};

export type TestRunner = {
  readonly url: string;
  /** Stops it; answers its exit code and the ids of workerd processes it left behind. */
  readonly stop: () => Promise<{ readonly exitCode: number; readonly left: string }>;
};

export async function startTestRunner(): Promise<TestRunner> {
  const port = freePort();
  const tmp = await mkdtemp(join(tmpdir(), "runner-it-"));
  const child = Bun.spawn([process.execPath, RUNNER], {
    env: {
      TMPDIR: tmp,
      UNSET_ENV: "test",
      UNSET_SERVICE: "plugin-runner",
      UNSET_COMMIT: "a".repeat(40),
      LISTEN_PORT: String(port),
    },
    stdout: "ignore",
  });
  const url = `http://127.0.0.1:${port}`;
  for (let tries = 0; ; tries += 1) {
    if ((await loopbackFetch(`${url}/health`).catch(() => null))?.ok === true) break;
    if (tries > 50) throw new Error("the plugin runner did not start");
    await Bun.sleep(100);
  }
  return {
    url,
    stop: async () => {
      child.kill("SIGTERM");
      const exitCode = await child.exited;
      const left = Bun.spawnSync(["pgrep", "-f", `workerd serve ${tmp}/`])
        .stdout.toString()
        .trim();
      await rm(tmp, { recursive: true, force: true });
      return { exitCode, left };
    },
  };
}
