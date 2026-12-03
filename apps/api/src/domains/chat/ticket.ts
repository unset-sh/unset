// The chat sign-in ticket: what unset.sh hands the door on unset.cc so it
// can sign this browser into chat. Single use (its jti, which the door burns), 60 seconds, for audience chat-door,
// naming the member, their localpart, a one-way reference to the unset.sh session, and the one-time value the door set
// in this browser, so a link carried to another browser is refused there. The adapter signs it with Ed25519.
import type { Did } from "../identity/index.ts";
import type { Localpart } from "./account.ts";

export const TICKET_AUDIENCE = "chat-door";
export const TICKET_LIFETIME_S = 60;

declare const stateBrand: unique symbol;
/** The door's one-time value: 32 random bytes, base64url without padding. */
export type DoorState = string & { readonly [stateBrand]: true };
export const DOOR_STATE = /^[A-Za-z0-9_-]{43}$/;

export const parseDoorState = (raw: string): DoorState | null => (DOOR_STATE.test(raw) ? (raw as DoorState) : null);

/**
 * sha256 over a fixed label and the Better Auth session id, base64url: the same session always gives the same
 * reference, so unset.sh's Log out can name the chat browsers it signed in, and the reference opens nothing.
 */
export async function sessionRef(sessionId: string): Promise<string> {
  const bytes = new TextEncoder().encode(`unset.sh chat sign-in session v1\0${sessionId}`);
  return Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("base64url");
}

/**
 * What the API checked before it signed (packages/chat-envelope GATES): `passkey`, a fresh unset.sh passkey step-up;
 * `door`, only the session, for a member with an unset.cc chat passkey, which the door then verifies before it redeems;
 * `reset`, a passkey assertion made for this hop's "Start setup again", which alone resets the chat signing identity.
 */
export type TicketGate = "passkey" | "door" | "reset";

/** The signed body: the envelope's aud, jti and exp, and the claims the door reads. */
export type TicketBody = {
  readonly aud: typeof TICKET_AUDIENCE;
  readonly jti: string;
  readonly exp: number;
  readonly did: Did;
  readonly localpart: Localpart;
  readonly sessionRef: string;
  readonly state: DoorState;
  readonly gate: TicketGate;
};

export function ticketBody(
  claims: Pick<TicketBody, "did" | "localpart" | "sessionRef" | "state" | "gate">,
  now: Date,
): TicketBody {
  return {
    aud: TICKET_AUDIENCE,
    jti: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url"),
    exp: Math.floor(now.getTime() / 1000) + TICKET_LIFETIME_S,
    ...claims,
  };
}

/** Signs a ticket body; the adapter holds the key. */
export type TicketSigner = (body: TicketBody) => Promise<string>;
