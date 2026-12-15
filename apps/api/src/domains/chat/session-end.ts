// Log out of unset.sh ends that browser's chat devices. Each ended session is queued in the transaction that deletes it
// (migration chat_session_end); the API asks the door to end its chat devices at once and from the hourly sweep, and
// forgets the session once the door answers. A door outage never fails the sign-out.
import { sessionRef, TICKET_AUDIENCE } from "./ticket.ts";

/** The signed body of `end_sessions`: the envelope's aud, jti and exp, the command and the session reference. */
export type EndSessionsBody = {
  readonly aud: typeof TICKET_AUDIENCE;
  readonly jti: string;
  readonly exp: number;
  readonly cmd: "end_sessions";
  readonly sessionRef: string;
};

export const endSessionsBody = (ref: string, now: Date): EndSessionsBody => ({
  aud: TICKET_AUDIENCE,
  jti: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url"),
  exp: Math.floor(now.getTime() / 1000) + 60,
  cmd: "end_sessions",
  sessionRef: ref,
});

/** Asks the door to end the chat devices of one session reference: true only once the door says it did. */
export type EndDoorSessions = (sessionRef: string) => Promise<boolean>;

/** The queue of ended sessions (adapters/postgres/chat-session-end-store.ts). */
export type SessionEndQueue = {
  /** Up to `limit` queued session ids, oldest first. */
  pending(limit: number): Promise<string[]>;
  done(sessionId: string): Promise<void>;
};

/** Sessions sent per sweep; the rest wait for the next run, so one run stays within its deadline. */
const PER_SWEEP = 200;
/** Sessions one sign-out everywhere else tells the door about at the same time. */
const AT_ONCE = 10;

async function inBatches(ids: readonly string[], send: (id: string) => Promise<void>): Promise<void> {
  for (let start = 0; start < ids.length; start += AT_ONCE)
    await Promise.all(ids.slice(start, start + AT_ONCE).map(send));
}

export function createSessionEnds(queue: SessionEndQueue, end: EndDoorSessions) {
  const send = async (sessionId: string): Promise<boolean> => {
    if (!(await end(await sessionRef(sessionId)))) return false;
    await queue.done(sessionId);
    return true;
  };
  return {
    /** One session's try, right after it ended; its queue row stays for the sweep when this fails. */
    async now(sessionId: string): Promise<void> {
      try {
        await send(sessionId);
      } catch {
        // The row is still queued; the sweep tries again.
      }
    },
    /** The sessions the door confirmed this run. Sessions the door did not answer for stay queued. */
    async sweep(options: { readonly signal?: AbortSignal } = {}): Promise<number> {
      let ended = 0;
      for (const sessionId of await queue.pending(PER_SWEEP)) {
        if (options.signal?.aborted) break;
        if (await send(sessionId)) ended += 1;
      }
      return ended;
    },
  };
}

type Ending = {
  viewer(headers: Headers): Promise<{ readonly sessionId: string } | null>;
  signOut(headers: Headers): Promise<"ok" | "no_session" | "failed">;
  end(headers: Headers, id: string): Promise<"ok" | "no_session" | "sign_in_again" | "current" | "not_found">;
  endOthers(headers: Headers): Promise<{ readonly ended: readonly string[] } | "no_session">;
};

/**
 * Sign-out and Devices' sign-out with the door told at once; a failed try never changes the outcome and is the sweep's.
 */
export function endingChatDevices(
  sessions: Ending,
  ends: ReturnType<typeof createSessionEnds>,
): Pick<Ending, "signOut" | "end" | "endOthers"> {
  return {
    async signOut(headers) {
      const viewer = await sessions.viewer(headers);
      const outcome = await sessions.signOut(headers);
      if (outcome === "ok" && viewer) await ends.now(viewer.sessionId);
      return outcome;
    },
    async end(headers, id) {
      const outcome = await sessions.end(headers, id);
      if (outcome === "ok") await ends.now(id);
      return outcome;
    },
    async endOthers(headers) {
      const outcome = await sessions.endOthers(headers);
      if (outcome !== "no_session") await inBatches(outcome.ended, (id) => ends.now(id));
      return outcome;
    },
  };
}
