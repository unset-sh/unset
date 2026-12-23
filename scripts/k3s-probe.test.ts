// The word network-test.sh and exposure-test.sh rest on (deploy/environments/k3s-staging/probe.ts).
import { expect, test } from "bun:test";
import { createSocket } from "node:dgram";

const probe = async (...args: string[]) => {
  const program = new URL("../deploy/environments/k3s-staging/probe.ts", import.meta.url).pathname;
  const child = Bun.spawn([process.execPath, "--no-env-file", program, ...args], { stdout: "pipe" });
  return (await new Response(child.stdout).text()).trim();
};

test("tells an open port from a closed one, and a name nobody knows from both", async () => {
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  expect(await probe("tcp", "127.0.0.1", String(server.port))).toBe("open");
  server.stop(true);
  expect(await probe("tcp", "127.0.0.1", String(server.port))).toBe("refused");
  expect(["open", "refused", "silent"]).not.toContain(await probe("tcp", "no-such-host.invalid", "443"));
});

test("over UDP only an answer is open", async () => {
  const server = createSocket("udp4");
  await new Promise<void>((resolve) => server.bind(0, "127.0.0.1", resolve));
  const port = String(server.address().port);
  let asked = 0;
  server.on("message", () => (asked += 1));
  expect(await probe("dns", "127.0.0.1", port)).toBe("silent");
  expect(asked).toBeGreaterThan(4);
  server.on("message", (message, { port: to, address }) => server.send(message, to, address));
  expect(await probe("dns", "127.0.0.1", port)).toBe("open");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(await probe("dns", "127.0.0.1", port)).toBe("refused");
}, 20_000);

test("the one for SearXNG's Python tells the same", async () => {
  const python = async (port: number) => {
    const program = new URL("../deploy/environments/k3s-staging/probe.py", import.meta.url).pathname;
    const child = Bun.spawn(["python3", program, "tcp", "127.0.0.1", String(port)], { stdout: "pipe" });
    return (await new Response(child.stdout).text()).trim();
  };
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  expect(await python(server.port)).toBe("open");
  server.stop(true);
  expect(await python(server.port)).toBe("refused");
});
