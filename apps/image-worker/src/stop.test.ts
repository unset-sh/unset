// The worker as its own process, told to stop during a conversion that is slow: the picture is still answered, or the
// member would have to send it again.
import { expect, test } from "bun:test";
import { deployedGraceMs } from "@unset-sh/server-kit/test-grace";
import sharp from "sharp";
import { STOP_WITHIN_MS } from "./worker.ts";

const freePort = (): number => {
  const socket = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = socket;
  socket.stop(true);
  return port;
};

test("a stop waits for the conversion under way", async () => {
  const [port, probe] = [freePort(), freePort()];
  const worker = Bun.spawn([process.execPath, `${import.meta.dir}/main.ts`], {
    env: {
      PATH: process.env.PATH ?? "",
      UNSET_ENV: "test",
      UNSET_SERVICE: "image-worker",
      UNSET_COMMIT: "1".repeat(40),
      LISTEN_PORT: String(port),
      PROBE_PORT: String(probe),
    },
    stdout: "ignore",
    stderr: "inherit",
    timeout: 40_000,
  });
  while (
    !(await fetch(`http://127.0.0.1:${probe}/health`).then(
      ({ ok }) => ok,
      () => false,
    ))
  )
    await Bun.sleep(50);
  // Large and a little noisy, so that it is still being converted when it is frozen: a small one was sometimes done by then.
  const noise = { type: "gaussian", mean: 128, sigma: 4 } as const;
  const picture = await sharp({ create: { width: 2400, height: 2400, channels: 3, background: "#808080", noise } })
    .jpeg()
    .toBuffer();
  const answer = fetch(`http://127.0.0.1:${port}/convert`, { method: "POST", body: new Uint8Array(picture) }).then(
    ({ status }) => status,
    () => "cut off",
  );
  // Frozen as soon as it exists, the job takes as long as the test likes.
  let job = "";
  while (job === "")
    job = Bun.spawnSync(["pgrep", "-P", String(worker.pid)])
      .stdout.toString()
      .trim();
  process.kill(Number(job), "SIGSTOP");
  worker.kill("SIGTERM");
  // Past the nine seconds a process has to stop when it names no time of its own.
  await Bun.sleep(10_000);
  process.kill(Number(job), "SIGCONT");
  expect(await answer).toBe(200);
  expect(await worker.exited).toBe(0);
}, 60_000);

test("its container waits for longer than a stop may take", async () => {
  expect(await deployedGraceMs("image-worker")).toBeGreaterThan(STOP_WITHIN_MS);
});
