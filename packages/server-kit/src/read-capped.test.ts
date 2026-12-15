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

  test("rejects_at_once_when_the_signal_has_already_aborted", async () => {
    const reason = new Error("gone");
    expect(await failure(readCapped(new Response(chunk(1)), 8, AbortSignal.abort(reason)))).toBe(reason);
  });
});
