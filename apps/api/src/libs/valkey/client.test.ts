import { expect, test } from "bun:test";
import { answerWithin } from "./client.ts";

test("a question gets its own answer only in time; a failure or silence reads as the other one", async () => {
  expect(await answerWithin(async () => "up", 50, "away")).toBe("up");
  expect(await answerWithin(() => Promise.reject(new Error("ECONNREFUSED")), 50, "away")).toBe("away");
  expect(await answerWithin(() => new Promise<string>(() => {}), 20, "away")).toBe("away");
});
