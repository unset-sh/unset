// What `handleError` writes to the log; the gate itself is tested on the built server (gate.test.ts).
import { beforeEach, expect, test, vi } from "vitest";
import { AppError } from "#lib/errors/index.ts";
import { handleError } from "./hooks.server.ts";

const logError = vi.hoisted(() => vi.fn());
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ log: { logError } }), startServices: vi.fn() }));
vi.mock("#lib/server/runtime.ts", () => ({
  config: { ORIGIN: "https://unset.test", TRUSTED_PROXY_MODE: "socket", TRUSTED_PROXY_CIDRS: [] },
}));
beforeEach(() => logError.mockReset());

const failed = (error: unknown, { method = "GET", gone = false } = {}) =>
  handleError({
    kind: "unknown",
    error,
    event: {
      locals: { reqId: "r" },
      request: new Request("https://unset.test/notifications", {
        method,
        signal: gone ? AbortSignal.abort() : new AbortController().signal,
      }),
    },
  } as unknown as Parameters<typeof handleError>[0]);

test("a page its reader left before it was ready is no error", async () => {
  for (const code of ["http.outcome_unknown", "service.unavailable"] as const)
    await failed(new AppError(code), { gone: true });
  expect(logError).not.toHaveBeenCalled();
});

test("an unanswered page somebody waits for, a change, and a fault of our own are errors", async () => {
  await failed(new AppError("http.outcome_unknown"));
  await failed(new AppError("http.outcome_unknown"), { method: "POST", gone: true });
  await failed(new TypeError("ours"), { gone: true });
  expect(logError).toHaveBeenCalledTimes(3);
});
