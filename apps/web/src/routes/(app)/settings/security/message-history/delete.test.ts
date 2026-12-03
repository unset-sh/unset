// The message history delete action (+page.server.ts) over a stand-in backend: a refusal asking for the passkey step
// says so, a missing passkey is said plainly, and a deletion answers `deleted`.
import { isActionFailure } from "@sveltejs/kit";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Refusal } from "#lib/server/accounts/index.ts";
import { messageOf } from "#lib/errors/index.ts";

let answer: { ok: true } | Refusal;

vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({ accounts: { deleteChatHistory: async () => answer } }),
}));
vi.mock("#lib/server/runtime.ts", () => ({ config: { UNSET_ENV: "test" } }));

const { actions } = await import("./+page.server.ts");

const run = () =>
  (actions.delete as (event: unknown) => Promise<unknown>)({
    locals: {
      member: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", token: "s".repeat(32) },
      deadline: AbortSignal.timeout(5_000),
    },
    cookies: { delete: () => undefined },
  });

beforeEach(() => {
  answer = { ok: true };
});

describe("deleting message history", () => {
  test("deletes it", async () => {
    expect(await run()).toEqual({ deleted: true });
  });

  test("asks for the passkey step, and says a missing passkey plainly", async () => {
    answer = { ok: false, code: "security.passkey_required" };
    const stepUp = await run();
    expect(isActionFailure(stepUp) && stepUp.data).toEqual({
      error: messageOf("security.passkey_required"),
      stepUp: true,
    });
    answer = { ok: false, code: "chat.history_needs_passkey" };
    const missing = await run();
    expect(isActionFailure(missing) && missing.data).toEqual({
      error: messageOf("chat.history_needs_passkey"),
      stepUp: false,
    });
  });
});
