// The time a change has, and the work that must not end with it.
import { describe, expect, test } from "bun:test";
import { changeTime, inChangeTime, inOwnTime, untilChangeEnds } from "./change-time.ts";

describe("the time of a change", () => {
  test("ends no work that goes on without it, which has an end of its own", async () => {
    const seen = await inChangeTime(async () => {
      const own = inOwnTime(async () => {
        await Bun.sleep(60);
        return { over: changeTime()?.deadline.aborted, endsAt: changeTime()?.deadlineAt };
      });
      return { own: await own, over: changeTime()?.deadline.aborted };
    }, 20);
    expect(seen).toMatchObject({ own: { over: false }, over: true });
    expect(seen.own.endsAt).toBeGreaterThan(performance.now() + 1_000);
  });

  test("ends its wait for what others began, and not that work", async () => {
    let done = false;
    const others = Bun.sleep(80).then(() => (done = true));
    await inChangeTime(() => untilChangeEnds(others), 10);
    expect(done).toBe(false);
    await untilChangeEnds(others);
    expect(done).toBe(true);
  });

  test("passes on how the work it waits for failed", async () => {
    const failed = () => Promise.reject(new Error("refused"));
    await expect(inChangeTime(() => untilChangeEnds(failed()))).rejects.toThrow("refused");
    await expect(untilChangeEnds(failed())).rejects.toThrow("refused");
  });
});
