import { expect, test } from "bun:test";
import { probeAnswer } from "@unset-sh/server-kit";
import { createServer } from "../serve.ts";
import { createReadiness } from "../shared/http/health/service.ts";
import { createLogger } from "../shared/log/index.ts";
import { testDeps } from "./test-deps/index.ts";

const log = createLogger({ service: "test", commit: "0".repeat(40), env: "test", write: () => {} });
const up = async () => true;
const down = async () => false;
const thrown = () => {
  throw new Error("down");
};
const stalled = () => new Promise<boolean>(() => undefined);
const all = { db: { ready: up }, authDatabase: { ready: up }, valkey: { ready: up } };

test.each([
  ["every client answers", up, 200, "ok"],
  ["one is down", down, 503, "unavailable"],
  ["one throws", thrown, 503, "unavailable"],
  ["one rejects", () => Promise.reject(new Error("down")), 503, "unavailable"],
  ["one is not heard in time", stalled, 503, "unavailable"],
])("GET /health when %s", async (_, ready, status, says) => {
  for (const client of ["db", "authDatabase", "valkey"] as const) {
    const app = createServer(testDeps({ ready: createReadiness({ ...all, [client]: { ready } }, 20).ready }), log);
    const response = await app.handle(new Request("http://backend/health"));
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ status: says });
  }
});

/** The two ways in, as main.ts gives them one readiness. */
function doors(probes: Parameters<typeof createReadiness>[0], withinMs?: number, joinedForMs?: number) {
  const { ready } = createReadiness(probes, withinMs, joinedForMs);
  const app = createServer(testDeps({ ready }), log);
  const probe = probeAnswer(ready);
  const asked = () => new Request("http://backend/health");
  return async () => (await Promise.all([app.handle(asked()), probe(asked())])).map(({ status }) => status);
}

test.each(["db", "authDatabase", "valkey"] as const)(
  "a stalled %s is asked once by all who wait, and anew once it has answered",
  async (client) => {
    const answers: PromiseWithResolvers<boolean>[] = [];
    const ready = () => {
      const answer = Promise.withResolvers<boolean>();
      answers.push(answer);
      return answer.promise;
    };
    const ask = doors({ ...all, [client]: { ready } }, 20);
    // The second pair comes after the first has been told no, while the check still runs.
    for (const _ of [1, 2]) expect(await ask()).toEqual([503, 503]);
    expect(answers).toHaveLength(1);
    answers[0]?.resolve(true);
    await Bun.sleep(0);
    // Its result is not kept: what counts now is the next check's.
    const next = ask();
    await Bun.sleep(0);
    expect(answers).toHaveLength(2);
    answers[1]?.reject(new Error("down"));
    expect(await next).toEqual([503, 503]);
  },
);

test("one login that is down does not have the other, stalled one asked again", async () => {
  let asked = 0;
  const waits = () => (++asked, stalled());
  const ask = doors({ ...all, db: { ready: waits }, authDatabase: { ready: thrown } });
  for (const _ of [1, 2, 3]) expect(await ask()).toEqual([503, 503]);
  expect(asked).toBe(1);
});

test("a check that never ends is given up, and the next one can find the API ready", async () => {
  let asked = 0;
  const ask = doors({ ...all, db: { ready: () => (++asked === 1 ? stalled() : up()) } }, 20, 300);
  expect(await ask()).toEqual([503, 503]);
  expect(await ask()).toEqual([503, 503]);
  expect(asked).toBe(1);
  await Bun.sleep(300);
  expect(await ask()).toEqual([200, 200]);
});

test.each([
  ["the stores", ["asked", "asked", "session", "counts"], [503, 503, 401]],
  ["the counts", ["ready", "ready", "session", "counts"], [200, 503, 401]],
])(
  "a process that stops while %s are asked is not ready, takes no more, and finishes the rest",
  async (slow, arrived, answered) => {
    const free = () => {
      const taken = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
      const { port } = taken;
      void taken.stop(true);
      return port;
    };
    const [api, probe] = [free(), free()];
    const at = (file: string) => JSON.stringify(new URL(file, import.meta.url).href);
    const code = `
    import { createServer, serve } from ${at("../serve.ts")};
    import { createReadiness } from ${at("../shared/http/health/service.ts")};
    import { testDeps } from ${at("./test-deps/index.ts")};
    import { createLogger } from ${at("../shared/log/index.ts")};
    const log = createLogger({ service: "test", commit: "a".repeat(40), env: "test", write: () => {} });
    const answer = Promise.withResolvers();
    process.on("message", () => answer.resolve(true));
    const waits = (what, said) => async () => {
      process.send(what);
      await answer.promise;
      return said;
    };
    const up = { ready: async () => true };
    const stores = ${slow === "the stores" ? "{ ready: () => answer.promise }" : "up"};
    const readiness = createReadiness({ db: stores, authDatabase: up, valkey: up }, 5_000);
    const ready = async () => {
      process.send("asked");
      const answered = await readiness.ready();
      process.send("ready");
      return answered;
    };
    const sessions = { current: waits("session", null) };
    const stopping = async () => void setTimeout(() => process.send("stopping"), 20);
    serve(
      createServer(testDeps({ ready, sessions }), log),
      { ...readiness, ready },
      log,
      { api: ${api}, probe: ${probe} },
      undefined,
      stopping,
      undefined,
      undefined,
      waits("counts", {}),
    );
    process.send("listening");
  `;
    const said: string[] = [];
    let more = Promise.withResolvers<void>();
    const child = Bun.spawn([process.execPath, "-e", code], {
      ipc: (word: string) => {
        said.push(word);
        more.resolve();
        more = Promise.withResolvers();
      },
      timeout: 6_000,
    });
    const ended = child.exited.then((exit) => Promise.reject(new Error(`ended with ${exit} after: ${said.join()}`)));
    ended.catch(() => undefined);
    const times = (words: readonly string[], word: string) => words.filter((each) => each === word).length;
    /** Waits until the child has said each of `words`, as often as it is among them. */
    const heard = async (...words: string[]) => {
      while (words.some((word) => times(said, word) < times(words, word))) await Promise.race([more.promise, ended]);
    };
    const ask = () =>
      Promise.all(
        [`${api}/health`, `${probe}/health`, `${api}/me/session`].map((url) =>
          fetch(`http://127.0.0.1:${url}`, { keepalive: false }).then(
            ({ status }) => status,
            () => "refused",
          ),
        ),
      );
    try {
      await heard("listening");
      const before = ask();
      await heard(...arrived);
      child.kill("SIGTERM");
      await heard("stopping");
      expect(await ask()).toEqual(["refused", "refused", "refused"]);
      child.send("answer");
      expect(await before).toEqual([...answered]);
      expect(await child.exited).toBe(0);
    } finally {
      child.kill("SIGKILL");
    }
  },
);
