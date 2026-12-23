// When the check that tells a person speaks up (attention.ts): from which number on, only for what lasts, and never
// "all well" when the numbers are missing.
import { describe, expect, test } from "bun:test";
import { lasting, signsIn } from "./attention.ts";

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
    ["evidenceUnreportedS", 3_600, 3_601],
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
