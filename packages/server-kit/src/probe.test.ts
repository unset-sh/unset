import { describe, expect, test } from "bun:test";
import { heartbeat, probeAnswer } from "./index.ts";

describe("probeAnswer", () => {
  const at = (path: string, method = "GET") => new Request(`http://127.0.0.1${path}`, { method });

  test("answers_get_health_and_nothing_else", async () => {
    let ready = true;
    const answer = probeAnswer(() => Promise.resolve(ready));
    expect((await answer(at("/health"))).status).toBe(200);
    ready = false;
    const down = await answer(at("/health"));
    expect(down.status).toBe(503);
    expect(await down.json()).toEqual({ status: "unavailable" });
    expect((await answer(at("/health", "POST"))).status).toBe(404);
    expect((await answer(at("/me/session"))).status).toBe(404);
    expect((await answer(at("/health?x=1"))).status).toBe(503);
  });

  test("a_ready_that_throws_counts_as_down", async () => {
    const answer = probeAnswer(() => Promise.reject(new Error("store down")));
    expect((await answer(at("/health"))).status).toBe(503);
  });
});

describe("heartbeat", () => {
  test("is_fresh_until_max_age_passes_without_a_beat", () => {
    let clock = 1_000;
    const pulse = heartbeat(60_000, () => clock);
    expect(pulse.fresh()).toBe(true);
    clock += 59_999;
    expect(pulse.fresh()).toBe(true);
    clock += 1;
    expect(pulse.fresh()).toBe(false);
  });

  test("a_beat_makes_it_fresh_again", () => {
    let clock = 0;
    const pulse = heartbeat(1_000, () => clock);
    clock = 5_000;
    expect(pulse.fresh()).toBe(false);
    pulse.beat();
    expect(pulse.fresh()).toBe(true);
    clock = 5_999;
    expect(pulse.fresh()).toBe(true);
    clock = 6_000;
    expect(pulse.fresh()).toBe(false);
  });
});
