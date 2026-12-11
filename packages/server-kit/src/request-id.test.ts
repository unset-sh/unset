import { describe, expect, test } from "bun:test";
import {
  currentRequestId,
  defineLogger,
  REQUEST_ID_HEADER,
  requestIdHeaders,
  requestIdOf,
  withRequestId,
} from "./index.ts";

const createLogger = defineLogger(["http.request"], () => "internal.error");
const ID = "0f8e2b9c-4d1a-4e6f-9a3b-7c5d1e2f3a4b";
const OTHER = "5b1c7e0a-2f3d-4c8b-8e9f-1a2b3c4d5e6f";

function capture(requestId?: () => string | undefined) {
  const lines: string[] = [];
  const log = createLogger({
    service: "test",
    commit: "0".repeat(40),
    env: "test",
    write: (line) => lines.push(line),
    ...(requestId ? { requestId } : {}),
  });
  return { log, records: () => lines.map((line) => JSON.parse(line) as Record<string, unknown>) };
}

describe("request id", () => {
  test("keeps a well-formed incoming id and replaces anything else", () => {
    expect(requestIdOf(new Headers({ [REQUEST_ID_HEADER]: ID }))).toBe(ID);
    const replaced = requestIdOf(new Headers({ [REQUEST_ID_HEADER]: "alice@example.com" }));
    expect(replaced).not.toBe("alice@example.com");
    expect(replaced).toMatch(/^[0-9a-f-]{36}$/);
    expect(requestIdOf(new Headers())).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("takes only a random UUID, never an id that could carry a name, host or time", () => {
    for (const given of [
      "abcdefghijklmnopqrstuvwxyz",
      "web-1-2026-12-10T13-35-00",
      "0f8e2b9c-4d1a-1e6f-9a3b-7c5d1e2f3a4b",
      "0F8E2B9C-4D1A-4E6F-9A3B-7C5D1E2F3A4B",
    ])
      expect(requestIdOf(new Headers({ [REQUEST_ID_HEADER]: given }))).not.toBe(given);
  });

  test("is current inside withRequestId, across awaits, and gone outside", async () => {
    expect(currentRequestId()).toBeUndefined();
    await withRequestId(ID, async () => {
      await Promise.resolve();
      expect(currentRequestId()).toBe(ID);
      expect(requestIdHeaders()).toEqual({ [REQUEST_ID_HEADER]: ID });
    });
    expect(requestIdHeaders()).toEqual({});
  });

  test("every log line under a request carries its id unless the caller names one", () => {
    const { log, records } = capture();
    withRequestId(ID, () => {
      log.info("http.request");
      log.info("http.request", { reqId: OTHER });
    });
    log.info("http.request");
    expect(records().map((record) => record.reqId)).toEqual([ID, OTHER, undefined]);
  });

  test("a logger may read the request id from its own source", () => {
    const { log, records } = capture(() => ID);
    log.info("http.request");
    expect(records()[0]?.reqId).toBe(ID);
  });
});
