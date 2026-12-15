export type FrameAnswer = (input: unknown) => Promise<{ outcome: unknown } | undefined>;

export type FrameWindow = { postMessage(message: unknown, targetOrigin: string, transfer: Transferable[]): void };

export function openFrameChannel(frame: FrameWindow, answer: FrameAnswer): MessagePort {
  const channel = new MessageChannel();
  const own = channel.port1;
  own.onmessage = async (event: MessageEvent) => {
    const message = event.data as { type?: unknown; id?: unknown; input?: unknown } | null;
    if (message?.type !== "invoke") return;
    const reply = await answer(message.input ?? null);
    if (reply !== undefined) own.postMessage({ type: "result", id: message.id, outcome: reply.outcome });
  };
  frame.postMessage({ type: "port" }, "*", [channel.port2]);
  return own;
}
