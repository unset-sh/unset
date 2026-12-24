// Members whose visits failed wait before the next one, up to an hour, so that a host that does not answer is left alone
// (libs/postgres/graph-due.ts). Word from their host that something changed says that it may be back, and that someone may
// have lost access there, so one of them is visited within a minute. Only one for each host and minute: many members may
// be on a host that sends notices and answers nothing else. A visit that works says the host is back, for all of them.
// Counted in this process; when the visits are stays in Postgres, so losing the count costs an extra visit at most.
import type { Did } from "../identity/index.ts";

/** How soon a member who waits is visited after word from their host, and how far apart such visits to one host are. */
export const SOON_MS = 60_000;
/** Of those who wait, how many are looked through for the ones on a host that is back. */
const LOOKED_THROUGH = 500;

type Slots = { next: number; readonly taken: Map<Did, number> };

export function createWaitingHosts(ports: {
  /** Brings a member's waiting visit forward to `delayMs` from now, if it is later than that. */
  readonly sooner: (did: Did, delayMs: number) => Promise<void>;
  readonly waiting: (limit: number) => Promise<readonly Did[]>;
  readonly hostOf: (did: Did) => Promise<URL>;
  readonly now?: () => number;
}) {
  const { sooner, waiting, hostOf, now = () => performance.now() } = ports;
  const hosts = new Map<string, Slots>();
  // Nobody can say where some are: they count as one host, so not knowing brings no more visits.
  const nameOf = (did: Did) =>
    hostOf(did).then(
      ({ host }) => host,
      () => "",
    );
  const forgetPast = (at: number) => {
    for (const [host, { next, taken }] of hosts) {
      if (next <= at) hosts.delete(host);
      else for (const [did, time] of taken) if (time <= at) taken.delete(did);
    }
  };
  return {
    /** A host told of a change for a member who waits out a failure. */
    told: async (did: Did): Promise<void> => {
      const host = await nameOf(did);
      const at = now();
      forgetPast(at);
      const slots = hosts.get(host) ?? { next: 0, taken: new Map<Did, number>() };
      if (slots.taken.has(did)) return;
      const time = Math.max(at + SOON_MS, slots.next);
      slots.next = time + SOON_MS;
      slots.taken.set(did, time);
      hosts.set(host, slots);
      await sooner(did, time - at);
    },
    /** A visit to a member worked after others had failed: whoever waits for the same host is visited now. */
    answered: async (did: Did): Promise<void> => {
      const host = await nameOf(did);
      if (host === "") return;
      hosts.delete(host);
      for (const each of await waiting(LOOKED_THROUGH)) if ((await nameOf(each)) === host) await sooner(each, 0);
    },
  };
}
