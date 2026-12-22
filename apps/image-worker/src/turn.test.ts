import { heapStats } from "bun:jsc";
import { expect, test } from "bun:test";
import { createTurn } from "./turn.ts";

const never = new AbortController().signal;

test("turns_come_one_at_a_time_in_the_order_asked_and_ending_one_twice_changes_nothing", async () => {
  const turn = createTurn();
  const order: string[] = [];
  const first = await turn(never);
  const later = ["second", "third"].map(async (name) => {
    const done = await turn(never);
    order.push(name);
    // Long enough for a turn wrongly given to show up.
    await Bun.sleep(5);
    order.push(`${name} ends`);
    done?.();
  });
  order.push("first ends");
  first?.();
  first?.();
  await Promise.all(later);
  expect(order).toEqual(["first ends", "second", "second ends", "third", "third ends"]);
});

test("one_that_leaves_the_queue_holds_nobody_up", async () => {
  const turn = createTurn();
  const first = await turn(never);
  const gone = new AbortController();
  const leaving = turn(gone.signal);
  const next = turn(never);
  gone.abort();
  expect(await leaving).toBeUndefined();
  // The one behind it still waits for the turn in progress.
  await Bun.sleep(5);
  expect(Bun.peek.status(next)).toBe("pending");
  first?.();
  expect(await next).toBeFunction();
});

test("turns_that_ended_leave_nothing_behind", async () => {
  const turn = createTurn();
  const take = async (count: number) => {
    for (let index = 0; index < count; index += 1) (await turn(never))?.();
    Bun.gc(true);
    return heapStats().objectCount;
  };
  const before = await take(1_000);
  expect((await take(20_000)) - before).toBeLessThan(5_000);
});
