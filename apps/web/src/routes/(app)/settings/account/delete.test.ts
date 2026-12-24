// Settings › Account's delete and cancel actions (+page.server.ts) over a stand-in backend: the typed confirmation is checked
// against the account the session belongs to, a refusal is the page's message, and a deletion drops the cookies and
// lands on the signed-out page.
import { isActionFailure, isRedirect } from "@sveltejs/kit";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Refusal } from "#lib/server/accounts/index.ts";
import type { Accounts } from "#lib/server/backend/accounts.ts";
import { messageOf } from "#lib/errors/index.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const TOKEN = "s".repeat(32);
/** What a browser keeps of a member and of a sign-in on its way. */
const SIGNED_IN = [
  "__Host-sid",
  "__Host-oauth_nonce",
  "__Host-login_target",
  "__Host-login_next",
  "__Host-agent_request",
  "__Host-chat_return",
];

let profile: Awaited<ReturnType<Accounts["profile"]>>;
let deleted: { ok: true; finished: boolean; recordsLeft: boolean } | Refusal;
let cancelled: { ok: true } | Refusal;
const calls: string[] = [];

vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({
    log: { info: () => undefined },
    accounts: {
      profile: async () => profile,
      deleteAccount: async (token: string, _deadline: AbortSignal, query: Record<string, string>) => {
        calls.push(["delete", token, ...Object.entries(query).map((each) => each.join("="))].join(" "));
        return deleted;
      },
      cancelDeletion: async (token: string, id: string) => {
        calls.push(`cancel ${id} ${token}`);
        return cancelled;
      },
    },
  }),
}));

// The form helpers sit beside the sign-in code, which reads the process configuration when loaded.
vi.mock("#lib/server/runtime.ts", () => ({ config: { UNSET_ENV: "test" } }));

const { actions } = await import("./+page.server.ts");

/** Runs the delete action with `confirm` typed; answers what it returned or threw, the cookies it dropped and headers. */
async function run(confirm: string, records?: string, begun?: string) {
  const dropped: string[] = [];
  const headers: Record<string, string> = {};
  const event = {
    request: new Request("http://web/settings/account?/delete", {
      method: "POST",
      body: new URLSearchParams({
        confirm,
        ...(records === undefined ? {} : { records }),
        ...(begun === undefined ? {} : { begun }),
      }),
    }),
    locals: { member: { did: DID, token: TOKEN }, deadline: AbortSignal.timeout(5_000) },
    cookies: { delete: (name: string) => dropped.push(name) },
    setHeaders: (set: Record<string, string>) => Object.assign(headers, set),
  };
  const outcome = await (actions.delete as (event: unknown) => Promise<unknown>)(event).catch(
    (thrown: unknown) => thrown,
  );
  return { outcome, dropped, headers };
}

beforeEach(() => {
  calls.length = 0;
  profile = { ok: true, profile: { did: DID, cid: "cid", handle: "alice.example.com" } };
  deleted = { ok: true, finished: true, recordsLeft: false };
});

