// A member's session for the reads of one view of a page (pds/view-reads.ts). The OAuth library takes a turn of the
// account's lock for every request, to read the stored credentials again. These reads go on with the ones the last turn
// brought, while they are still the ones stored, so a view takes one turn. Without a turn nothing is renewed, stored or
// deleted: whatever is not plainly the same is left to the library, under the lock.
import type { OAuthSession, TokenSet } from "@atproto/oauth-client";
import { changeTime, timeIsOver } from "../../../shared/change-time.ts";
import type { UsedSet } from "./sign-in-lock.ts";

/**
 * How long credentials must still last. The library renews those with less than 10 to 40 seconds left, drawn anew each
 * time (@atproto/oauth-client 0.11.1, session-getter.js `isStale`).
 */
const LEAST_LEFT_MS = 40_000;

export type ViewSessionOptions<V> = {
  /** What the use of the credentials running now read or stored under the lock (sign-in-lock.ts). */
  readonly used: () => UsedSet<V> | undefined;
  /** Whether that is still what is stored: not after a sign-out, an erasure, a renewal or a newer sign-in. */
  readonly stillStored: (version: string) => Promise<boolean>;
  /** Whether the account is known to be hosted elsewhere than where these credentials are for. */
  readonly moved: (value: V) => boolean;
};

/** `session`, just restored, for requests that only read. */
export function viewSession<V extends { readonly tokenSet: TokenSet }>(
  session: OAuthSession,
  { used, stillStored, moved }: ViewSessionOptions<V>,
): OAuthSession {
  // Protected in the library's types; its own `fetchHandler` asks it for the credentials of each request, which
  // view-session.test.ts holds against the library's class.
  const own = session as unknown as { getTokenSet(refresh: boolean | "auto"): Promise<TokenSet> };
  let held = used();
  const lasts = ({ expires_at }: TokenSet) =>
    expires_at === undefined || Date.parse(expires_at) > Date.now() + LEAST_LEFT_MS;
  const getTokenSet: typeof own.getTokenSet = async (refresh) => {
    const last = held;
    // The time and the server last: both can change while Postgres is asked.
    if (refresh === "auto" && last !== undefined && (await stillStored(last.version))) {
      if (lasts(last.value.tokenSet) && !moved(last.value)) return last.value.tokenSet;
    }
    // The library may renew them, which nobody waits for any more.
    const time = changeTime();
    if (time !== undefined && timeIsOver(time)) throw new Error("the time is over");
    const tokenSet = await own.getTokenSet(refresh);
    held = used() ?? held;
    return tokenSet;
  };
  return Object.create(session, { getTokenSet: { value: getTokenSet } }) as OAuthSession;
}
