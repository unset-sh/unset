import { describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import { BodyTooLargeError, readCapped, untilAbort } from "./index.ts";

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

  test.each([
    ["its_own", "24"],
    ["no", undefined],
    ["a_shorter", "1"],
    ["a_longer", "32"],
  ])("a_body_in_parts_that_declares_%s_length_is_read_whole_and_no_longer", async (_which, length) => {
    const parts = [Uint8Array.of(1, 2, 3), new Uint8Array(20).fill(4), Uint8Array.of(5)];
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        const part = parts.shift();
        if (part === undefined) controller.close();
        else controller.enqueue(part);
      },
    });
    const headers = new Headers(length === undefined ? {} : { "content-length": length });
    const bytes = await readCapped({ body, headers }, 32);
    expect([...bytes]).toEqual([1, 2, 3, ...Array<number>(20).fill(4), 5]);
    expect(bytes.buffer.byteLength).toBe(24);
  });

  test("a_body_longer_than_it_declares_is_not_copied_for_each_part", async () => {
    const sizes = new Set<number>();
    const set = spyOn(Uint8Array.prototype, "set").mockImplementation(function (this: Uint8Array) {
      sizes.add(this.byteLength);
    });
    try {
      const { message } = counted(1_000, 1_000);
      message.headers.set("content-length", "5");
      expect((await readCapped(message, 2_000_000)).byteLength).toBe(1_000_000);
    } finally {
      set.mockRestore();
    }
    // Each size is a new piece of memory the parts so far were copied to.
    expect(sizes.size).toBeLessThan(20);
  });

  // In a process of its own, where nothing else moves the reading.
  test("a_large_body_that_declares_its_length_is_held_once", async () => {
    const script = `
      const { readCapped } = await import(${JSON.stringify(join(import.meta.dirname, "read-capped.ts"))});
      const SIZE = 60_000_000;
      const peak = () => process.resourceUsage().maxRSS / 1e3;
      let left = SIZE;
      // Each part is let go once it is read, as a socket's are.
      const body = new ReadableStream({
        pull(controller) {
          if (left === 0) return controller.close();
          const size = Math.min(left, 500_000);
          left -= size;
          controller.enqueue(new Uint8Array(size).fill(7));
          if (left % 5_000_000 === 0) Bun.gc(true);
        },
      }, { highWaterMark: 0 });
      const before = peak();
      const bytes = await readCapped({ body, headers: new Headers({ "content-length": String(SIZE) }) }, SIZE);
      console.log(JSON.stringify({ size: bytes.byteLength, megabytes: peak() - before }));
    `;
    const run = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "inherit" });
    const { size, megabytes } = (await new Response(run.stdout).json()) as { size: number; megabytes: number };
    expect(size).toBe(60_000_000);
    expect(megabytes).toBeLessThan(90);
  });

  // In a process of its own, too. The memory asked for counts, touched or not.
  test("a_body_that_does_not_arrive_takes_no_room_for_what_it_declares", async () => {
    const script = `
      const { readCapped } = await import(${JSON.stringify(join(import.meta.dirname, "read-capped.ts"))});
      const { heapStats } = await import("bun:jsc");
      const held = () => (Bun.gc(true), heapStats().extraMemorySize);
      const SIZE = 60_000_000;
      const before = held();
      const stop = new AbortController();
      const readings = Array.from({ length: 5 }, () => {
        const body = new ReadableStream({ start: (controller) => controller.enqueue(new Uint8Array(10)) });
        return readCapped({ body, headers: new Headers({ "content-length": String(SIZE) }) }, SIZE, stop.signal).catch(() => 0);
      });
      await Bun.sleep(50);
      console.log(held() - before);
      stop.abort();
      await Promise.all(readings);
    `;
    const run = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "inherit" });
    expect(Number(await new Response(run.stdout).text())).toBeLessThan(5_000_000);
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

test("untilAbort gives up with the signal's reason, and work that fails afterwards is no unhandled rejection", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    const reason = new Error("too late");
    const failing = () => new Promise<void>((_, reject) => setTimeout(() => reject(new Error("work failed")), 5));
    expect(await failure(untilAbort(failing(), AbortSignal.abort(reason)))).toBe(reason);
    const stop = new AbortController();
    const given = failure(untilAbort(failing(), stop.signal));
    stop.abort(reason);
    expect(await given).toBe(reason);
    await Bun.sleep(30);
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});
