// Says whether somebody has to act, from the numbers in this container's own health answer. A scheduler outside runs it
// and tells a person when it fails (the staging README, "Health, metrics and alerts"):
//   bun --no-env-file src/attention.ts
// It prints one line for each sign, with a number and nobody's name, and ends with 1 when there is one.
import { askProbe, bootOrExit, CERT_WARN_DAYS, defineConfig, int, type ProbeAnswer } from "@unset-sh/server-kit";

/** The number in the health answer, from what value somebody has to act, and what it means. */
const SIGNS: readonly { readonly name: string; readonly from: number; readonly means: string }[] = [
  { name: "pagesOldestS", from: 3_601, means: "a change to a page has waited for over an hour" },
  { name: "graphOldestS", from: 3_601, means: "a member's follows and friendships have waited for over an hour" },
  { name: "jobsExhausted", from: 1, means: "background jobs gave up in the last 24 hours" },
  { name: "queueAway", from: 1, means: "the queue does not answer: no uploads and no background jobs" },
  {
    name: "evidenceUnreportedS",
    from: 3_601,
    means: "a picture on the known-abuse list has not reached the moderators for over an hour",
  },
  { name: "grantsOverdue", from: 1, means: "access to deleted members' communities is still to be given up" },
  { name: "leftoversOverdue", from: 1, means: "what plugins stored for deleted members is still to be removed" },
  { name: "indexSilentS", from: 900, means: "the reader of public records has not answered for 15 minutes" },
  { name: "indexFailing", from: 1, means: "public records could not be stored" },
];

/** What is wrong in one health answer, by sign. `undefined` is a probe that did not answer. */
export function signsIn(answer: ProbeAnswer | undefined): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  if (answer === undefined) return found.set("health", "health: no answer");
  if (answer.status !== 200) found.set("health", `health: ${String(answer.status)}, it cannot serve`);
  const { certDaysLeft } = answer.body;
  if (typeof certDaysLeft === "number" && certDaysLeft <= CERT_WARN_DAYS)
    found.set("certDaysLeft", `certDaysLeft: ${String(certDaysLeft)}, the internal certificate runs out`);
  let numbers = 0;
  for (const { name, from, means } of SIGNS) {
    const value = answer.body[name];
    if (typeof value !== "number") continue;
    numbers += 1;
    if (value >= from) found.set(name, `${name}: ${String(value)}, ${means}`);
  }
  // The probe leaves its numbers out when they fail or are late, which must not read as "all well".
  if (numbers === 0) found.set("numbers", "numbers: none in the health answer");
  return found;
}

const LOOKS = 4;

/** The signs that every look shows, as the last one words them: one that passes by itself needs nobody. */
export async function lasting(
  look: () => Promise<ProbeAnswer | undefined>,
  pause: () => Promise<void>,
): Promise<string[]> {
  let found = signsIn(await look());
  for (let n = 1; n < LOOKS && found.size > 0; n += 1) {
    await pause();
    const before = found;
    found = new Map([...signsIn(await look())].filter(([name]) => before.has(name)));
  }
  return [...found.values()];
}

if (import.meta.main) {
  // This key alone, as config.ts declares it: the app's whole config would open every secret for one number.
  const { PROBE_PORT: port } = bootOrExit(defineConfig({ PROBE_PORT: int({ min: 1024, max: 65535, default: 8081 }) }));
  const wrong = await lasting(
    () => askProbe(port),
    () => Bun.sleep(60_000),
  );
  process.stdout.write(wrong.length === 0 ? "nothing to do\n" : `${wrong.join("\n")}\n`);
  process.exit(wrong.length === 0 ? 0 : 1);
}
