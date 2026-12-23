// The time a change has, and the work that must not end with it.
import { describe, expect, test } from "bun:test";
import { changeTime, inChangeTime, inOwnTime, inReadTime, untilChangeEnds, withinTime } from "./change-time.ts";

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

describe("the time of a read", () => {
  const late = () => "late" as const;

  test("is what everything in it shares, and a change in it gets no more", async () => {
    const seen = await inReadTime(
      async () => ({
        read: changeTime()?.deadlineAt,
        change: await inChangeTime(async () => changeTime()?.deadlineAt),
      }),
      late,
      1_000,
    );
    expect(seen).not.toBe("late");
    if (seen === "late") return;
    expect(seen.read).toBeLessThanOrEqual(performance.now() + 1_000);
    expect(seen.change).toBe(seen.read);
  });

  test("ends one that hangs, one that fails because its time is over, and one that holds up the process", async () => {
    const began = performance.now();
    expect(await inReadTime(() => new Promise<never>(() => undefined), late, 20)).toBe("late");
    expect(performance.now() - began).toBeLessThan(500);
    const stopped = () =>
      new Promise<never>((_, reject) => {
        const over = changeTime()?.deadline;
        over?.addEventListener("abort", () => reject(new Error("stopped")));
      });
    expect(await inReadTime(stopped, late, 20)).toBe("late");
    // Nothing else runs meanwhile, so no timer has fired when the result is there.
    const busy = async () => {
      const until = performance.now() + 40;
      while (performance.now() < until);
      return "a result";
    };
    expect(await inReadTime(busy, late, 20)).toBe("late");
  });

  test("passes on a result and a failure that come in time", async () => {
    expect(await inReadTime(async () => "a result", late, 1_000)).toBe("a result");
    await expect(inReadTime(() => Promise.reject(new Error("refused")), late, 1_000)).rejects.toThrow("refused");
  });

  test("ends a call before the call's own time is over, and not without one", async () => {
    const over = async (ms: number) => {
      const signal = withinTime(ms);
      await Bun.sleep(40);
      return signal.aborted;
    };
    expect(
      await inReadTime(
        async () => {
          const signal = withinTime(10_000);
          return new Promise((resolve) => signal.addEventListener("abort", () => resolve(undefined)));
        },
        late,
        20,
      ),
    ).toBe("late");
    expect(await over(10_000)).toBe(false);
    expect(await over(10)).toBe(true);
  });
});
