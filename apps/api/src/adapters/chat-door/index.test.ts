import { describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { createChatCount } from "./index.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const answer =
  (body: unknown, status = 200) =>
  async () =>
    new Response(JSON.stringify(body), { status });

describe("the door's count", () => {
  test("asks the count port for the member and passes a whole number on", async () => {
    const asked: string[] = [];
    const count = createChatCount({
      origin: "http://chat-door:8091",
      fetch: async (input) => {
        asked.push(String(input));
        return new Response(JSON.stringify({ unread: 3 }));
      },
    });
    expect(await count(DID)).toBe(3);
    expect(asked).toEqual([`http://chat-door:8091/count?did=${encodeURIComponent(DID)}`]);
  });

  test("anything else is no count", async () => {
    for (const fetch of [
      answer({ unread: null }),
      answer({ unread: -1 }),
      answer({ unread: 1.5 }),
      answer({ unread: "2" }),
      answer({ unread: 2 }, 500),
      async () => new Response("not json"),
      async () => {
        throw new Error("egress.timeout");
      },
    ]) {
      expect(await createChatCount({ origin: "http://chat-door:8091", fetch })(DID)).toBeNull();
    }
  });
});
