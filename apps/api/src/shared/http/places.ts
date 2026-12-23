// How much of one kind of heavy work an API process does at once: a number of places given in turn, and one each for a
// member. Picture uploads (upload-places.ts), link previews (modules/page/link-previews), private pictures
// (modules/image/private-reads.ts) and the picture screening job (modules/image/page-pictures.ts) use it.

/** `busy`: no place came free, or this member already has one. `incomplete`: the caller left before it began. */
export type NoPlace = "busy" | "incomplete";
export type Taken<T, R = NoPlace> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: R };

export type Places = ReturnType<typeof createPlaces>;

/**
 * `count` places, given in the order they were asked for: how to give one back, or null after `waitMs` without one or
 * once `signal` aborts, which takes the caller out of the line.
 */
export function createPlaces(count: number, waitMs: number) {
  const waiting = new Set<() => void>();
  let free = count;
  const giveBack = () => {
    const [next] = waiting;
    if (next === undefined) free += 1;
    else {
      waiting.delete(next);
      next();
    }
  };
  return async (signal: AbortSignal): Promise<(() => void) | null> => {
    if (signal.aborted) return null;
    if (free > 0) {
      free -= 1;
      return giveBack;
    }
    const { promise, resolve } = Promise.withResolvers<(() => void) | null>();
    const leave = () => {
      waiting.delete(next);
      settle(null);
    };
    const late = setTimeout(leave, waitMs);
    const settle = (place: (() => void) | null) => {
      clearTimeout(late);
      signal.removeEventListener("abort", leave);
      resolve(place);
    };
    const next = () => settle(giveBack);
    signal.addEventListener("abort", leave, { once: true });
    waiting.add(next);
    return promise;
  };
}

/** Runs `work` in one of `places`, given back however it ends. */
export async function within<T, R>(
  places: Places,
  signal: AbortSignal,
  work: () => Promise<Taken<T, R>>,
): Promise<Taken<T, R | NoPlace>> {
  const giveBack = await places(signal);
  if (giveBack === null) return { ok: false, reason: signal.aborted ? "incomplete" : "busy" };
  try {
    // The caller left as the place came: nobody would get the answer.
    return signal.aborted ? { ok: false, reason: "incomplete" } : await work();
  } finally {
    giveBack();
  }
}

/** Runs `work` as the one thing `member` has under way, or answers `busy` while there is another. */
export function createOneEach() {
  const members = new Set<string>();
  return async <T, R>(member: string, work: () => Promise<Taken<T, R>>): Promise<Taken<T, R | NoPlace>> => {
    if (members.has(member)) return { ok: false, reason: "busy" };
    members.add(member);
    try {
      return await work();
    } finally {
      members.delete(member);
    }
  };
}
