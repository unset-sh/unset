// Reads Tap's channel and writes each event to the index, acknowledging it only once stored, so Tap resends one the
// index could not take. A message that can never be stored is acknowledged and logged, or it would come back forever.
// The channel is reopened after a drop, waiting longer each time up to a minute. It beats while the channel is open and
// no event is stuck in the store, and never while it is closed, so a lost Tap or a hung write lets the heartbeat age.
import { parseEvent, type TapEvent } from "./event.ts";

/** Where each event is written (libs/postgres/appview-ingest.ts). */
export type Store = { readonly apply: (event: TapEvent) => Promise<void> };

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
  /** Called on open, after each event, and every `idleBeatMs` while open with no event in hand. */
  readonly beat?: () => void;
  readonly idleBeatMs?: number;
};

/** Handles one message; answers the ack to send, or null when the event must come again. */
export async function handle(raw: string, store: Store, log: ConsumeLog): Promise<string | null> {
  const parsed = parseEvent(raw);
  if (!parsed.ok) log("event_refused", { reason: parsed.reason });
  const event = parsed.ok ? parsed.event : parsed.instead;
  if (event === undefined)
    return "id" in parsed && parsed.id !== undefined ? JSON.stringify({ type: "ack", id: parsed.id }) : null;
  try {
    await store.apply(event);
  } catch (error) {
    const code = (error as { errno?: unknown } | null)?.errno;
    const sqlstate = typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
    log("store_failed", sqlstate === undefined ? {} : { sqlstate });
    // Classes 22 (data) and 23 (constraint) are about this event's content, so a retry fails the same way.
    return sqlstate?.startsWith("22") || sqlstate?.startsWith("23")
      ? JSON.stringify({ type: "ack", id: event.id })
      : null;
  }
  return JSON.stringify({ type: "ack", id: event.id });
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
      let inHand = 0;
      const idle = setInterval(() => {
        if (open && inHand === 0) options.beat?.();
      }, options.idleBeatMs ?? 30_000);
      // One message at a time, in arrival order: a repo's events must land in the order Tap sent them.
      let queue = Promise.resolve();
      socket.onopen = () => {
        open = true;
        wait = 1_000;
        options.log("channel_open");
        options.beat?.();
      };
      socket.onmessage = (message) => {
        inHand++;
        queue = queue.then(async () => {
          try {
            const ack = await handle(String(message.data), options.store, options.log);
            if (ack !== null && socket.readyState === WebSocket.OPEN) socket.send(ack);
          } finally {
            inHand--;
          }
          options.beat?.();
        });
        // A step that throws is logged, and the messages behind it are still handled; one left unacked comes again.
        queue = queue.catch(() => options.log("event_refused", { reason: "unhandled" }));
      };
      socket.onclose = () => {
        open = false;
        clearInterval(idle);
        options.signal.removeEventListener("abort", stop);
        options.log("channel_closed");
        // Tap redelivers anything left unacked. A later connection must not apply those events while this
        // connection's writes are still in flight, or an older write finishing last overwrites the newer one.
        void queue.then(
          () => resolve(open),
          () => resolve(open),
        );
      };
    });
    if (options.signal.aborted) return;
    if (!opened) wait = Math.min(wait * 2, 60_000);
    await Bun.sleep(wait);
  }
}
