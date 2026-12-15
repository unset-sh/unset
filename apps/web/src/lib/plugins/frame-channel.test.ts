import { afterEach, expect, test } from "vitest";
import { openFrameChannel } from "./frame-channel.ts";

const open: MessagePort[] = [];
afterEach(() => {
  for (const port of open.splice(0)) port.close();
});

function handOff(answer: Parameters<typeof openFrameChannel>[1]) {
  const sent: { message: unknown; origin: string; ports: MessagePort[] }[] = [];
  const own = openFrameChannel(
    {
      postMessage: (message, origin, transfer) => {
        sent.push({ message, origin, ports: transfer as MessagePort[] });
      },
    },
    answer,
  );
  const frame = sent[0]?.ports[0];
  if (frame === undefined) throw new Error("no port handed over");
  open.push(own, frame);
  return { sent, frame };
}

const next = (port: MessagePort) =>
  new Promise<unknown>((resolve) => {
    port.onmessage = (event) => resolve(event.data);
  });

test("the_frame_gets_one_port_and_a_message_with_no_data", () => {
  const { sent } = handOff(async () => ({ outcome: null }));
  expect(sent).toHaveLength(1);
  expect(sent[0]?.message).toEqual({ type: "port" });
  expect(sent[0]?.ports).toHaveLength(1);
});

test("an_invoke_on_the_port_is_answered_on_the_port_with_its_id", async () => {
  const asked: unknown[] = [];
  const { frame } = handOff(async (input) => {
    asked.push(input);
    return { outcome: { ok: true, value: { greeting: "Hi" } } };
  });
  const result = next(frame);
  frame.postMessage({ type: "invoke", id: 7, input: { action: "get" } });
  expect(await result).toEqual({ type: "result", id: 7, outcome: { ok: true, value: { greeting: "Hi" } } });
  expect(asked).toEqual([{ action: "get" }]);
});

test("anything_but_an_invoke_is_ignored_and_no_reply_sends_nothing", async () => {
  const asked: unknown[] = [];
  const { frame } = handOff(async (input) => {
    asked.push(input);
    return input === "quiet" ? undefined : { outcome: "spoken" };
  });
  const result = next(frame);
  frame.postMessage({ type: "result", id: 1, outcome: "forged" });
  frame.postMessage({ type: "invoke", id: 2, input: "quiet" });
  frame.postMessage({ type: "invoke", id: 3, input: "loud" });
  expect(await result).toEqual({ type: "result", id: 3, outcome: "spoken" });
  expect(asked).toEqual(["quiet", "loud"]);
});
