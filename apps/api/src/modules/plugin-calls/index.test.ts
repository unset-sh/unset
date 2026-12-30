import { describe, expect, test } from "bun:test";
import type { OperationResult } from "../../domains/plugins/index.ts";
import { MAX_CALLS_IN_FLIGHT, plugin } from "./index.ts";

const TOKEN = "t".repeat(43);
const post = (authorization?: string) =>
  new Request("http://core/plugin-calls", {
    method: "POST",
    headers: { "content-type": "application/json", ...(authorization === undefined ? {} : { authorization }) },
    body: JSON.stringify({ operation: "sh.unset.plugin.profile.read", input: { a: 1 } }),
  });

describe("a plugin's call to Core", () => {
  test("is refused without a run token as its bearer credential", async () => {
    const app = plugin({ call: async () => ({ ok: true, value: null }) });
    for (const authorization of [undefined, "Bearer short", `Basic ${TOKEN}`]) {
      const answer = await app.handle(post(authorization));
      expect(answer.status).toBe(401);
      expect(await answer.json()).toEqual({ ok: false, error: "denied" });
    }
  });

  test("passes the token, operation and input to the plugins domain and answers its result", async () => {
    const seen: unknown[] = [];
    const app = plugin({
      call: async (...args) => {
        seen.push(args);
        return { ok: true, value: "answer" };
      },
    });
    const answer = await app.handle(post(`Bearer ${TOKEN}`));
    expect(await answer.json()).toEqual({ ok: true, value: "answer" });
    expect(seen).toEqual([[TOKEN, "sh.unset.plugin.profile.read", { a: 1 }]]);
  });

  test("answers unavailable past the cap on calls in flight, or when the domain fails", async () => {
    const waiting: ((result: OperationResult) => void)[] = [];
    const app = plugin({ call: () => new Promise((resolve) => waiting.push(resolve)) });
    const held = Array.from({ length: MAX_CALLS_IN_FLIGHT }, () => app.handle(post(`Bearer ${TOKEN}`)));
    await Bun.sleep(0);
    const over = await app.handle(post(`Bearer ${TOKEN}`));
    expect(over.status).toBe(503);
    expect(await over.json()).toEqual({ ok: false, error: "unavailable" });
    for (const resolve of waiting) resolve({ ok: true, value: null });
    await Promise.all(held);
    const failing = plugin({ call: () => Promise.reject(new Error("down")) });
    expect(await (await failing.handle(post(`Bearer ${TOKEN}`))).json()).toEqual({ ok: false, error: "unavailable" });
  });

  test("a call that outlives its deadline still occupies its in-flight slot", async () => {
    const waiting: ((result: OperationResult) => void)[] = [];
    const app = plugin({ call: () => new Promise((resolve) => waiting.push(resolve)) }, 40);
    const held = Array.from({ length: MAX_CALLS_IN_FLIGHT }, () => app.handle(post(`Bearer ${TOKEN}`)));
    await Promise.all(held);
    const over = await app.handle(post(`Bearer ${TOKEN}`));
    expect(over.status).toBe(503);
    expect(await over.json()).toEqual({ ok: false, error: "unavailable" });
    for (const resolve of waiting) resolve({ ok: true, value: null });
  });
});
