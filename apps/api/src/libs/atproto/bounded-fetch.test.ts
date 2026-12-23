// The fetch wrapper refuses an oversized atproto body before anybody parses it.
import { describe, expect, test } from "bun:test";
import { BodyTooLargeError } from "@unset-sh/server-kit";
import { NetGuardError } from "../egress/index.ts";
import { ATPROTO_RESPONSE_MAX_BYTES, boundAtprotoFetch, boundFileFetch } from "./bounded-fetch.ts";

const URL_PDS = "https://pds.example.com/.well-known/oauth-protected-resource";

describe("boundAtprotoFetch", () => {
  test("oversized_body_is_refused_before_it_is_parsed", async () => {
    let parsed = 0;
    const original = JSON.parse;
    JSON.parse = ((text: string, reviver?: (key: string, value: unknown) => unknown) => {
      parsed += 1;
      return original(text, reviver) as unknown;
    }) as typeof JSON.parse;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(ATPROTO_RESPONSE_MAX_BYTES + 1));
        controller.close();
      },
    });
    const response = new Response(stream, { status: 200, headers: { "content-type": "application/json" } });
    const fetch = boundAtprotoFetch(async () => response);
    try {
      await expect(fetch(URL_PDS)).rejects.toBeInstanceOf(BodyTooLargeError);
      expect(parsed).toBe(0);
    } finally {
      JSON.parse = original;
    }
  });

  test("a_body_the_egress_guard_finds_too_large_reads_the_same", async () => {
    const refuse = (code: "egress.too_large" | "egress.connect") =>
      boundAtprotoFetch(() => Promise.reject(new NetGuardError(code)));
    await expect(refuse("egress.too_large")(URL_PDS)).rejects.toBeInstanceOf(BodyTooLargeError);
    await expect(refuse("egress.connect")(URL_PDS)).rejects.toBeInstanceOf(NetGuardError);
  });

  test("declared_length_over_the_cap_is_refused_before_parse", async () => {
    let pulls = 0;
    let parsed = 0;
    const original = JSON.parse;
    JSON.parse = ((text: string, reviver?: (key: string, value: unknown) => unknown) => {
      parsed += 1;
      return original(text, reviver) as unknown;
    }) as typeof JSON.parse;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(1024));
      },
    });
    const response = new Response(stream, {
      status: 200,
      headers: { "content-type": "application/json", "content-length": String(ATPROTO_RESPONSE_MAX_BYTES + 1) },
    });
    const fetch = boundAtprotoFetch(async () => response);
    try {
      await expect(fetch(URL_PDS)).rejects.toBeInstanceOf(BodyTooLargeError);
      // Cancelling may start the stream. It must not drain it, and it must not parse it.
      expect(pulls).toBeLessThan(5);
      expect(parsed).toBe(0);
    } finally {
      JSON.parse = original;
    }
  });

  test("a_body_at_the_cap_is_returned_unparsed", async () => {
    const bytes = new Uint8Array(ATPROTO_RESPONSE_MAX_BYTES);
    const fetch = boundAtprotoFetch(async () => new Response(bytes));
    const response = await fetch(URL_PDS);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  });

  test("json_nested_deeper_than_any_record_needs_is_refused_and_brackets_in_text_do_not_count", async () => {
    const read = (body: string | Uint8Array<ArrayBuffer>) =>
      boundAtprotoFetch(async () => new Response(body))(URL_PDS).then((response) => response.text());
    const nested = (levels: number) => `${'{"a":['.repeat(levels / 2)}${"]}".repeat(levels / 2)}`;
    expect(await read(nested(100))).toBe(nested(100));
    await expect(read(nested(102))).rejects.toThrow("nested");
    await expect(read(`\uFEFF \n${nested(102)}`)).rejects.toThrow("nested");
    const flat = JSON.stringify({ text: `${"[".repeat(500)}\\"${"{".repeat(500)}`, list: Array(500).fill([{}]) });
    expect(await read(flat)).toBe(flat);
    // A file is no JSON, whatever its bytes say.
    const file = new Uint8Array(1_000).fill(0x5b);
    file.set([0xff, 0xd8, 0xff]);
    expect(await read(file)).toHaveLength(1_000);
  });
});

describe("boundFileFetch", () => {
  test("a file is over the cap of other answers and is never looked into; an error in its place is", async () => {
    const large = new Uint8Array(ATPROTO_RESPONSE_MAX_BYTES + 1).fill(0x5b);
    const read = (status: number) => boundFileFetch(async () => new Response(large, { status }))(URL_PDS);
    expect(await (await read(200)).arrayBuffer()).toHaveProperty("byteLength", large.length);
    await expect(read(400)).rejects.toBeInstanceOf(BodyTooLargeError);
  });
});
