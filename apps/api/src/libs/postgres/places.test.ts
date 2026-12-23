// Who gets one of a lock pool's connections, and who waits, when some of them wait on slow servers.
import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { type Places, places, type Share, takePlace } from "./lock.ts";

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

/** Asks for a place; `got` once it has one, `busy` once its time is up. */
function ask(on: Places, share?: Share) {
  const asked: { state: "waits" | "got" | "busy"; leave: () => void } = { state: "waits", leave: () => undefined };
  takePlace(on, 1_000, share).then(
    (leave) => Object.assign(asked, { state: "got", leave }),
    () => (asked.state = "busy"),
  );
  return asked;
}
const settle = async () => {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
};
const at = (...servers: string[]): Share => ({ servers, leaves: 0 });

test("a server has one place at a time, and the next of its own goes on when that is given back", async () => {
  const on = places(3);
  const [first, second, other] = [ask(on, at("one")), ask(on, at("one", "two")), ask(on, at("two"))];
  await settle();
  expect([first.state, second.state, other.state]).toEqual(["got", "waits", "got"]);
  first.leave();
  await settle();
  expect(second.state).toBe("waits");
  other.leave();
  await settle();
  expect(second.state).toBe("got");
});

test("work leaves the places it has to, and one who may take them passes those who wait", async () => {
  const on = places(2);
  const [first, second, last] = [ask(on, { servers: [], leaves: 1 }), ask(on, { servers: [], leaves: 1 }), ask(on)];
  await settle();
  expect([first.state, second.state, last.state]).toEqual(["got", "waits", "got"]);
  last.leave();
  await settle();
  expect(second.state).toBe("waits");
  first.leave();
  await settle();
  expect(second.state).toBe("got");
});

test("who waits too long is told so, and holds neither a place nor a server", async () => {
  const on = places(1);
  const first = ask(on, at("one"));
  const second = ask(on, at("two"));
  jest.advanceTimersByTime(1_000);
  await settle();
  expect(second.state).toBe("busy");
  first.leave();
  const third = ask(on, at("two"));
  await settle();
  expect(third.state).toBe("got");
});

test("a pool of one serves work that would leave a place", async () => {
  const only = ask(places(1), { servers: [], leaves: 2 });
  await settle();
  expect(only.state).toBe("got");
});
