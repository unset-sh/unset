// Graceful shutdown: stop accepting, let in-flight requests finish within the grace period, run the close
// hooks together, each within HOOK_TIMEOUT_MS, and report the exit code. server-kit's onProcessEvents runs it on a signal.
export type CloseHook = () => Promise<void>;
/** The parts of Node's HTTP server a drain needs. */
export type Drainable = { close(): unknown; closeIdleConnections(): void; closeAllConnections(): void };

export const HOOK_TIMEOUT_MS = 5000;
const POLL_MS = 10;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function runHook(hook: CloseHook): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), HOOK_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      hook().then(
        () => true,
        () => false,
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Drains `server`: no new connections, idle sockets closed, in-flight requests given `graceMs`. Returns 0 when all finished, 1 when some were destroyed. */
export async function drain(
  server: Drainable,
  options: { graceMs: number; inFlight: () => number; hooks: readonly CloseHook[] },
): Promise<0 | 1> {
  server.close();
  server.closeIdleConnections();
  const deadline = performance.now() + options.graceMs;
  while (options.inFlight() > 0 && performance.now() < deadline) await sleep(POLL_MS);
  const finished = options.inFlight() === 0;
  if (!finished) server.closeAllConnections();
  await Promise.all(options.hooks.map(runHook));
  return finished ? 0 : 1;
}
