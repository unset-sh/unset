import { expect, test } from "bun:test";
import { attempt, awaitPolicy, type Seen } from "./await-policy.ts";

/** Runs the wait against `answers`, one for each try in order; the last one repeats. Stops it after `tries`. */
async function waited(answers: Seen[], tries = 40) {
  let asked = 0;
  const targets: string[] = [];
  const done = awaitPolicy(["node:10250", "api:443"], {
    attempt: (target) => {
      targets.push(target);
      asked += 1;
      return Promise.resolve(answers[Math.min(asked, answers.length) - 1] ?? "silent");
    },
    pause: () => (asked < tries ? Promise.resolve() : Promise.reject(new Error("still waiting"))),
  });
  const ended = await done.then(
    () => "started",
    (error: Error) => error.message,
  );
  return { ended, asked, targets };
}

test("starts once both addresses have refused three times running", async () => {
  expect(await waited(["refused"])).toEqual({
    ended: "started",
    asked: 6,
    targets: ["node:10250", "api:443", "node:10250", "api:443", "node:10250", "api:443"],
  });
});

test("an open port starts the count again", async () => {
  expect((await waited(["refused", "refused", "refused", "refused", "refused", "open", "refused"])).asked).toBe(12);
});

test("never starts while a port stays open, or while nothing answers", async () => {
  expect((await waited(["open"])).ended).toBe("still waiting");
  expect((await waited(["silent"])).ended).toBe("still waiting");
});

test("silence neither proves nor disproves the rules", async () => {
  expect((await waited(["refused", "silent", "refused", "silent", "refused", "silent", "refused"])).asked).toBe(12);
});

test("tells an open port from a closed one, and an unreachable name from both", async () => {
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  expect(await attempt(`127.0.0.1:${server.port}`)).toBe("open");
  server.stop(true);
  expect(await attempt(`127.0.0.1:${server.port}`)).toBe("refused");
  expect(await attempt("no-such-host.invalid:443")).toBe("silent");
});

test.each(["", ":10250", "127.0.0.1:1 :443"])(
  "a run with the addresses %j fails instead of starting",
  async (FORBIDDEN) => {
    const run = Bun.spawn([process.execPath, "--no-env-file", `${import.meta.dir}/await-policy.ts`], {
      env: { FORBIDDEN },
      stdout: "ignore",
      stderr: "ignore",
    });
    expect(await run.exited).not.toBe(0);
  },
);
