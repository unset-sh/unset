// Test support: a background job's app as a process of its own (test-page-app.ts, test-graph-app.ts), to kill, pause and
// start beside another, with what it logged. A line on its stdin prompts for the member it names.
import type { Did } from "../shared/identity/index.ts";

export function startProcess(file: string, options: object) {
  const child = Bun.spawn([process.execPath, `${import.meta.dir}/${file}`], {
    env: { PATH: process.env.PATH ?? "", APP: JSON.stringify(options) },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  });
  const lines: Record<string, unknown>[] = [];
  void (async () => {
    let rest = "";
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      const [last = "", ...whole] = (rest + chunk).split("\n").toReversed();
      rest = last;
      for (const line of whole.toReversed()) lines.push(JSON.parse(line) as Record<string, unknown>);
    }
  })();
  return {
    kill: async () => {
      child.kill("SIGKILL");
      await child.exited;
    },
    pause: () => child.kill("SIGSTOP"),
    resume: () => child.kill("SIGCONT"),
    terminate: () => {
      child.kill("SIGTERM");
      return child.exited;
    },
    prompt: (did: Did) => {
      void child.stdin.write(`${did}\n`);
      return child.stdin.flush();
    },
    logged: (event: string) => lines.filter((line) => line.event === event),
    /** All of it, for a test that says why it gave up. */
    log: () => lines.map((line) => JSON.stringify(line)).join("\n"),
  };
}

/** Waits until `holds`: long enough for a job's five-second look and a stalled job's takeover, on a loaded machine. */
export async function until(holds: () => Promise<boolean> | boolean, ms = 30_000) {
  const end = performance.now() + ms;
  while (!(await holds())) {
    if (performance.now() > end) throw new Error(`not within ${ms} ms: ${holds.toString()}`);
    await Bun.sleep(50);
  }
}

/** Has this process's clock wrong by `by` milliseconds. */
export function shiftClock(by: number) {
  const Real = Date;
  globalThis.Date = new Proxy(Real, {
    construct: (target, args) =>
      args.length === 0 ? new target(Real.now() + by) : (Reflect.construct(target, args) as Date),
    get: (target, key) => (key === "now" ? () => Real.now() + by : (Reflect.get(target, key) as unknown)),
  });
}
