// When the public records that wait to be read count as a backlog that does not shrink, minute by minute.
import { describe, expect, test } from "bun:test";
import { createBacklog } from "./index-backlog.ts";

/** For how many seconds it says it is behind after one count a minute. */
const behindAfter = (counts: readonly (number | undefined)[]) => {
  let now = 0;
  const backlog = createBacklog(() => now);
  for (const count of counts) {
    now += 60_000;
    backlog.counted(count);
  }
  return backlog.behindS();
};
const minutes = (length: number, count: (minute: number) => number | undefined) =>
  Array.from({ length }, (_, n) => count(n));

describe("behind", () => {
  test("a_number_that_only_grows_is_behind_since_it_was_small", () => {
    expect(behindAfter([0, 40, ...minutes(15, (n) => 500 * (n + 1))])).toBe(15 * 60);
  });

  test("one_that_stands_still_is_behind_too", () => {
    expect(behindAfter([3, ...minutes(20, () => 5_000)])).toBe(20 * 60);
  });

  test("a_few_are_never_a_backlog_however_long", () => {
    expect(behindAfter(minutes(60, () => 100))).toBe(0);
    expect(behindAfter(minutes(60, () => 101))).toBe(60 * 60);
  });

  test("a_large_one_that_is_worked_off_is_not_behind", () => {
    expect(behindAfter(minutes(30, (n) => Math.round(50_000 * 0.89 ** n)))).toBe(0);
    // Nor once it shrinks again after it grew for long.
    expect(behindAfter([...minutes(30, (n) => 1_000 * (n + 1)), 26_000])).toBe(0);
  });

  test("a_small_dip_on_the_way_up_is_no_progress", () => {
    expect(behindAfter([0, ...minutes(16, (n) => 20_000 + 1_000 * n - (n % 2) * 1_500)])).toBe(16 * 60);
  });

  test("a_count_that_is_not_told_is_no_progress", () => {
    expect(behindAfter([0, ...minutes(15, () => undefined)])).toBe(15 * 60);
    expect(behindAfter(minutes(15, () => undefined))).toBe(15 * 60);
    expect(behindAfter([...minutes(15, () => undefined), 0])).toBe(0);
  });
});