describe("deleting the account", () => {
  test("the member's handle deletes it, drops the cookies and goes to the signed-out page", async () => {
    const { outcome, dropped, headers } = await run(" @Alice.example.com ");
    expect(calls).toEqual([`delete ${TOKEN}`]);
    expect(isRedirect(outcome) && [outcome.status, outcome.location]).toEqual([303, "/signed-out?deleted=1"]);
    expect(dropped).toEqual(SIGNED_IN);
    expect(headers).toEqual({ "clear-site-data": '"cache", "storage"' });
  });

  test("when unset may not delete all it saved, the next page is told so", async () => {
    for (const [finished, location] of [
      [true, "/signed-out?deleted=1&records=left"],
      [false, "/signed-out?deleted=soon&records=left"],
    ] as const) {
      deleted = { ok: true, finished, recordsLeft: true };
      const { outcome } = await run("alice.example.com", "delete");
      expect(isRedirect(outcome) && outcome.location).toBe(location);
    }
  });

  test("one that goes on without the member signs this browser out too, and says so", async () => {
    deleted = { ok: true, finished: false, recordsLeft: false };
    const { outcome, dropped } = await run("alice.example.com");
    expect(isRedirect(outcome) && outcome.location).toBe("/signed-out?deleted=soon");
    expect(dropped).toEqual(SIGNED_IN);
  });

  test("asked to, it deletes what unset saved on the member's PDS too", async () => {
    expect(isRedirect((await run("alice.example.com", "delete")).outcome)).toBe(true);
    expect(calls).toEqual([`delete ${TOKEN} records=delete`]);
  });

  test("it passes on that what is left stays, and nothing it does not know", async () => {
    await run("alice.example.com", "keep");
    await run("alice.example.com", "some");
    expect(calls).toEqual([`delete ${TOKEN} records=keep`, `delete ${TOKEN}`]);
  });

  test("it passes on what the page said of a deletion that has begun, and nothing it does not know", async () => {
    await run("alice.example.com", undefined, "no");
    await run("alice.example.com", "keep", "yes");
    await run("alice.example.com", undefined, "maybe");
    expect(calls).toEqual([`delete ${TOKEN} begun=no`, `delete ${TOKEN} records=keep begun=yes`, `delete ${TOKEN}`]);
  });

  test("anything but the account's own handle deletes nothing", async () => {
    for (const typed of ["", "bob.example.com", DID, "delete"]) {
      const { outcome, dropped } = await run(typed);
      expect(isActionFailure(outcome) && [outcome.status, outcome.data]).toEqual([
        400,
        { deleteError: messageOf("account.confirm_mismatch"), signInAgain: false, stepUp: false, changed: false },
      ]);
      expect(dropped).toEqual([]);
    }
    expect(calls).toEqual([]);
  });

  test("without a verified handle the DID is what confirms it", async () => {
    profile = { ok: true, profile: { did: DID, cid: "cid" } };
    expect(isActionFailure((await run("alice.example.com")).outcome)).toBe(true);
    expect(isRedirect((await run(DID)).outcome)).toBe(true);
  });

  test("a refusal keeps the session and says why; an old sign-in offers to sign in again", async () => {
    for (const code of [
      "account.sign_in_again",
      "account.delete_failed",
      "account.records_failed",
      "account.records_refused",
      "account.deletion_changed",
      "account.unavailable",
      "security.passkey_required",
    ] as const) {
      deleted = { ok: false, code };
      const { outcome, dropped } = await run("alice.example.com");
      expect(isActionFailure(outcome) && outcome.data).toEqual({
        deleteError: messageOf(code),
        signInAgain: code === "account.sign_in_again" || code === "account.records_refused",
        // The page's script runs the passkey step on this one, then sends the form again.
        stepUp: code === "security.passkey_required",
        changed: code === "account.deletion_changed",
      });
      expect(dropped).toEqual([]);
    }
  });

  test("a session that ended drops the cookie and goes to sign in", async () => {
    deleted = { ok: false, code: "login.session_ended", sessionEnded: true };
    const { outcome, dropped } = await run("alice.example.com");
    expect(isRedirect(outcome) && outcome.location).toBe("/login?error=login.session_ended");
    expect(dropped).toEqual(["__Host-sid"]);
  });
});

describe("cancelling a deletion request", () => {
  const cancel = (fields: Record<string, string>) =>
    (actions.cancelDeletion as (event: unknown) => Promise<unknown>)({
      request: new Request("http://web/settings/account?/cancelDeletion", {
        method: "POST",
        body: new URLSearchParams(fields),
      }),
      locals: { member: { did: DID, token: TOKEN }, deadline: AbortSignal.timeout(5_000) },
      cookies: { delete: () => undefined },
    });
  const gone = { requestError: messageOf("account.no_request") };

  test("cancels the one the page showed", async () => {
    cancelled = { ok: true };
    expect(await cancel({ request: "r1" })).toEqual({ cancelled: true });
    expect(calls).toEqual([`cancel r1 ${TOKEN}`]);
  });

  test("says so when that one is no longer pending, and asks for none when the form names none", async () => {
    cancelled = { ok: false, code: "account.no_request" };
    const refused = await cancel({ request: "r1" });
    expect(isActionFailure(refused) && refused.data).toEqual(gone);
    calls.length = 0;
    const unnamed = await cancel({});
    expect(isActionFailure(unnamed) && unnamed.data).toEqual(gone);
    expect(calls).toEqual([]);
  });
});
