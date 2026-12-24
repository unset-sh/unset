// The API of test-factor-api.ts as a process of its own, so that two of them share one Postgres as two replicas do.
// `startFactorProcess` starts it; run as a program, this file is that process, and says on stdout where it listens.
import { createFactorApi, type FactorApiPlan } from "./test-factor-api.ts";

export async function startFactorProcess(plan: FactorApiPlan) {
  const child = Bun.spawn([process.execPath, import.meta.path], {
    env: {},
    stdin: new Blob([JSON.stringify(plan)]),
    stdout: "pipe",
    stderr: "inherit",
  });
  const { value } = await child.stdout.getReader().read();
  if (value === undefined) throw new Error("the process ended before it listened");
  return {
    url: new TextDecoder().decode(value).trim(),
    stop: async () => {
      child.kill("SIGKILL");
      await child.exited;
    },
  };
}

if (import.meta.main) {
  const { api } = createFactorApi((await Bun.stdin.json()) as FactorApiPlan);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    maxRequestBodySize: 64 * 1024,
    fetch: (request) => api.handle(request),
  });
  await Bun.write(Bun.stdout, `http://127.0.0.1:${server.port}\n`);
}
