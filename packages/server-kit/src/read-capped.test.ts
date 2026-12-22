import { describe, expect, test } from "bun:test";
import { BodyTooLargeError, readCapped } from "./index.ts";

const failure = (reading: Promise<unknown>) =>
  reading.then(
    () => undefined,
    (error: unknown) => error,
  );
const chunk = (size: number) => new Uint8Array(size).fill(7);

function counted(chunks: number, size: number) {
  const seen = { pulled: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (seen.pulled === chunks) return controller.close();
      seen.pulled += 1;
      controller.enqueue(chunk(size));
    },
    cancel() {
      seen.cancelled = true;
    },
  });
  return { message: { body, headers: new Headers() }, seen };
}

describe("readCapped", () => {
  test("reads_a_body_up_to_and_including_the_cap", async () => {
    const bytes = await readCapped(new Response(chunk(16)), 16);
    expect(bytes).toEqual(chunk(16));
  });

  test("reads_a_missing_body_as_empty", async () => {
    expect(await readCapped(new Response(null, { status: 204 }), 1)).toEqual(new Uint8Array(0));
  });

  test("refuses_a_declared_length_over_the_cap_before_reading", async () => {
    const { message, seen } = counted(4, 8);
    const declared = { body: message.body, headers: new Headers({ "content-length": "33" }) };
    expect(await failure(readCapped(declared, 32))).toBeInstanceOf(BodyTooLargeError);
    expect(seen.pulled).toBeLessThanOrEqual(1);
    expect(seen.cancelled).toBe(true);
  });

  test("refuses_a_stream_over_the_cap_and_never_reads_it_fully", async () => {
    const { message, seen } = counted(1_000, 1_024);
    const error = await failure(readCapped(message, 4_096));
    expect(error).toBeInstanceOf(BodyTooLargeError);
    expect((error as Error).message).toBe("body exceeds 4096 bytes");
    expect(seen.pulled).toBeLessThan(10);
    expect(seen.cancelled).toBe(true);
  });

  test("ignores_a_declared_length_that_understates_the_body", async () => {
    const response = new Response(chunk(64), { headers: { "content-length": "1" } });
    expect(await failure(readCapped(response, 32))).toBeInstanceOf(BodyTooLargeError);
  });

  test("rejects_with_the_signal_reason_when_aborted_mid_read", async () => {
    const stalled = new ReadableStream<Uint8Array>({ pull: () => new Promise(() => undefined) });
    const stop = new AbortController();
    const reading = readCapped({ body: stalled, headers: new Headers() }, 1_024, stop.signal);
    const reason = new Error("stop");
    stop.abort(reason);
    expect(await failure(reading)).toBe(reason);
  });

  test("gives_the_signal_reason_as_it_is_even_when_it_is_no_error", async () => {
    const stalled = new ReadableStream<Uint8Array>({ pull: () => new Promise(() => undefined) });
    const stop = new AbortController();
    const reading = readCapped({ body: stalled, headers: new Headers() }, 1_024, stop.signal);
    stop.abort("shutting down");
    expect(await failure(reading)).toBe("shutting down");
  });

  test("an_abort_during_the_last_read_is_not_a_success", async () => {
    const stop = new AbortController();
    const last = {
      pull(controller: ReadableStreamDefaultController<Uint8Array>) {
        stop.abort(new Error("stop"));
        controller.close();
      },
    };
    const body = new ReadableStream<Uint8Array>(last, { highWaterMark: 0 }); // asked only once it is read
    expect(await failure(readCapped({ body, headers: new Headers() }, 8, stop.signal))).toBe(stop.signal.reason);
  });

  test.each([
    ["declared", { "content-length": "99999999999999999999" }],
    ["streamed", {}],
  ])("a_refused_body_whose_cancel_never_ends_does_not_hold_up_the_refusal (%s)", async (_how, headers) => {
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => controller.enqueue(chunk(64)),
      cancel: () => new Promise(() => undefined),
    });
    expect(await failure(readCapped({ body, headers: new Headers(headers) }, 32))).toBeInstanceOf(BodyTooLargeError);
  });

  test("leaves_the_body_unlocked_after_success_and_after_failure", async () => {
    const [short, long] = [new Response(chunk(8)), new Response(chunk(64))];
    await readCapped(short, 32);
    await failure(readCapped(long, 32));
    expect([short.body?.locked, long.body?.locked]).toEqual([false, false]);
  });

  test("refuses_a_cap_that_is_no_number_of_bytes_and_takes_zero_as_empty_only", async () => {
    for (const cap of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
      expect(await failure(readCapped(new Response("x"), cap)), String(cap)).toBeInstanceOf(RangeError);
    }
    expect(await readCapped(new Response(""), 0)).toHaveLength(0);
    expect(await failure(readCapped(new Response("x"), 0))).toBeInstanceOf(BodyTooLargeError);
  });

  test("a_body_nobody_will_read_is_told_so_also_when_the_signal_aborted_before_the_read", async () => {
    let told: unknown;
    const body = new ReadableStream<Uint8Array>({
      cancel: (reason) => {
        told = reason ?? "told";
      },
    });
    await failure(readCapped({ body, headers: new Headers() }, 8, AbortSignal.abort()));
    expect(told).toBeDefined();
  });

  test("rejects_at_once_when_the_signal_has_already_aborted", async () => {
    const reason = new Error("gone");
    expect(await failure(readCapped(new Response(chunk(1)), 8, AbortSignal.abort(reason)))).toBe(reason);
  });
});
