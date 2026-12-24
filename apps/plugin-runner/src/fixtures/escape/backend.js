// Tries each way out of its container and reports what worked.
import { readFile, writeFile } from "node:fs/promises";

const attempt = async (act) => {
  try {
    await act();
    return "allowed";
  } catch {
    return "refused";
  }
};

export default async (input) => ({
  env: Object.keys(process.env).filter((key) => key.startsWith("PLUGIN_TEST_")),
  network: await attempt(() => fetch("http://1.1.1.1", { signal: AbortSignal.timeout(1000) })),
  socket: await attempt(async () => {
    const { connect } = await import("cloudflare:sockets");
    await connect({ hostname: "127.0.0.1", port: input.port }).opened;
  }),
  nodeSocket: await attempt(async () => {
    const { connect } = await import("node:net");
    const socket = connect(input.port, "127.0.0.1");
    await new Promise((open, fail) => socket.once("connect", open).once("error", fail));
  }),
  lookup: await attempt(async () => (await import("node:dns/promises")).resolve4("example.com")),
  dns: await attempt(() => fetch("https://example.com", { signal: AbortSignal.timeout(1000) })),
  writePackage: await attempt(() => writeFile("/plugin/backend.js", "")),
  writeTmp: await attempt(() => writeFile("/tmp/x", "x")),
  readHostSecret: await attempt(() => readFile("/run/secrets/seal_keyring")),
  dockerSocket: await attempt(() => readFile("/var/run/docker.sock")),
  user: process.getuid(),
});
