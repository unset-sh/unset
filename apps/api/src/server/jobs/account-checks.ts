// One pass over the hidden accounts reported active again: each PDS is asked, and only its answer shows the account.
import type { Did } from "../../domains/identity/index.ts";

type Check = { readonly did: Did; readonly attempts: number; readonly version: string };
type Answer = { readonly active: boolean; readonly status?: string };

export type AccountCheckPorts = {
  readonly take: (limit: number) => Promise<readonly Check[]>;
  readonly settle: (check: Check, answer: Answer) => Promise<void>;
  readonly later: (check: Check, delayMs: number) => Promise<void>;
  /** Undefined when the PDS could not be asked. */
  readonly ask: (did: Did) => Promise<Answer | undefined>;
};

const RETRY_FIRST_MS = 30_000;
/** Doublings of the first wait: about an hour at most, for as long as the PDS stays silent. */
const RETRY_DOUBLINGS = 7;

export async function checkAccounts(
  ports: AccountCheckPorts,
  limit = 20,
): Promise<{ readonly count: number; readonly failed: number }> {
  const checks = await ports.take(limit);
  let failed = 0;
  await Promise.all(
    checks.map(async (check) => {
      // Counted in `failed`, which the caller logs, and asked again later.
      // ast-grep-ignore: no-silent-catch
      const answer = await ports.ask(check.did).catch(() => undefined);
      if (answer !== undefined) return ports.settle(check, answer);
      failed += 1;
      return ports.later(check, RETRY_FIRST_MS * 2 ** Math.min(check.attempts, RETRY_DOUBLINGS));
    }),
  );
  return { count: checks.length, failed };
}
