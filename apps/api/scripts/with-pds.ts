// Runs a command with a PDS of its own, and says where it is in the variables the .check.ts files read:
//   bun run with:pds bun run check:fence
// It starts the PDS every environment runs and a stand-in for the PLC directory, and removes them after.
import { startServers } from "../src/wiring/test-real-pds.ts";

const [command, ...args] = process.argv.slice(2);
if (command === undefined) throw new Error("name the command to run");
const { servers, directory, stop } = await startServers(["alone"]);
try {
  const [pds] = servers;
  if (pds === undefined) throw new Error("no PDS");
  const child = Bun.spawn([command, ...args], {
    stdio: ["ignore", "inherit", "inherit"],
    env: {
      ...process.env,
      SPACES_PDS: pds.url,
      SPACES_PLC: `http://127.0.0.1:${directory}`,
      SPACES_HANDLE_DOMAIN: pds.handleDomain,
      SPACES_OPEN_SIGN_UP: "true",
      PDS_CONTAINER: pds.container,
    },
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
  process.exitCode = await child.exited;
} finally {
  await stop();
}
