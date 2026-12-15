// One chat client per browser storage at a time: two clients on one IndexedDB crypto store corrupt it. This takes a Web
// Locks API lock: a request with an abort signal waits a bounded time, `steal` takes the lock and rejects the holder's
// promise, and the browser frees a lock when its page goes. The box is framed cross-site, so its locks are its own.
// shortcut: two tabs reloaded together can both reach the hop and share its one state cookie, so one of them fails
// to sign in and offers "Try again"; announce hops on a BroadcastChannel (old domain/tab-lock.ts) once a tester run or a
// member's report shows that "Try again".

export const TAB_LOCK = "unset-chat";
/** How long a page waits for the lock: a reload meets its previous page's lock, which goes a moment after unload. */
const GRACE_MS = 1_000;

export type TabLock = "held" | "elsewhere" | "unavailable";

/**
 * Take this origin's chat lock and hold it for the page's life. "if_free" waits up to the grace and then counts it as
 * held elsewhere; "take_over" takes it from the holder, which hears `onLost`. No Web Locks API, or a refusal, is
 * "unavailable": chat must not run (fail closed).
 */
export function holdTabLock(
  locks: LockManager | undefined,
  how: "if_free" | "take_over",
  onLost: () => void,
  graceMs = GRACE_MS,
): Promise<TabLock> {
  if (locks === undefined) return Promise.resolve("unavailable");
  return new Promise((resolve) => {
    let granted = false;
    const grace = AbortSignal.timeout(graceMs);
    locks
      .request(TAB_LOCK, how === "take_over" ? { steal: true } : { signal: grace }, () => {
        granted = true;
        resolve("held");
        return new Promise<never>(() => undefined);
      })
      .catch(() => {
        if (granted) return onLost();
        resolve(how === "if_free" && grace.aborted ? "elsewhere" : "unavailable");
      });
  });
}
