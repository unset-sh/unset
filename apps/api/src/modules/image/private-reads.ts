// How many pictures an API process reads from members' personal spaces at once. Such a file is held in memory whole
// before anyone is given it, and a member's own server decides how slowly it comes.
import { untilAbort } from "@unset-sh/server-kit";
import { createPlaces, type Places, within } from "../../shared/http/places.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { PrivateImagesPort } from "./contracts.ts";

/** At PICTURE_READ_BYTES each, 73 MB of files on their way; four times that if every one were being copied as it ends. */
export const PRIVATE_READS_AT_ONCE = 48;
/** Of one member's: a page of pictures comes in quickly, and the others on the same server keep most of its places. */
export const PRIVATE_READS_EACH = 6;
/** From one server: a slow one leaves the others the rest (docs/libs.md has what a healthy one gets through). */
export const PRIVATE_READS_A_SERVER = 16;
/** How long a read waits to begin: for its places, and for the name of its member's server between them. */
const WAIT_MS = 12_000;
/** The most a read takes once it has begun: one try has 10 s (pds-call.ts), and a slow one gets no second. */
const READ_MS = 15_000;
/** All of it, from the first wait to the last byte: less than the 30 s web waits for a picture. */
const WHOLE_MS = 25_000;

/** `count` places for each key, kept while one of the key's reads waits or is under way. */
function placesEach<K>(count: number, waitMs: number) {
  const kept = new Map<K, { readonly places: Places; reads: number }>();
  return async <T>(key: K, use: (places: Places) => Promise<T>): Promise<T> => {
    const own = kept.get(key) ?? { places: createPlaces(count, waitMs), reads: 0 };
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
 * `unavailable`, as when its server does not answer. `read` is given the time it may take. `serverOf`: the host a
 * member's space is read from. Members whose host is not known share the places of one.
 */
export function inPlaces(
  read: (ms: number, did: Did, rkey: string, cid: string) => ReturnType<PrivateImagesPort["read"]>,
  serverOf: (did: Did) => Promise<string | undefined>,
  { waitMs, wholeMs } = { waitMs: WAIT_MS, wholeMs: WHOLE_MS },
): (did: Did, rkey: string, cid: string) => ReturnType<PrivateImagesPort["read"]> {
  const everyone = createPlaces(PRIVATE_READS_AT_ONCE, waitMs);
  const members = placesEach<Did>(PRIVATE_READS_EACH, waitMs);
  const servers = placesEach<string | undefined>(PRIVATE_READS_A_SERVER, waitMs);
  return async (did, rkey, cid) => {
    const end = performance.now() + wholeMs;
    const [waiting, whole] = [AbortSignal.timeout(waitMs), AbortSignal.timeout(wholeMs)];
    const reading = async () => ({
      ok: true as const,
      value: await read(Math.min(READ_MS, end - performance.now()), did, rkey, cid),
    });
    // Without its host the read itself says what is wrong.
    // ast-grep-ignore: no-silent-catch
    const hostNow = () => untilAbort(serverOf(did), waiting).catch(() => undefined);
    /** `host`: where the read is counted. The member may have moved while it waited: `moved`, when `asks`. */
    const readAt = (host: string | undefined, asks: boolean) =>
      servers(host, (theirs) =>
        within(theirs, waiting, () =>
          within(everyone, waiting, async () => {
            const now = asks ? await hostNow() : undefined;
            return now === undefined || now === host ? reading() : { ok: false as const, reason: "moved" as const };
          }),
        ),
      );
    // The member's place first, so that one with many pictures asks for their server a few times at once. The common
    // place last, so that nothing waits for another place while it holds one.
    const taken = members(did, (own) =>
      within(own, waiting, async () => {
        const first = await readAt(await hostNow(), true);
        // Once: whoever moves again in those seconds is read all the same, counted at the server before.
        return !first.ok && first.reason === "moved" ? readAt(await hostNow(), false) : first;
      }),
    );
    // A read that goes on past its time keeps its places until it ends: its file is still in memory.
    const ended = await untilAbort(taken, whole).catch((error: unknown) => {
      if (whole.aborted) return undefined;
      throw error;
    });
    return ended?.ok === true ? ended.value : { ok: false, reason: "unavailable" };
  };
}
