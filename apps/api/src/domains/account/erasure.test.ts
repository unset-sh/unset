import { describe, expect, test } from "bun:test";
import type { ChatAccount, Localpart } from "../chat/account.ts";
import type { Did } from "../identity/index.ts";
import { type ErasedMember, ErasureIncomplete, type ErasurePorts, eraseMember } from "./erasure.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const LOCAL = "abcdefghijklmnopqrstuvwx" as Localpart;
const MEMBER: ErasedMember = { userId: "00000000-0000-4000-8000-000000000001", did: DID, sessionIds: [] };

/** Ports that record each call in order; `fail` names the step whose port throws. */
function ports(chat: ChatAccount | null, options: { fail?: string; deactivated?: boolean; noChat?: true } = {}) {
  const calls: string[] = [];
  const run = (name: string) => {
    calls.push(name);
    if (options.fail === name) throw new Error(`${name} down`);
  };
  const given: ErasurePorts = {
    chatAccounts: { find: async () => chat },
    deactivateChat: options.noChat
      ? undefined
      : async (localpart) => {
          run(`deactivate ${localpart}`);
          return options.deactivated ?? true;
        },
    rows: { forget: async () => run("rows") },
    endGrant: async () => run("grant"),
    facts: { forgetMember: async () => run("facts") },
  };
  return { given, calls };
}

const stepOf = (promise: Promise<void>) =>
  promise.then(
    () => "done",
    (error: unknown) => (error instanceof ErasureIncomplete ? error.step : "other"),
  );
const deadline = () => AbortSignal.timeout(1_000);

describe("eraseMember", () => {
  test("deactivates chat, then forgets the rows, ends the grant and retracts the facts, in that order", async () => {
    const { given, calls } = ports({ localpart: LOCAL, state: "ready" });
    expect(await stepOf(eraseMember(given, MEMBER, deadline()))).toBe("done");
    expect(calls).toEqual([`deactivate ${LOCAL}`, "rows", "grant", "facts"]);
  });

  test("a member with no chat account, or one already deleted, needs no chat-admin", async () => {
    for (const chat of [null, { localpart: LOCAL, state: "deleted" } as const]) {
      const { given, calls } = ports(chat, { noChat: true });
      expect(await stepOf(eraseMember(given, MEMBER, deadline()))).toBe("done");
      expect(calls).toEqual(["rows", "grant", "facts"]);
    }
  });

  test("a chat account chat-admin did not deactivate, or cannot be asked about, stops before anything else", async () => {
    for (const options of [{ deactivated: false }, { noChat: true as const }]) {
      const { given, calls } = ports({ localpart: LOCAL, state: "pending" }, options);
      expect(await stepOf(eraseMember(given, MEMBER, deadline()))).toBe("chat");
      expect(calls.filter((call) => !call.startsWith("deactivate"))).toEqual([]);
    }
  });

  test("a failed step names itself and nothing after it runs", async () => {
    for (const [fail, ran] of [
      ["rows", [`deactivate ${LOCAL}`, "rows"]],
      ["grant", [`deactivate ${LOCAL}`, "rows", "grant"]],
      ["facts", [`deactivate ${LOCAL}`, "rows", "grant", "facts"]],
    ] as const) {
      const { given, calls } = ports({ localpart: LOCAL, state: "ready" }, { fail });
      expect(await stepOf(eraseMember(given, MEMBER, deadline()))).toBe(fail);
      expect(calls).toEqual([...ran]);
    }
  });

  test("its error carries no identifier", async () => {
    const { given } = ports({ localpart: LOCAL, state: "ready" }, { fail: "grant" });
    const error = await eraseMember(given, MEMBER, deadline()).catch((e: unknown) => e);
    expect(String((error as Error).message)).not.toContain(DID);
    expect(String((error as Error).message)).not.toContain(LOCAL);
  });
});
