// Runs a second authorizer beside the one that decides and counts where they differ, before the second one takes over.
// The caller gets the first one's answer, as soon as it is there: the second is never waited for, its failure is a
// counted answer, and past a few at once it is not asked. A count names the action and the two answers, never who
// asked about whom.
import type { Authorizer, Decision } from "./index.ts";

/** One line of counts. `action` is `<kind>_<action>`, such as `profile_read`. */
export type Difference = {
  readonly action: string;
  readonly decided: Decision;
  readonly other: Decision;
  readonly count: number;
};
export type ComparisonReport = {
  /** Decisions both answered, the same or not. */
  readonly compared: number;
  /** Decisions the second was not asked about, being busy. */
  readonly skipped: number;
  readonly differences: readonly Difference[];
};

export function compareAuthorizers(
  decides: Authorizer,
  other: Authorizer,
  report: (counts: ComparisonReport) => void,
  { atOnce = 2, everyMs = 60_000 }: { readonly atOnce?: number; readonly everyMs?: number } = {},
): Authorizer {
  let asking = 0;
  let compared = 0;
  let skipped = 0;
  let differences = new Map<string, Difference>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    timer = undefined;
    const counts = { compared, skipped, differences: [...differences.values()] };
    compared = 0;
    skipped = 0;
    differences = new Map();
    report(counts);
  };
  const counted = () => {
    if (timer !== undefined) return;
    timer = setTimeout(flush, everyMs);
    // Never the reason a process stays up.
    timer.unref();
  };

  return {
    async may(principal, action, resource) {
      const answer = decides.may(principal, action, resource);
      if (asking >= atOnce) {
        skipped += 1;
        counted();
        return answer;
      }
      asking += 1;
      const second = (async () => other.may(principal, action, resource))().catch(() => "unavailable" as const);
      void Promise.all([answer, second])
        .then(([decided, found]) => {
          compared += 1;
          if (decided !== found) {
            const about = `${resource.kind}_${action}`;
            const key = `${about} ${decided} ${found}`;
            const count = (differences.get(key)?.count ?? 0) + 1;
            differences.set(key, { action: about, decided, other: found, count });
          }
          counted();
        })
        // The deciding answer threw, which its caller sees; there is nothing to compare.
        .catch(() => undefined)
        .finally(() => {
          asking -= 1;
        });
      return answer;
    },
    ready: () => decides.ready(),
  };
}
