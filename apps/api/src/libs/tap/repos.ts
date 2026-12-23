// Which repos Tap follows, and how much it has yet to pass on, over its admin routes (indigo 4f47add4 cmd/tap/server.go). Tap has no list of repos to leave
// out: with TAP_FULL_NETWORK it takes one it was told to remove again at that account's next commit (firehose.go).
import { guardedFetch, internalPolicy, type NetGuard } from "../egress/index.ts";
import { isRevision } from "./event.ts";

type TapReposOptions = { readonly guard: NetGuard; readonly url: URL; readonly authorization: string };

export function createTapRepos({ guard, url, authorization }: TapReposOptions) {
  // Tap's own origin and nothing else.
  const send = guardedFetch(guard, internalPolicy("tap", [url.origin]), { timeoutMs: 10_000, maxBytes: 64 * 1024 });
  const post = async (path: string, dids: readonly string[], signal: AbortSignal): Promise<void> => {
    const answer = await send(new URL(path, url), {
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({ dids }),
      signal,
    });
    if (!answer.ok) throw new Error(`Tap answered ${answer.status}`);
  };
  /**
   * Whether Tap follows `did`, has read the whole repo and passed on what it holds, how many records that was, and up to
   * which revision it has read it, if it says a valid one.
   */
  const state = async (did: string, signal: AbortSignal) => {
    const answer = await send(new URL(`/info/${did}`, url), { headers: { authorization }, signal });
    if (answer.status === 404) return { follows: false, whole: false, records: 0, rev: undefined };
    if (!answer.ok) throw new Error(`Tap answered ${answer.status}`);
    const { state, records, rev } = (await answer.json()) as {
      readonly state?: unknown;
      readonly records?: unknown;
      readonly rev?: unknown;
    };
    return {
      follows: true,
      whole: state === "active",
      records: typeof records === "number" ? records : 0,
      rev: isRevision(rev) ? rev : undefined,
    };
  };
  const count = async (name: "outbox_buffer" | "resync_buffer", signal: AbortSignal): Promise<number> => {
    const answer = await send(new URL(`/stats/${name.replace("_", "-")}`, url), { headers: { authorization }, signal });
    const counted = answer.ok ? ((await answer.json()) as Record<string, unknown>)[name] : undefined;
    if (typeof counted !== "number") throw new Error(`Tap answered ${answer.status} without a count`);
    return counted;
  };
  return {
    /**
     * Deletes what Tap keeps of these repos: the account's handle and the address and hash of each record. What it has
     * yet to send of them it still sends. One given up here may still happen in Tap later.
     */
    remove: (dids: readonly string[], signal: AbortSignal) => post("/repos/remove", dids, signal),
    /** Follows these repos and sends every record they hold. One that Tap follows already is left as it is. */
    add: (dids: readonly string[], signal: AbortSignal) => post("/repos/add", dids, signal),
    state,
    /**
     * How many events Tap holds: those not acknowledged yet, and the commits it keeps back of repos it is reading. It
     * notes what was acknowledged in batches, at the latest every ten seconds (outbox.go).
     */
    waiting: async (signal: AbortSignal): Promise<number> => {
      const [unsent, heldBack] = await Promise.all([count("outbox_buffer", signal), count("resync_buffer", signal)]);
      return unsent + heldBack;
    },
  };
}
