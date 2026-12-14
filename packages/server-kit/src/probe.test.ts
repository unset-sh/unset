import { describe, expect, test } from "bun:test";
import { heartbeat, serveProbe } from "./index.ts";

describe("serveProbe", () => {
  test("answers_health_on_loopback_in_plain_http_and_nothing_else", async () => {
    let ready = true;
    const probe = await serveProbe(() => Promise.resolve(ready), 0);
    try {
      const at = `http://127.0.0.1:${probe.port}`;
      expect((await fetch(`${at}/health`)).status).toBe(200);
      ready = false;
      const down = await fetch(`${at}/health`);
      expect(down.status).toBe(503);
      expect(await down.json()).toEqual({ status: "unavailable" });
      expect((await fetch(`${at}/health`, { method: "POST" })).status).toBe(404);
      expect((await fetch(`${at}/me/session`)).status).toBe(404);
      expect((await fetch(`${at}/health?x=1`)).status).toBe(503);
      expect(probe.hostname).toBe("127.0.0.1");
    } finally {
      await probe.stop();
    }
  });

  test("a_port_in_use_rejects", async () => {
    const first = await serveProbe(() => Promise.resolve(true), 0);
    try {
      const second = await serveProbe(() => Promise.resolve(true), first.port).then(
        () => "listening",
        () => "refused",
      );
      expect(second).toBe("refused");
    } finally {
      await first.stop();
    }
  });

  test("a_ready_that_throws_counts_as_down", async () => {
    const probe = await serveProbe(() => Promise.reject(new Error("store down")), 0);
    try {
      expect((await fetch(`http://127.0.0.1:${probe.port}/health`)).status).toBe(503);
    } finally {
      await probe.stop();
    }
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
