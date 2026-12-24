// Says whether somebody has to act, from the numbers in this container's own health answer. A scheduler outside runs it
// and tells a person when it fails (the staging README, "Health, metrics and alerts"):
//   bun --no-env-file src/attention.ts
// It prints one line for each sign, with a number and nobody's name, and ends with 1 when there is one. On Kubernetes it
// runs in a pod of its own, and ATTENTION_HOSTS names the services whose copies it asks there, each with what it is and
// how many there should be: api-probe:api:2 (docs/decisions/0036).
import {
  askProbe,
  bootOrExit,
  CERT_WARN_DAYS,
  defineConfig,
  int,
  list,
  type ProbeAnswer,
  str,
} from "@unset-sh/server-kit";
import { copiesOf } from "./libs/egress/index.ts";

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
  {
    name: "indexBehindS",
    from: 900,
    means: "the public records that wait to be read have not become fewer for 15 minutes",
  },
];

/** The numbers each kind of service always gives. One that is not there is a sign: nobody would see it go wrong. */
const API = [
  "pagesOldestS",
  "graphOldestS",
  "jobsExhausted",
  "queueAway",
  "grantsOverdue",
  "leftoversOverdue",
] as const;
const INDEX = ["indexSilentS", "indexFailing", "indexBehindS"] as const;
/** `reading-api` is an API that reads the public records in the indexer's place. */
const NEEDED = { api: API, indexer: INDEX, "reading-api": [...API, ...INDEX] } as const;
type Kind = keyof typeof NEEDED;

/**
 * What is wrong in one health answer, by sign. `undefined` is a probe that did not answer. Without a `kind` one number is
 * enough, because one container may run either or both.
 */
export function signsIn(answer: ProbeAnswer | undefined, kind?: Kind): ReadonlyMap<string, string> {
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
  else if (kind !== undefined) {
    // While the queue is away nobody can count its jobs, and queueAway says so already.
    const missing = NEEDED[kind].filter(
      (name) => typeof answer.body[name] !== "number" && !(name === "jobsExhausted" && found.has("queueAway")),
    );
    if (missing.length > 0) found.set("numbers", `numbers: ${missing.join(", ")} not in the health answer`);
  }
  return found;
}

const LOOKS = 4;

/**
 * The signs that every look shows, as the last one words them: one that passes by itself needs nobody. When none shows at
 * every look and yet no look was without one, those of the last look.
 */
export const lasting = (
  look: () => Promise<ProbeAnswer | undefined>,
  pause: () => Promise<void>,
  kind?: Kind,
): Promise<string[]> => lastingOf(async () => signsIn(await look(), kind), pause);

async function lastingOf(
  signs: () => Promise<ReadonlyMap<string, string>>,
  pause: () => Promise<void>,
): Promise<string[]> {
  let last = await signs();
  let lasts = last;
  for (let n = 1; n < LOOKS && last.size > 0; n += 1) {
    await pause();
    const before = lasts;
    last = await signs();
    lasts = new Map([...last].filter(([name]) => before.has(name)));
  }
  // Something else wrong at each look is not well either.
  return [...(lasts.size > 0 ? lasts : last).values()];
}

/** A service whose copies are asked: what it is, and how many there should be. */
export type Asked = { readonly name: string; readonly kind: Kind; readonly copies: number };
const ASKED = /^([a-z][a-z0-9-]*):(api|indexer|reading-api):([1-9])$/;
export function askedIn(word: string): Asked {
  const [, name, kind, copies] = ASKED.exec(word) ?? [];
  if (name === undefined || (kind !== "api" && kind !== "indexer" && kind !== "reading-api"))
    throw new Error("not <service>:<api|indexer|reading-api>:<copies>");
  return { name, kind, copies: Number(copies) };
}

/** The lasting signs at every copy of `services`, each with its service's name: an address says nothing to a person. */
export async function lastingAt(
  services: readonly Asked[],
  port: number,
  pause: () => Promise<void>,
  copies: (service: string) => Promise<readonly string[]> = copiesOf,
  ask: (port: number, host: string) => Promise<ProbeAnswer | undefined> = askProbe,
  moment: () => Promise<void> = () => Bun.sleep(1_000),
): Promise<string[]> {
  // The network rules let a new pod out only some 0.4 s after it starts (measured on K3s). Counted as a look without an
  // answer, that would hide every sign first seen a look later, so one look asks up to ten times for an answer.
  const answerOf = async (host: string) => {
    let answer = await ask(port, host);
    for (let n = 1; n < 10 && answer === undefined; n += 1) {
      await moment();
      answer = await ask(port, host);
    }
    return answer;
  };
  const atEach = services.map(async ({ name: service, kind, copies: wanted }) => {
    // Nor can it look a name up in that moment.
    let first = await copies(service);
    for (let n = 1; n < 10 && first.length < wanted; n += 1) {
      await moment();
      first = await copies(service);
    }
    // One that is gone answers nothing, and the others would hide it.
    const counted = async () => {
      const { length } = await copies(service);
      return new Map(length < wanted ? [["copies", `copies: ${String(length)} of ${String(wanted)} are there`]] : []);
    };
    // One copy reads and the others wait. A waiting one has nothing to complain of, so none would when no copy reads.
    const read = async () => {
      const all = await Promise.all((await copies(service)).map(answerOf));
      return new Map(
        all.some((answer) => answer?.body["indexReader"] === 1)
          ? []
          : [["indexReader", "indexReader: 0, no copy reads the public records"]],
      );
    };
    // One that is not there yet, or no more, is looked for again each time.
    const anyCopy = async () => {
      const [found] = await copies(service);
      return found === undefined ? undefined : answerOf(found);
    };
    const looks = first.length === 0 ? [anyCopy] : first.map((host) => () => answerOf(host));
    const found = (
      await Promise.all([
        lastingOf(counted, pause),
        ...(kind === "api" ? [] : [lastingOf(read, pause)]),
        ...looks.map((look) => lasting(look, pause, kind)),
      ])
    ).flat();
    return [...new Set(found)].map((sign) => `${service}: ${sign}`);
  });
  return (await Promise.all(atEach)).flat();
}

if (import.meta.main) {
  // These keys alone, as config.ts declares the port: the app's whole config would open every secret for one number.
  const { PROBE_PORT: port, ATTENTION_HOSTS: services } = bootOrExit(
    defineConfig({
      PROBE_PORT: int({ min: 1024, max: 65535, default: 8081 }),
      ATTENTION_HOSTS: list(str({ pattern: ASKED }), { default: [] }),
    }),
  );
  const pause = () => Bun.sleep(60_000);
  const wrong =
    services.length > 0
      ? await lastingAt(services.map(askedIn), port, pause)
      : await lasting(() => askProbe(port), pause);
  process.stdout.write(wrong.length === 0 ? "nothing to do\n" : `${wrong.join("\n")}\n`);
  process.exit(wrong.length === 0 ? 0 : 1);
}
