// Reads Tap's channel (indigo cmd/tap, WebSocket `/channel`) and writes each event to the index, acknowledging it
// only once it is stored, so an event the index could not take is sent again (TAP_RETRY_TIMEOUT). A message that can
// never be stored (a shape the index refuses, or data the database rejects) is acknowledged and logged, or it would come back forever. The channel
// is reopened after a drop, waiting longer each time up to a minute.
import { parseEvent } from "./event.ts";
import type { Store } from "./store.ts";

export type ConsumeLog = (
  event: "event_refused" | "store_failed" | "channel_open" | "channel_closed",
  fields?: { readonly reason?: string; readonly sqlstate?: string },
) => void;

export type ConsumeOptions = {
  readonly url: URL;
  readonly store: Store;
  readonly log: ConsumeLog;
  /** Basic auth for Tap's admin password, when it has one. */
  readonly authorization?: string;
  readonly signal: AbortSignal;
};

/** Handles one message; answers the ack to send, or null when the event must come again. */
export async function handle(raw: string, store: Store, log: ConsumeLog): Promise<string | null> {
  const parsed = parseEvent(raw);
  if (!parsed.ok) {
    log("event_refused", { reason: parsed.reason });
    return parsed.id === undefined ? null : JSON.stringify({ type: "ack", id: parsed.id });
  }
  try {
    await store.apply(parsed.event);
  } catch (error) {
    const code = (error as { errno?: unknown } | null)?.errno;
    const sqlstate = typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
    log("store_failed", sqlstate === undefined ? {} : { sqlstate });
    // Classes 22 (data) and 23 (constraint) are about this event's content, so a retry fails the same way.
    return sqlstate?.startsWith("22") || sqlstate?.startsWith("23")
      ? JSON.stringify({ type: "ack", id: parsed.event.id })
      : null;
  }
  return JSON.stringify({ type: "ack", id: parsed.event.id });
}

export async function consume(options: ConsumeOptions): Promise<void> {
  let wait = 1_000;
  while (!options.signal.aborted) {
    const opened = await new Promise<boolean>((resolve) => {
      const headers = options.authorization === undefined ? undefined : { authorization: options.authorization };
      const socket = new WebSocket(new URL("/channel", options.url), headers === undefined ? {} : { headers });
      const stop = () => socket.close();
      options.signal.addEventListener("abort", stop, { once: true });
      let open = false;
      // One message at a time, in arrival order: a repo's events must land in the order Tap sent them.
      let queue = Promise.resolve();
      socket.onopen = () => {
        open = true;
        wait = 1_000;
        options.log("channel_open");
      };
      socket.onmessage = (message) => {
        queue = queue.then(async () => {
          const ack = await handle(String(message.data), options.store, options.log);
          if (ack !== null && socket.readyState === WebSocket.OPEN) socket.send(ack);
        });
      };
      socket.onclose = () => {
        options.signal.removeEventListener("abort", stop);
        options.log("channel_closed");
        resolve(open);
      };
    });
    if (options.signal.aborted) return;
    if (!opened) wait = Math.min(wait * 2, 60_000);
    await Bun.sleep(wait);
  }
}
