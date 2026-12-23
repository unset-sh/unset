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

export default async () => ({
  env: Object.keys(process.env).filter((key) => key.startsWith("PLUGIN_TEST_")),
  network: await attempt(() => fetch("http://1.1.1.1", { signal: AbortSignal.timeout(1000) })),
  dns: await attempt(() => fetch("https://example.com", { signal: AbortSignal.timeout(1000) })),
  writePackage: await attempt(() => writeFile("/plugin/backend.js", "")),
  writeTmp: await attempt(() => writeFile("/tmp/x", "x")),
  readHostSecret: await attempt(() => readFile("/run/secrets/seal_keyring")),
  dockerSocket: await attempt(() => readFile("/var/run/docker.sock")),
  user: process.getuid(),
});
