import { describe, expect, test } from "bun:test";
import type { ChatAccount, Localpart } from "../../domains/chat/account.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { ErasedMember } from "./contracts.ts";
import { ErasureIncomplete, type ErasurePorts, eraseMember } from "./erasure.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const LOCAL = "abcdefghijklmnopqrstuvwx" as Localpart;
const MEMBER: ErasedMember = {
  userId: "00000000-0000-4000-8000-000000000001",
  did: DID,
  sessionIds: [],
};

/** Ports that record each call in order; `fail` names the step whose port throws. Forgetting the rows drops the chat row. */
function ports(
  initial: ChatAccount | null,
  options: { fail?: string; deactivated?: boolean; lostAt?: number; noChat?: true } = {},
) {
  const calls: string[] = [];
  let chat = initial;
  const run = (name: string) => {
    calls.push(name);
    if (options.fail === name) throw new Error(`${name} down`);
  };
  const given: ErasurePorts = {
    chatAccounts: { find: async () => chat },
    eraseChat: options.noChat
      ? undefined
      : async () => {
          run(`deactivate ${LOCAL}`);
          return options.deactivated ?? true;
        },
    rows: {
      forget: async () => {
        run("rows");
        chat = null;
      },
    },
    forgetPlugins: async () => run("plugins"),
    endSessions: async () => {},
    endGrant: async () => run("grant"),
    endGroupGrants: async () => run("groups"),
    facts: { forgetMember: async () => run("facts") },
    stillAlone: async () => options.lostAt !== calls.length,
    erased: {
      begin: async () => {
        if (options.fail === "start") throw new Error("start down");
        return "first";
      },
      onRecord: async () => true,
    },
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
  test("deactivates chat, revokes its community grants, forgets the rows, ends the grant, sweeps again, then retracts the facts", async () => {
    const { given, calls } = ports({ localpart: LOCAL, state: "ready" });
    expect(await stepOf(eraseMember(given, MEMBER, deadline()))).toBe("done");
    expect(calls).toEqual([
      "groups",
      `deactivate ${LOCAL}`,
      "plugins",
      "rows",
      "grant",
      "groups",
      "plugins",
      "rows",
      "facts",
    ]);
  });

  test("the erasure is recorded before any step, and nothing runs when it cannot be", async () => {
    const { given, calls } = ports({ localpart: LOCAL, state: "ready" }, { fail: "start" });
    expect(await stepOf(eraseMember(given, MEMBER, deadline()))).toBe("start");
    expect(calls).toEqual([]);
  });

  test("one that no longer keeps sign-ins out does not go on record", async () => {
    const { given } = ports(null, { lostAt: 0 });
    const begun: Did[] = [];
    const erased = { ...given.erased, begin: async (did: Did) => String(begun.push(did)) };
    expect(await stepOf(eraseMember({ ...given, erased }, MEMBER, deadline()))).toBe("start");
    expect(begun).toEqual([]);
  });

  test.each([
    ["groups", 0, []],
    ["chat", 1, ["groups"]],
    ["rows", 3, ["groups", `deactivate ${LOCAL}`, "plugins"]],
    ["grant", 4, ["groups", `deactivate ${LOCAL}`, "plugins", "rows"]],
    ["facts", 8, ["groups", `deactivate ${LOCAL}`, "plugins", "rows", "grant", "groups", "plugins", "rows"]],
    ["facts", 9, ["groups", `deactivate ${LOCAL}`, "plugins", "rows", "grant", "groups", "plugins", "rows", "facts"]],
  ])("one that no longer keeps sign-ins out stops before %s, after %i calls", async (step, lostAt, done) => {
    const { given, calls } = ports({ localpart: LOCAL, state: "ready" }, { lostAt });
    expect(await stepOf(eraseMember(given, { ...MEMBER, erasure: "first" }, deadline()))).toBe(step);
    expect(calls).toEqual(done);
  });

  test("an erasure already on record is not begun again, so the retry keeps its kind and start", async () => {
    const { given } = ports(null, { fail: "start" });
    expect(await stepOf(eraseMember(given, { ...MEMBER, erasure: "first" }, deadline()))).toBe("done");
  });

  test.each([
    ["begun here", MEMBER, "first"],
    ["already on record", { ...MEMBER, erasure: "second" }, "second"],
  ])("the rows and the community grants go for the erasure %s", async (_which, member, erasure) => {
    const { given } = ports(null);
    const named: string[] = [];
    const naming = {
      ...given,
      rows: { forget: async (asked: { erasure: string }) => void named.push(asked.erasure) },
      endGroupGrants: async (_did: Did, asked: string) => void named.push(asked),
    };
    expect(await stepOf(eraseMember(naming, member, deadline()))).toBe("done");
    expect(named).toEqual([erasure, erasure, erasure, erasure]);
  });

  test("the cached DID document and handle are dropped once every step is done, and not before", async () => {
    const { given, calls } = ports(null);
    const forgotten: Did[] = [];
    const withCaches: ErasurePorts = { ...given, forgetCaches: (did) => void forgotten.push(did) };
    expect(await stepOf(eraseMember(withCaches, MEMBER, deadline()))).toBe("done");
    expect(forgotten).toEqual([DID]);
    const failing = ports(null, { fail: "facts" });
    forgotten.length = 0;
    const stopped: ErasurePorts = { ...failing.given, forgetCaches: (did) => void forgotten.push(did) };
    expect(await stepOf(eraseMember(stopped, MEMBER, deadline()))).toBe("facts");
    expect(forgotten).toEqual([]);
    expect(calls.at(-1)).toBe("facts");
  });

  test("a community grant that can't be set aside to be revoked stops before the rows are forgotten", async () => {
    const { given, calls } = ports(null, { fail: "groups" });
    expect(await stepOf(eraseMember(given, MEMBER, deadline()))).toBe("groups");
    expect(calls).toEqual(["groups"]);
  });

  test("a chat account made again while the sessions were live is deactivated by the second pass", async () => {
    const { given, calls } = ports(null);
    const recreated: ErasurePorts = {
      ...given,
      chatAccounts: {
        find: async () =>
          calls.includes("grant") && !calls.includes(`deactivate ${LOCAL}`)
            ? { localpart: LOCAL, state: "ready" }
            : null,
      },
    };
    expect(await stepOf(eraseMember(recreated, MEMBER, deadline()))).toBe("done");
    expect(calls).toEqual([
      "groups",
      "plugins",
      "rows",
      "grant",
      "groups",
      `deactivate ${LOCAL}`,
      "plugins",
      "rows",
      "facts",
    ]);
  });

  test("a member with no chat account needs no chat configured", async () => {
    const { given, calls } = ports(null, { noChat: true });
    expect(await stepOf(eraseMember(given, MEMBER, deadline()))).toBe("done");
    expect(calls).toEqual(["groups", "plugins", "rows", "grant", "groups", "plugins", "rows", "facts"]);
  });

  test("a chat account already marked deleted is erased again, since that try may have stopped part-way", async () => {
    const { given, calls } = ports({ localpart: LOCAL, state: "deleted" });
    expect(await stepOf(eraseMember(given, MEMBER, deadline()))).toBe("done");
    expect(calls).toEqual([
      "groups",
      `deactivate ${LOCAL}`,
      "plugins",
      "rows",
      "grant",
      "groups",
      "plugins",
      "rows",
      "facts",
    ]);
  });

  test("a chat account the lifecycle did not erase stops before the rows go", async () => {
    const { given, calls } = ports({ localpart: LOCAL, state: "ready" }, { deactivated: false });
    expect(await stepOf(eraseMember(given, MEMBER, deadline()))).toBe("chat");
    expect(calls).toEqual(["groups", `deactivate ${LOCAL}`]);
  });

  test("a pending chat row has no Matrix user: it goes with the rows, chat configured or not, and no homeserver is asked", async () => {
    for (const options of [{}, { noChat: true as const }]) {
      const { given, calls } = ports({ localpart: LOCAL, state: "pending" }, options);
      expect(await stepOf(eraseMember(given, MEMBER, deadline()))).toBe("done");
      expect(calls).toEqual(["groups", "plugins", "rows", "grant", "groups", "plugins", "rows", "facts"]);
    }
  });

  test("with chat not configured, any chat row goes with the rows, and it is logged", async () => {
    const { given, calls } = ports({ localpart: LOCAL, state: "ready" }, { noChat: true });
    let told = 0;
    const logged = { ...given, chatUnconfigured: () => void (told += 1) };
    expect(await stepOf(eraseMember(logged, MEMBER, deadline()))).toBe("done");
    expect(calls).toEqual(["groups", "plugins", "rows", "grant", "groups", "plugins", "rows", "facts"]);
    expect(told).toBe(1);
  });

  test("a failed step names itself and nothing after it runs", async () => {
    for (const [fail, ran] of [
      ["groups", ["groups"]],
      ["plugins", ["groups", `deactivate ${LOCAL}`, "plugins"]],
      ["rows", ["groups", `deactivate ${LOCAL}`, "plugins", "rows"]],
      ["grant", ["groups", `deactivate ${LOCAL}`, "plugins", "rows", "grant"]],
      ["facts", ["groups", `deactivate ${LOCAL}`, "plugins", "rows", "grant", "groups", "plugins", "rows", "facts"]],
    ] as const) {
      const { given, calls } = ports({ localpart: LOCAL, state: "ready" }, { fail });
      expect(await stepOf(eraseMember(given, MEMBER, deadline()))).toBe(fail);
      expect(calls).toEqual([...ran]);
    }
  });

  test("what plugins stored is deleted in both passes, before the rows that name it", async () => {
    const { given, calls } = ports(null);
    expect(await stepOf(eraseMember(given, MEMBER, deadline()))).toBe("done");
    expect(calls).toEqual(["groups", "plugins", "rows", "grant", "groups", "plugins", "rows", "facts"]);
  });

  test("its error carries no identifier", async () => {
    const { given } = ports({ localpart: LOCAL, state: "ready" }, { fail: "grant" });
    const error = await eraseMember(given, MEMBER, deadline()).catch((e: unknown) => e);
    expect(String((error as Error).message)).not.toContain(DID);
    expect(String((error as Error).message)).not.toContain(LOCAL);
  });
});
