// What a PDS's getSession answer means for the email gate. pdsCall is the real one over a fake OAuth session, so the
// @atproto/api 0.32.7 Agent parses the PDS's JSON as it would in production.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../../domains/identity/index.ts";
import type { Logger } from "../../../shared/log/index.ts";
import { answerOf, createAccountEmail, createEmailCheck } from "./email-check.ts";
import { createPdsCall } from "./pds-call.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const quiet: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  logError: () => undefined,
};

function check(respond: () => Promise<Response>, timeoutMs?: number) {
  const ended: Did[] = [];
  const { pdsCall } = createPdsCall({
    client: { restore: async () => ({ fetchHandler: () => respond() }) },
    endSessions: async (did) => {
      ended.push(did);
    },
    tokenSetRemains: async () => false,
    log: quiet,
  });
  return { ask: createEmailCheck(pdsCall, timeoutMs), address: createAccountEmail(pdsCall, timeoutMs), ended };
}

const session = (fields: Record<string, unknown>) => async () =>
  Response.json({ did: DID, handle: "alice.example.com", ...fields });

describe("createEmailCheck", () => {
  test("reads emailConfirmed when the grant allows account:email", async () => {
    expect(await check(session({ email: "a@example.com", emailConfirmed: true })).ask(DID)).toBe("confirmed");
    expect(await check(session({ email: "a@example.com", emailConfirmed: false })).ask(DID)).toBe("unconfirmed");
  });

  test("a PDS that left the fields out is a grant without the scope", async () => {
    expect(await check(session({})).ask(DID)).toBe("unknown_scope");
  });

  test("an answer about another account is no answer", async () => {
    const other = async () => Response.json({ did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", handle: "b.example.com" });
    expect(await check(other).ask(DID)).toBe("unavailable");
  });

  test("a PDS error is unavailable; a dead grant is ended and ends its sessions", async () => {
    expect(await check(async () => new Response("no", { status: 502 })).ask(DID)).toBe("unavailable");
    const dead = check(async () => Response.json({ error: "InvalidToken" }, { status: 401 }));
    expect(await dead.ask(DID)).toBe("ended");
    expect(dead.ended).toEqual([DID]);
  });

  test("a PDS that does not answer in time is unavailable", async () => {
    const slow = check(() => new Promise(() => undefined), 50);
    expect(await slow.ask(DID)).toBe("unavailable");
  });
});

describe("createAccountEmail", () => {
  test("gives the address only once the PDS says it is confirmed", async () => {
    expect(await check(session({ email: "a@example.com", emailConfirmed: true })).address(DID)).toEqual({
      email: "a@example.com",
    });
    expect(await check(session({ email: "a@example.com", emailConfirmed: false })).address(DID)).toBe("unconfirmed");
    expect(await check(session({})).address(DID)).toBe("unknown_scope");
    expect(await check(session({ email: "not an address", emailConfirmed: true })).address(DID)).toBe("unavailable");
    expect(await check(() => new Promise(() => undefined), 50).address(DID)).toBe("unavailable");
  });
});

describe("answerOf", () => {
  test("maps every pdsCall outcome", () => {
    expect(answerOf({ kind: "ok", value: { did: DID, emailConfirmed: "yes" } }, DID)).toBe("unavailable");
    expect(answerOf({ kind: "scope_missing" }, DID)).toBe("unknown_scope");
    expect(answerOf({ kind: "auth_dead" }, DID)).toBe("ended");
    expect(answerOf({ kind: "transient", code: "pds_rate_limited" }, DID)).toBe("unavailable");
    expect(answerOf({ kind: "rejected", xrpcError: "AccountTakedown", status: 400 }, DID)).toBe("unavailable");
  });
});
