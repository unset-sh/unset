// Shutdown against a real socket in a child process: a signal drains in-flight requests, refuses new
// connections, and exits 0, or exits 1 when the grace period ends first.
import { type ChildProcess, spawn } from "node:child_process";
import { connect, createServer as createNetServer } from "node:net";
import { describe, expect, test, vi } from "vitest";

const SHUTDOWN = new URL("./shutdown.ts", import.meta.url).href;
const SERVER_KIT = new URL("../../../../../../packages/server-kit/src/process.ts", import.meta.url).href;

/** A port nothing listens on, so the child's public origin can name it (the host check strips only that port). */
const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createNetServer().listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === "object" && address !== null ? address.port : 0));
    });
  });

/**
 * A child process serving `/slow`, answered once `finish` is called, and `/never`; resolves with the port it printed
 * once listening. `arrived` resolves once it has a request in hand.
 */
async function serve(graceMs: number): Promise<{
  child: ChildProcess;
  port: Promise<number>;
  arrived: Promise<void>;
  finish: () => void;
  exit: Promise<number | null>;
}> {
  const free = await freePort();
  // The child wires drain and onProcessEvents around a plain node:http server, as apps/web/server.ts does.
  const code = `
    import { createServer } from "node:http";
    import { drain } from ${JSON.stringify(SHUTDOWN)};
    import { onProcessEvents } from ${JSON.stringify(SERVER_KIT)};
    let inFlight = 0;
    const server = createServer((request, response) => {
      inFlight += 1;
      response.once("close", () => { inFlight -= 1; });
      if (request.url === "/slow") process.once("message", () => { response.end("done"); process.disconnect(); });
      process.send("arrived");
    });
    const log = { info: () => undefined, error: () => undefined, logError: () => undefined };
    onProcessEvents(log, () => drain(server, { graceMs: ${graceMs}, inFlight: () => inFlight, hooks: [] }), { graceMs: 10000 });
    server.listen(${free}, "127.0.0.1", () => process.stdout.write(${free} + "\\n"));
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], {
    stdio: ["ignore", "pipe", "inherit", "ipc"],
  });
  const port = new Promise<number>((resolve, reject) => {
    child.stdout?.once("data", (chunk: Buffer) => resolve(Number(chunk.toString().trim())));
    child.once("exit", () => reject(new Error("server exited before listening")));
  });
  const exit = new Promise<number | null>((resolve) => child.once("exit", (status) => resolve(status)));
  const arrived = new Promise<void>((resolve) => child.once("message", () => resolve()));
  return { child, port, arrived, finish: () => child.send("finish"), exit };
}

const refused = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => resolve(true));
  });

/** Waits until the child has taken its first signal: from then on it accepts no connection. */
const closed = (port: number) => vi.waitFor(async () => expect(await refused(port)).toBe(true), 4000);

describe("shutdown", () => {
  test("graceful_shutdown", async () => {
    const { child, port, arrived, finish, exit } = await serve(8000);
    const p = await port;
    const slow = fetch(`http://127.0.0.1:${p}/slow`, { headers: { connection: "close" } });
    await arrived;
    child.kill("SIGTERM");
    await closed(p);
    finish();
    const response = await slow;
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("done");
    expect(await exit).toBe(0);
  });

  test("shutdown_deadline", async () => {
    const { child, port, arrived, exit } = await serve(200);
    const p = await port;
    fetch(`http://127.0.0.1:${p}/never`).catch(() => undefined);
    await arrived;
    const started = performance.now();
    child.kill("SIGTERM");
    expect(await exit).toBe(1);
    const took = performance.now() - started;
    expect(took).toBeGreaterThanOrEqual(150);
    expect(took).toBeLessThan(1500);
  });

  test("second_signal_exits_1", async () => {
    const { child, port, arrived, exit } = await serve(8000);
    const p = await port;
    fetch(`http://127.0.0.1:${p}/never`).catch(() => undefined);
    await arrived;
    child.kill("SIGTERM");
    await closed(p);
    child.kill("SIGTERM");
    expect(await exit).toBe(1);
  });
});
