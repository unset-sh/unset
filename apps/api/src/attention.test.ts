// When the check that tells a person speaks up (attention.ts): from which number on, only for what lasts, and never
// "all well" when the numbers are missing.
import { describe, expect, test } from "bun:test";
import { lasting, lastingAt, signsIn } from "./attention.ts";

const WELL = { status: "ok", certDaysLeft: 60, queueAway: 0, jobsExhausted: 0, pagesOldestS: 0, graphOldestS: 0 };
const names = (body: Record<string, unknown>, status = 200) => [...signsIn({ status, body }).keys()];

describe("signs", () => {
  test("a_healthy_api_and_a_healthy_indexer_need_nobody", () => {
    expect(names(WELL)).toEqual([]);
    expect(names({ status: "ok", indexReader: 1, indexSilentS: 3, indexFailing: 0, indexWaiting: 500 })).toEqual([]);
  });

  test.each([
    ["pagesOldestS", 3_600, 3_601],
    ["graphOldestS", 3_600, 3_601],
    ["jobsExhausted", 0, 1],
    ["queueAway", 0, 1],
    ["grantsOverdue", 0, 1],
    ["leftoversOverdue", 0, 1],
    ["indexSilentS", 899, 900],
    ["indexFailing", 0, 1],
    ["certDaysLeft", 22, 21],
  ])("%s is fine at %d and a sign at %d", (name, fine, wrong) => {
    expect(names({ ...WELL, [name]: fine })).toEqual([]);
    expect(names({ ...WELL, [name]: wrong })).toEqual([name]);
  });

  test("a_process_that_cannot_serve_or_does_not_answer_is_a_sign", () => {
    expect(names({ ...WELL, status: "unavailable" }, 503)).toEqual(["health"]);
    expect([...signsIn(undefined).keys()]).toEqual(["health"]);
  });

  test("an_answer_without_its_numbers_is_a_sign", () => {
    expect(names({ status: "ok", certDaysLeft: 60 })).toEqual(["numbers"]);
  });
});

describe("lasting", () => {
  const looking = (bodies: Record<string, unknown>[]) => {
    let looks = 0;
    const look = () => Promise.resolve({ status: 200, body: bodies[looks++] ?? WELL });
    return { told: lasting(look, () => Promise.resolve()), looks: () => looks };
  };

  test("only_what_every_look_shows_is_told_with_its_last_number", async () => {
    const { told } = looking([
      { ...WELL, queueAway: 1, pagesOldestS: 4_000 },
      { ...WELL, pagesOldestS: 4_060 },
      { ...WELL, queueAway: 1, pagesOldestS: 4_120 },
      { ...WELL, queueAway: 1, pagesOldestS: 4_180 },
    ]);
    expect(await told).toEqual(["pagesOldestS: 4180, a change to a page has waited for over an hour"]);
  });

  test("it_stops_looking_once_nothing_is_wrong", async () => {
    const { told, looks } = looking([{ ...WELL, queueAway: 1 }, WELL]);
    expect(await told).toEqual([]);
    expect(looks()).toBe(2);
  });
});

describe("copies in other pods", () => {
  const none = () => Promise.resolve();
  const answers = (bodies: Record<string, Record<string, unknown> | undefined>) => (_port: number, host: string) => {
    const body = bodies[host];
    return Promise.resolve(body === undefined ? undefined : { status: 200, body });
  };

  test("each_copy_of_each_service_is_asked_and_named_by_its_service_alone", async () => {
    const copies: Record<string, string[]> = { api: ["10.0.0.1", "10.0.0.2"], indexer: ["10.0.0.3"] };
    const ask = answers({ "10.0.0.1": WELL, "10.0.0.2": { ...WELL, queueAway: 1 }, "10.0.0.3": WELL });
    const told = await lastingAt(["api", "indexer"], 8081, none, (name) => Promise.resolve(copies[name] ?? []), ask);
    expect(told).toEqual(["api: queueAway: 1, the queue does not answer: no uploads and no background jobs"]);
  });

  test("a_pod_whose_way_is_not_open_yet_still_sees_the_sign_at_its_first_look", async () => {
    let asked = 0;
    const ask = () => {
      asked += 1;
      return Promise.resolve(asked === 1 ? undefined : { status: 200, body: { ...WELL, queueAway: 1 } });
    };
    const told = await lastingAt(["api"], 8081, none, () => Promise.resolve(["10.0.0.1"]), ask, none);
    expect(told).toEqual(["api: queueAway: 1, the queue does not answer: no uploads and no background jobs"]);
  });

  test("a_service_with_no_copy_is_a_sign_and_one_that_comes_back_is_none", async () => {
    expect(await lastingAt(["api"], 8081, none, () => Promise.resolve([]), answers({}), none)).toEqual([
      "api: health: no answer",
    ]);
    let asked = 0;
    const later = () => Promise.resolve((asked += 1) > 1 ? ["10.0.0.1"] : []);
    expect(await lastingAt(["api"], 8081, none, later, answers({ "10.0.0.1": WELL }), none)).toEqual([]);
  });
});

test("the_command_asks_this_containers_probe_and_ends_with_0_when_nothing_is_wrong", async () => {
  const asked: string[] = [];
  const probe = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      asked.push(new URL(request.url).pathname);
      return Response.json(WELL);
    },
  });
  try {
    const child = Bun.spawn([process.execPath, "--no-env-file", "src/attention.ts"], {
      cwd: `${import.meta.dir}/..`,
      env: { PATH: process.env.PATH ?? "", PROBE_PORT: String(probe.port) },
      stdout: "pipe",
    });
    expect(await new Response(child.stdout).text()).toBe("nothing to do\n");
    expect(await child.exited).toBe(0);
    expect(asked).toEqual(["/health"]);
  } finally {
    await probe.stop(true);
  }
});
