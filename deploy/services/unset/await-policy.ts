// Holds a pod back until its network rules are in force. K3s starts a new pod's containers before it has applied the
// pod's NetworkPolicy, and a connection opened in that gap (about 0.2 s) stays open afterwards. This runs first, as an
// init container, so the container that must open no connection starts only when it can open none.
// It tries addresses the rules forbid and that answer without them. Only a refusal counts, which is how K3s's policy
// controller answers; an open port or silence keeps the pod waiting, for ever if the rules never arrive. That proof
// rests on both addresses answering a pod without rules, which network-test.sh checks from one (the K3s environment).
// Run by each image's own Bun (kubernetes.yaml); nothing here is imported by the apps.
import { connect } from "node:net";

export type Seen = "open" | "refused" | "silent";
type Steps = { attempt: (target: string) => Promise<Seen>; pause: () => Promise<void> };

/** Refusals wanted from each address, with none of them open in between. */
const ROUNDS = 3;
const ANSWER_MS = 2_000;
const PAUSE_MS = 300;

/** Opens one connection to `host:port` and closes it again. `silent`: no answer, or one that says nothing of the rules. */
export function attempt(target: string): Promise<Seen> {
  const at = target.lastIndexOf(":");
  return new Promise((resolve) => {
    const socket = connect({ host: target.slice(0, at), port: Number(target.slice(at + 1)) });
    const end = (seen: Seen) => {
      clearTimeout(late);
      socket.destroy();
      resolve(seen);
    };
    const late = setTimeout(() => end("silent"), ANSWER_MS);
    socket.on("connect", () => end("open"));
    socket.on("error", (error: NodeJS.ErrnoException) => end(error.code === "ECONNREFUSED" ? "refused" : "silent"));
  });
}

/** Resolves once every one of `targets` has refused `ROUNDS` times since any of them was last open. */
export async function awaitPolicy(targets: readonly string[], { attempt, pause }: Steps): Promise<void> {
  const refusals = new Map(targets.map((target) => [target, 0]));
  for (;;) {
    for (const target of targets) {
      const seen = await attempt(target);
      if (seen === "open") for (const each of targets) refusals.set(each, 0);
      if (seen === "refused") refusals.set(target, (refusals.get(target) ?? 0) + 1);
      if ([...refusals.values()].every((count) => count >= ROUNDS)) return;
      await pause();
    }
  }
}

if (import.meta.main) {
  const targets = (process.env.FORBIDDEN ?? "").split(" ");
  if (!targets.every((each) => /^[^:]+:\d+$/.test(each))) throw new Error("FORBIDDEN must name addresses to try");
  const started = performance.now();
  const reminder = setInterval(() => process.stdout.write("waiting for the network rules\n"), 15_000);
  await awaitPolicy(targets, { attempt, pause: () => Bun.sleep(PAUSE_MS) });
  clearInterval(reminder);
  process.stdout.write(`network rules in force after ${Math.round(performance.now() - started)} ms\n`);
}
