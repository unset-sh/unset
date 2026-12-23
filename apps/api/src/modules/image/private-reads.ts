// How many pictures an API process reads from members' personal spaces at once. Such a file is held in memory whole
// before anyone is given it, and a member's own server decides how slowly it comes.
import { createPlaces, type Places, within } from "../../shared/http/places.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { PrivateImagesPort } from "./contracts.ts";

/** At PICTURE_READ_BYTES each, 73 MB of files on their way; four times that if every one were being copied as it ends. */
export const PRIVATE_READS_AT_ONCE = 48;
/** Of one member's: a page of pictures comes in quickly, and one slow server leaves most places to the others. */
export const PRIVATE_READS_EACH = 6;
/** How long a read waits for its member's place, and then for one of all. */
const WAIT_MS = 4_000;

/** `read` in one of those places; without one in time the picture is `unavailable`, as when its server does not answer. */
export function inPlaces(
  read: (did: Did, rkey: string, cid: string) => ReturnType<PrivateImagesPort["read"]>,
): typeof read {
  const everyone = createPlaces(PRIVATE_READS_AT_ONCE, WAIT_MS);
  const members = new Map<Did, { readonly places: Places; reads: number }>();
  // A read has no signal of its own; its waits end by themselves.
  const { signal } = new AbortController();
  return async (did, rkey, cid) => {
    const own = members.get(did) ?? { places: createPlaces(PRIVATE_READS_EACH, WAIT_MS), reads: 0 };
    members.set(did, own);
    own.reads += 1;
    try {
      const taken = await within(own.places, signal, () =>
        within(everyone, signal, async () => ({ ok: true as const, value: await read(did, rkey, cid) })),
      );
      return taken.ok ? taken.value : { ok: false, reason: "unavailable" };
    } finally {
      own.reads -= 1;
      if (own.reads === 0) members.delete(did);
    }
  };
}
