// The runner as its own process, told to stop during a run: the run's plugin finishes and its caller hears how it ended.
import { expect, onTestFinished, test } from "bun:test";
import { deployedGraceMs } from "@unset-sh/server-kit/test-grace";
import { STOP_WITHIN_MS } from "./server.ts";

const freePort = (): number => {
  const socket = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = socket;
  socket.stop(true);
  return port;
};

/** Opens a run of `module`; `said` holds each message the runner sent. */
async function open(port: number, module: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/run`);
  const said: { type: string; outcome?: unknown }[] = [];
  const started = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  ws.onmessage = (event) => {
    said.push(JSON.parse(String(event.data)) as (typeof said)[number]);
    started.resolve();
  };
  ws.onclose = () => closed.resolve();
  await new Promise((done) => (ws.onopen = done));
  ws.send(JSON.stringify({ type: "run", plugin: "a".repeat(64), module, input: null, timeoutMs: 10_000 }));
  return { said, started: started.promise, closed: closed.promise };
}

/** What the runner answers its two health checks. */
async function health(port: number) {
  const status = async (path: string) => (await fetch(`http://127.0.0.1:${port}${path}`)).status;
  return { ready: await status("/health"), alive: await status("/health/live") };
}

test("a stop lets the run under way finish, takes no other, and ends the process", async () => {
  const port = freePort();
  const child = Bun.spawn([process.execPath, `${import.meta.dir}/main.ts`], {
    env: {
      PATH: process.env.PATH ?? "",
      UNSET_ENV: "test",
      UNSET_SERVICE: "plugin-runner",
      UNSET_COMMIT: "1".repeat(40),
      LISTEN_PORT: String(port),
    },
    stdout: "ignore",
    stderr: "inherit",
    timeout: 40_000,
  });
  onTestFinished(() => child.kill());
  while (
    !(await fetch(`http://127.0.0.1:${port}/health`).then(
      ({ ok }) => ok,
      () => false,
    ))
  )
    await Bun.sleep(50);
  const run = await open(
    port,
    `export default async (_input, core) => {
      void core.call("started", {});
      await new Promise((done) => setTimeout(done, 2_000));
      return "finished";
    }`,
  );
  await run.started;
  expect(await health(port)).toEqual({ ready: 200, alive: 200 });
  child.kill("SIGTERM");
  await Bun.sleep(200);
  expect(await health(port)).toEqual({ ready: 503, alive: 200 });
  const late = await open(port, 'export default () => "ran";');
  await Promise.all([run.closed, late.closed]);
  expect(run.said.at(-1)).toEqual({ type: "outcome", outcome: { ok: true, value: "finished" } });
  expect(late.said).toEqual([{ type: "outcome", outcome: { ok: false, error: "unavailable" } }]);
  expect(await child.exited).toBe(0);
}, 60_000);

test("its container waits for longer than a stop may take", async () => {
  expect(await deployedGraceMs("plugin-runner")).toBeGreaterThan(STOP_WITHIN_MS);
});
