// When the check that tells a person speaks up (attention.ts): from which number on, only for what lasts, and never
// "all well" when the numbers are missing.
import { describe, expect, test } from "bun:test";
import { type Asked, askedIn, lasting, lastingAt, signsIn } from "./attention.ts";

const WELL = {
  ...{ status: "ok", certDaysLeft: 60, queueAway: 0, jobsExhausted: 0, pagesOldestS: 0, graphOldestS: 0 },
  ...{ grantsOverdue: 0, leftoversOverdue: 0 },
};
const READS = { status: "ok", indexReader: 1, indexSilentS: 3, indexFailing: 0, indexBehindS: 0 };
const [ONE, TWO, READER] = ["api:api:1", "api:api:2", "indexer:indexer:1"].map(askedIn) as [Asked, Asked, Asked];
const READING_API = askedIn("api:reading-api:2");
const names = (body: Record<string, unknown>, status = 200) => [...signsIn({ status, body }).keys()];

describe("signs", () => {
  test("a_healthy_api_and_a_healthy_indexer_need_nobody", () => {
    expect(names(WELL)).toEqual([]);
    expect(names({ ...READS, indexWaiting: 500 })).toEqual([]);
  });

  test.each([
    ["pagesOldestS", 3_600, 3_601],
    ["graphOldestS", 3_600, 3_601],
    ["jobsExhausted", 0, 1],
    ["queueAway", 0, 1],
    ["evidenceUnreportedS", 3_600, 3_601],
    ["grantsOverdue", 0, 1],
    ["leftoversOverdue", 0, 1],
    ["indexSilentS", 899, 900],
    ["indexFailing", 0, 1],
    ["indexBehindS", 899, 900],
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

  test("one_number_that_a_kind_of_service_always_gives_is_missed_when_it_is_gone", () => {
    const { graphOldestS: _gone, ...without } = WELL;
    const said = (body: Record<string, unknown>, kind: "api" | "indexer") => [...signsIn({ status: 200, body }, kind)];
    expect(said(WELL, "api")).toEqual([]);
    expect(said(READS, "indexer")).toEqual([]);
    expect(said(without, "api")).toEqual([["numbers", "numbers: graphOldestS not in the health answer"]]);
    for (const gone of ["indexFailing", "indexBehindS"])
      expect(said({ ...READS, [gone]: undefined }, "indexer").map(([name]) => name)).toEqual(["numbers"]);
    // Nobody counts the jobs of a queue that is away.
    expect(said({ ...WELL, queueAway: 1, jobsExhausted: undefined }, "api").map(([name]) => name)).toEqual([
      "queueAway",
    ]);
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

  test("something_else_wrong_at_every_look_is_not_well", async () => {
    const { told, looks } = looking([
      { ...WELL, queueAway: 1 },
      { ...WELL, pagesOldestS: 4_000 },
      { ...WELL, queueAway: 1 },
      { ...WELL, pagesOldestS: 4_060 },
    ]);
    expect(await told).toEqual(["pagesOldestS: 4060, a change to a page has waited for over an hour"]);
    expect(looks()).toBe(4);
    // One look without any sign is enough.
    const passed = looking([{ ...WELL, queueAway: 1 }, { ...WELL, pagesOldestS: 4_000 }, WELL]);
    expect(await passed.told).toEqual([]);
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
    const ask = answers({ "10.0.0.1": WELL, "10.0.0.2": { ...WELL, queueAway: 1 }, "10.0.0.3": READS });
    const told = await lastingAt([TWO, READER], 8081, none, (name) => Promise.resolve(copies[name] ?? []), ask);
    expect(told).toEqual(["api: queueAway: 1, the queue does not answer: no uploads and no background jobs"]);
  });

  test("where_the_api_reads_the_public_records_one_of_its_copies_must", async () => {
    const waits = { ...WELL, indexReader: 0, indexSilentS: 0, indexFailing: 0, indexBehindS: 0 };
    const told = (one: Record<string, unknown>, two: Record<string, unknown>) =>
      lastingAt(
        [READING_API],
        8081,
        none,
        () => Promise.resolve(["10.0.0.1", "10.0.0.2"]),
        answers({ "10.0.0.1": one, "10.0.0.2": two }),
        none,
      );
    expect(await told(waits, { ...WELL, ...READS })).toEqual([]);
    expect(await told(waits, waits)).toEqual(["api: indexReader: 0, no copy reads the public records"]);
    expect(await told(waits, { ...WELL, ...READS, indexSilentS: 900 })).toEqual([
      "api: indexSilentS: 900, the reader of public records has not answered for 15 minutes",
    ]);
    expect(await told(waits, { ...WELL, ...READS, indexWaiting: 7_000, indexBehindS: 1_200 })).toEqual([
      "api: indexBehindS: 1200, the public records that wait to be read have not become fewer for 15 minutes",
    ]);
    // One that was given neither Tap nor its password says nothing of the index.
    expect((await told(WELL, { ...WELL, ...READS })).join()).toContain(
      "indexSilentS, indexFailing, indexBehindS not in the health",
    );
  });

  test("an_indexer_that_only_waits_for_its_turn_is_a_sign", async () => {
    const ask = answers({ "10.0.0.3": { ...READS, indexReader: 0, indexSilentS: 0 } });
    expect(await lastingAt([READER], 8081, none, () => Promise.resolve(["10.0.0.3"]), ask, none)).toEqual([
      "indexer: indexReader: 0, no copy reads the public records",
    ]);
  });

  test("a_pod_whose_way_is_not_open_yet_still_sees_the_sign_at_its_first_look", async () => {
    let asked = 0;
    const ask = () => {
      asked += 1;
      return Promise.resolve(asked === 1 ? undefined : { status: 200, body: { ...WELL, queueAway: 1 } });
    };
    const told = await lastingAt([ONE], 8081, none, () => Promise.resolve(["10.0.0.1"]), ask, none);
    expect(told).toEqual(["api: queueAway: 1, the queue does not answer: no uploads and no background jobs"]);
  });

  test("a_service_with_no_copy_is_a_sign_and_one_that_comes_back_is_none", async () => {
    expect(await lastingAt([ONE], 8081, none, () => Promise.resolve([]), answers({}), none)).toEqual([
      "api: copies: 0 of 1 are there",
      "api: health: no answer",
    ]);
    let asked = 0;
    const later = () => Promise.resolve((asked += 1) > 1 ? ["10.0.0.1"] : []);
    expect(await lastingAt([ONE], 8081, none, later, answers({ "10.0.0.1": WELL }), none)).toEqual([]);
  });

  test("a_copy_that_stays_away_is_a_sign_though_the_others_are_well", async () => {
    const ask = answers({ "10.0.0.1": WELL });
    expect(await lastingAt([TWO], 8081, none, () => Promise.resolve(["10.0.0.1"]), ask, none)).toEqual([
      "api: copies: 1 of 2 are there",
    ]);
    expect(() => askedIn("api")).toThrow();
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
