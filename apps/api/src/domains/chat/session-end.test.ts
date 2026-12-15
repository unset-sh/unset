import { describe, expect, test } from "bun:test";
import { createSessionEnds, endingChatDevices, type SessionEndQueue } from "./session-end.ts";
import { sessionRef } from "./ticket.ts";

const ID = "6f1c2a1e-0000-4000-8000-000000000001";

function queued(ids: string[]) {
  const queue: SessionEndQueue = {
    pending: async (limit) => ids.slice(0, limit),
    done: async (id) => void ids.splice(ids.indexOf(id), 1),
  };
  return queue;
}

describe("ending an unset.sh session's chat devices", () => {
  test("the door is asked by the session's reference; only its yes takes the session off the queue", async () => {
    const ids = [ID];
    const asked: string[] = [];
    let up = false;
    const ends = createSessionEnds(queued(ids), async (ref) => Boolean(asked.push(ref)) && up);
    await ends.now(ID);
    expect(ids).toEqual([ID]);
    up = true;
    expect(await ends.sweep()).toBe(1);
    expect(ids).toEqual([]);
    expect(asked).toEqual([await sessionRef(ID), await sessionRef(ID)]);
  });

  test("a throwing queue or door never reaches the sign-out", async () => {
    const ends = createSessionEnds(
      { pending: async () => [], done: async () => Promise.reject(new Error("database")) },
      async () => true,
    );
    expect(await ends.now(ID)).toBeUndefined();
  });

  test("only a sign-out or a Devices sign-out that ended a session is sent", async () => {
    const sent: string[] = [];
    let outcome: "ok" | "no_session" = "ok";
    const ending = endingChatDevices(
      {
        viewer: async () => ({ sessionId: ID }),
        signOut: async () => outcome,
        end: async () => outcome,
        endOthers: async () => (outcome === "ok" ? { ended: ["laptop", "tablet"] } : outcome),
      },
      { now: async (id) => void sent.push(id), sweep: async () => 0 },
    );
    expect(await ending.signOut(new Headers())).toBe("ok");
    expect(await ending.end(new Headers(), "other")).toBe("ok");
    expect(await ending.endOthers(new Headers())).toEqual({ ended: ["laptop", "tablet"] });
    outcome = "no_session";
    expect(await ending.signOut(new Headers())).toBe("no_session");
    expect(await ending.end(new Headers(), "other")).toBe("no_session");
    expect(await ending.endOthers(new Headers())).toBe("no_session");
    expect(sent).toEqual([ID, "other", "laptop", "tablet"]);
  });

  test("ending other sessions tells the door about every one, ten at a time", async () => {
    const ended = Array.from({ length: 12 }, (_, i) => `browser-${i}`);
    const started: string[] = [];
    const { promise: answer, resolve: open } = Promise.withResolvers<void>();
    const ending = endingChatDevices(
      {
        viewer: async () => null,
        signOut: async () => "ok",
        end: async () => "ok",
        endOthers: async () => ({ ended }),
      },
      {
        now: async (id) => {
          started.push(id);
          await answer;
        },
        sweep: async () => 0,
      },
    );
    const outcome = ending.endOthers(new Headers());
    await Bun.sleep(0);
    expect(started).toEqual(ended.slice(0, 10));
    open();
    expect(await outcome).toEqual({ ended });
    expect(started).toEqual(ended);
  });
});
