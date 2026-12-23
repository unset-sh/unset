// Reads Tap's channel and writes each event to the index, acknowledging it only once stored, so Tap resends one the
// index could not take. A message that can never be stored is acknowledged and logged, or it would come back forever.
// The channel is reopened after a drop, waiting longer each time up to a minute, and given up when Tap no longer answers
// a ping: a frozen Tap keeps its connection open. It beats while Tap answers and no event is stuck in the store, so a
// lost or frozen Tap or a hung write lets the heartbeat age.
import { parseEvent, type TapEvent } from "./event.ts";

/** Where each event is written (libs/postgres/appview-ingest.ts). */
export type Store = { readonly apply: (event: TapEvent) => Promise<void> };

export type ConsumeLog = (
  event: "event_refused" | "store_failed" | "channel_open" | "channel_silent" | "channel_closed",
  fields?: { readonly reason?: string; readonly sqlstate?: string },
) => void;

export type ConsumeOptions = {
  readonly url: URL;
  readonly store: Store;
  readonly log: ConsumeLog;
  /** Basic auth for Tap's admin password, when it has one. */
  readonly authorization?: string;
  readonly signal: AbortSignal;
  /** Called on open, after each event, and at each answer to a ping while no event is in hand. */
  readonly beat?: () => void;
  /** How often Tap is asked whether it is there, and how long it may take to open the channel or to say anything. */
  readonly pingMs?: number;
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

/** Messages held while the store works through them; with more, the rest waits in the connection, and then in Tap. */
const HELD = 100;

/** One connection, from its opening to its end; answers whether it ever opened. */
async function follow(options: ConsumeOptions): Promise<boolean> {
  const { store, log, signal, beat, pingMs = 30_000 } = options;
  const headers = options.authorization === undefined ? undefined : { authorization: options.authorization };
  const socket = new WebSocket(new URL("/channel", options.url), headers === undefined ? {} : { headers });
  let opened = false;
  /** Nothing more is taken from this connection. Tap sends what it was not told is stored again, in its own order. */
  let over = false;
  let inHand = 0;
  /** Whether Tap said anything since the last ping. The first stretch is its time to open. */
  let heard = false;
  const ended = Promise.withResolvers<void>();
  const end = () => {
    over = true;
    ended.resolve();
  };
  // One message at a time, in arrival order: a repo's events must land in the order Tap sent them.
  let queue = Promise.resolve();

  const watch = setInterval(() => {
    // A paused connection cannot hear an answer. The event in hand is what is late then, and it does not beat.
    if (over || (opened && socket.isPaused)) return;
    if (!heard) {
      if (opened) log("channel_silent");
      end();
      // A close would wait for an answer that does not come.
      socket.terminate();
      return;
    }
    heard = false;
    socket.ping();
  }, pingMs);

  socket.onopen = () => {
    opened = true;
    heard = true;
    log("channel_open");
    beat?.();
  };
  socket.addEventListener("pong", () => {
    heard = true;
    if (inHand === 0 && !over) beat?.();
  });
  socket.onmessage = (message) => {
    heard = true;
    if (over) return;
    inHand += 1;
    if (inHand >= HELD) socket.pause();
    queue = queue.then(async () => {
      try {
        if (over) return;
        const ack = await handle(String(message.data), store, log);
        if (ack !== null && socket.readyState === WebSocket.OPEN) socket.send(ack);
      } finally {
        inHand -= 1;
        if (inHand < HELD / 2 && socket.isPaused) {
          heard = true;
          socket.resume();
        }
      }
      beat?.();
    });
    // A step that throws is logged, and the messages behind it are still handled; one left unacked comes again.
    queue = queue.catch(() => log("event_refused", { reason: "unhandled" }));
  };
  socket.onclose = end;
  signal.addEventListener("abort", end, { once: true });

  await ended.promise;
  clearInterval(watch);
  signal.removeEventListener("abort", end);
  // The event in hand is finished, and said to be, before the next connection or the end of the process: beside
  // another's, its write could land out of turn. A store that hangs stops the beat.
  await queue;
  socket.close();
  log("channel_closed");
  return opened;
}

export async function consume(options: ConsumeOptions): Promise<void> {
  let wait = 1_000;
  while (!options.signal.aborted) {
    if (await follow(options)) wait = 1_000;
    else wait = Math.min(wait * 2, 60_000);
    if (options.signal.aborted) return;
    await Bun.sleep(wait);
  }
}
