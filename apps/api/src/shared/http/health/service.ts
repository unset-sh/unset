// Readiness: the API can serve when both Postgres logins answer; every permission is decided there too. Neither Valkey
// has to: pages are served without them. Only a queue Valkey that answers and is too old to count makes the API not
// ready (libs/valkey/create.ts).
import { within } from "../../../utils/within.ts";

/** Less than the 3 s the image's HEALTHCHECK waits for the whole answer. */
const ANSWER_WITHIN_MS = 2_000;

/** What answers a readiness question; each is one shared client from src/libs. */
export type Probes = {
  readonly db: { readonly ready: () => Promise<boolean> };
  readonly authDatabase: { readonly ready: () => Promise<boolean> };
  readonly valkey: { readonly ready: () => Promise<boolean> };
};

/** True when every probe says so in time; one that is down, throws or stalls makes this false, never an exception. */
export function isReady({ db, authDatabase, valkey }: Probes, withinMs = ANSWER_WITHIN_MS): Promise<boolean> {
  const all = async () => (await Promise.all([db.ready(), authDatabase.ready(), valkey.ready()])).every(Boolean);
  return within(all(), withinMs, false).catch(() => false);
}
