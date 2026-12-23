// How many pictures an API process reads from members' personal spaces at once. Such a file is held in memory whole
// before anyone is given it, and a member's own server decides how slowly it comes.
import { createPlaces, type Places, within } from "../../shared/http/places.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { PrivateImagesPort } from "./contracts.ts";

/** At PICTURE_READ_BYTES each, 73 MB of files on their way; four times that if every one were being copied as it ends. */
export const PRIVATE_READS_AT_ONCE = 48;
/** Of one member's: a page of pictures comes in quickly, and the others on the same server keep most of its places. */
export const PRIVATE_READS_EACH = 6;
/** From one server: a slow one leaves the others the rest (docs/libs.md has what a healthy one gets through). */
export const PRIVATE_READS_A_SERVER = 16;
/** How long a read waits for its places in all: with the read itself, less than web waits for a picture. */
const WAIT_MS = 12_000;

/** `count` places for each key, kept while one of the key's reads waits or is under way. */
function placesEach<K>(count: number) {
  const kept = new Map<K, { readonly places: Places; reads: number }>();
  return async <T>(key: K, use: (places: Places) => Promise<T>): Promise<T> => {
    const own = kept.get(key) ?? { places: createPlaces(count, WAIT_MS), reads: 0 };
    kept.set(key, own);
    own.reads += 1;
    try {
      return await use(own.places);
    } finally {
      own.reads -= 1;
      if (own.reads === 0) kept.delete(key);
    }
  };
}

/**
 * `read` in a place of its member's, one of their server's and one of all; without them in time the picture is
 * `unavailable`, as when its server does not answer. `serverOf`: the host a member's space is read from. Members whose
 * host is not known share the places of one.
 */
export function inPlaces(
  read: (did: Did, rkey: string, cid: string) => ReturnType<PrivateImagesPort["read"]>,
  serverOf: (did: Did) => Promise<string | undefined>,
): typeof read {
  const everyone = createPlaces(PRIVATE_READS_AT_ONCE, WAIT_MS);
  const members = placesEach<Did>(PRIVATE_READS_EACH);
  const servers = placesEach<string | undefined>(PRIVATE_READS_A_SERVER);
  return async (did, rkey, cid) => {
    const server = await serverOf(did);
    const signal = AbortSignal.timeout(WAIT_MS);
    // The common place last, so that nothing waits while it holds one.
    const taken = await members(did, (own) =>
      servers(server, (theirs) =>
        within(own, signal, () =>
          within(theirs, signal, () =>
            within(everyone, signal, async () => ({ ok: true as const, value: await read(did, rkey, cid) })),
          ),
        ),
      ),
    );
    return taken.ok ? taken.value : { ok: false, reason: "unavailable" };
  };
}
