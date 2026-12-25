import { afterAll, beforeAll, describe, expect, jest, test } from "bun:test";
import { X509Certificate } from "node:crypto";
import { askProbe, CERT_WARN_DAYS, certificateDaysLeft, heartbeat, probeAnswer, watchCertificate } from "./index.ts";
import { testPki } from "./test-pki.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const pki = testPki("probe-");
let cert: string;
let validTo: number;

beforeAll(() => {
  pki.ca("probe-ca");
  pki.leaf("probe-leaf", "probe-ca", "basicConstraints=CA:FALSE\n");
  cert = pki.pem("probe-leaf.crt");
  validTo = Date.parse(new X509Certificate(cert).validTo);
});

afterAll(() => pki.remove());

describe("askProbe", () => {
  test("hands_on_what_the_probe_says_also_when_it_cannot_serve", async () => {
    const answer = probeAnswer(
      () => Promise.resolve(false),
      undefined,
      () => Promise.resolve({ queueAway: 1 }),
    );
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer });
    const port = Number(probe.port);
    expect(await askProbe(port)).toEqual({ status: 503, body: { status: "unavailable", queueAway: 1 } });
    await probe.stop(true);
    expect(await askProbe(port)).toBeUndefined();
  });
});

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

  test("a_process_that_cannot_serve_is_still_alive", async () => {
    let asked = 0;
    const answer = probeAnswer(() => {
      asked += 1;
      return Promise.reject(new Error("store down"));
    }, "not a certificate");
    const live = await answer(at("/health/live"));
    expect([live.status, await live.json(), asked]).toEqual([200, { status: "ok" }, 0]);
    expect((await answer(at("/health/live", "POST"))).status).toBe(404);
  });

  test("a_ready_that_throws_counts_as_down", async () => {
    const answer = probeAnswer(() => Promise.reject(new Error("store down")));
    expect((await answer(at("/health"))).status).toBe(503);
  });

  test("a_certificate_that_cannot_be_read_counts_as_down", async () => {
    const answer = probeAnswer(() => Promise.resolve(true), "not a certificate");
    const down = await answer(at("/health"));
    expect(down.status).toBe(503);
    expect(await down.json()).toEqual({ status: "unavailable" });
  });

  test("with_a_certificate_it_adds_the_days_left", async () => {
    const answer = probeAnswer(() => Promise.resolve(true), cert);
    expect(await (await answer(at("/health"))).json()).toEqual({
      status: "ok",
      certDaysLeft: certificateDaysLeft(cert),
    });
    expect(await (await probeAnswer(() => Promise.resolve(true))(at("/health"))).json()).toEqual({ status: "ok" });
  });

  test("a_process_that_begins_to_stop_while_its_counts_are_asked_is_down", async () => {
    let stopping = false;
    const answer = probeAnswer(
      () => Promise.resolve(true),
      undefined,
      () => Bun.sleep(5).then(() => ((stopping = true), { waiting: 3 })),
      () => stopping,
    );
    const down = await answer(at("/health"));
    expect([down.status, await down.json()]).toEqual([503, { status: "unavailable", waiting: 3 }]);
    expect((await answer(at("/health/live"))).status).toBe(200);
  });

  test("shows_counts_that_never_change_the_status", async () => {
    const shown = probeAnswer(
      () => Promise.resolve(true),
      undefined,
      () => Promise.resolve({ waiting: 3 }),
    );
    const answer = await shown(at("/health"));
    expect([answer.status, await answer.json()]).toEqual([200, { status: "ok", waiting: 3 }]);
    const failing = probeAnswer(
      () => Promise.resolve(true),
      undefined,
      () => Promise.reject(new Error("queue down")),
    );
    const without = await failing(at("/health"));
    expect([without.status, await without.json()]).toEqual([200, { status: "ok" }]);
  });

  test("answers_without_counts_that_take_over_a_second", async () => {
    const answer = probeAnswer(
      () => Promise.resolve(true),
      undefined,
      () => new Promise(() => undefined),
    );
    expect(await (await answer(at("/health"))).json()).toEqual({ status: "ok" });
  }, 3_000);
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

describe("certificateDaysLeft", () => {
  test("counts_whole_days_until_valid_to_and_goes_negative_after", () => {
    expect(certificateDaysLeft(cert, validTo - 30 * DAY_MS)).toBe(30);
    expect(certificateDaysLeft(cert, validTo - 30 * DAY_MS + 1)).toBe(29);
    expect(certificateDaysLeft(cert, validTo - 1)).toBe(0);
    expect(certificateDaysLeft(cert, validTo + DAY_MS)).toBe(-1);
  });

  test("refuses_what_is_not_a_certificate", () => {
    expect(() => certificateDaysLeft("not a certificate")).toThrow();
  });
});

describe("watchCertificate", () => {
  test("warns_at_start_only_within_the_warning_window", () => {
    const warned: number[] = [];
    watchCertificate(
      cert,
      (days) => warned.push(days),
      () => validTo - (CERT_WARN_DAYS + 1) * DAY_MS,
    )();
    expect(warned).toEqual([]);
    watchCertificate(
      cert,
      (days) => warned.push(days),
      () => validTo - CERT_WARN_DAYS * DAY_MS,
    )();
    expect(warned).toEqual([CERT_WARN_DAYS]);
  });

  test("checks_again_every_day_until_stopped", () => {
    jest.useFakeTimers();
    try {
      let clock = validTo - CERT_WARN_DAYS * DAY_MS;
      const warned: number[] = [];
      const stop = watchCertificate(
        cert,
        (days) => warned.push(days),
        () => clock,
      );
      expect(warned).toEqual([CERT_WARN_DAYS]);
      clock += DAY_MS;
      jest.advanceTimersByTime(DAY_MS);
      expect(warned).toEqual([CERT_WARN_DAYS, CERT_WARN_DAYS - 1]);
      stop();
      jest.advanceTimersByTime(DAY_MS);
      expect(warned).toHaveLength(2);
    } finally {
      jest.useRealTimers();
    }
  });
});
