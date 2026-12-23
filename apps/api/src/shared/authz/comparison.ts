// Runs a second authorizer beside the one that decides and counts where they differ, before the second one takes over.
// The caller gets the first one's answer, as soon as it is there: the second is never waited for, its failure is a
// counted answer, and past a few at once it is not asked. A count names the action and the two answers, never who
// asked about whom.
import type { Authorizer, Decision } from "./index.ts";

/** The second one's answer. `unverified`: it denied only for want of a level its records have not confirmed yet. */
export type SecondAnswer = { readonly decision: Decision; readonly unverified: boolean };
type Second = (...asked: Parameters<Authorizer["may"]>) => Promise<SecondAnswer>;

/** One line of counts. `action` is `<kind>_<action>`, such as `profile_read`. */
export type Difference = {
  readonly action: string;
  readonly decided: Decision;
  readonly other: Decision;
  readonly count: number;
};
export type ComparisonCounts = {
  /** Decisions both answered, the same or not. */
  readonly compared: number;
  /** Decisions the second was not asked about, being busy. */
  readonly skipped: number;
  /** Those of `compared` that differ for an unverified level; not among `differences`. */
  readonly unverified: number;
  readonly differences: readonly Difference[];
};
export type ComparisonReport = {
  readonly counts: (counts: ComparisonCounts) => void;
  /** Told at once that the second would allow what was denied; once for each action between two reports of counts. */
  readonly wider: (action: string) => void;
};

export function compareAuthorizers(
  decides: Authorizer,
  second: Second,
  report: ComparisonReport,
  { atOnce = 2, everyMs = 60_000 }: { readonly atOnce?: number; readonly everyMs?: number } = {},
): Authorizer & {
  /** Reports what was counted since the last report, with the comparisons still running, as the process stops. */
  readonly finish: () => Promise<void>;
} {
  const running = new Set<Promise<void>>();
  const nothing = () => ({ compared: 0, skipped: 0, unverified: 0, differences: new Map<string, Difference>() });
  let since = nothing();
  let told = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    const { differences, ...counts } = since;
    since = nothing();
    told = new Set();
    if (counts.compared + counts.skipped > 0) report.counts({ ...counts, differences: [...differences.values()] });
  };
  const counted = () => {
    if (timer !== undefined) return;
    timer = setTimeout(flush, everyMs);
    // Never the reason a process stays up.
    timer.unref();
  };
  const differ = (action: string, decided: Decision, other: Decision) => {
    const key = `${action} ${decided} ${other}`;
    since.differences.set(key, { action, decided, other, count: (since.differences.get(key)?.count ?? 0) + 1 });
    if (decided !== "deny" || other !== "allow" || told.has(action)) return;
    told.add(action);
    report.wider(action);
  };

  return {
    async may(principal, action, resource) {
      const answer = decides.may(principal, action, resource);
      if (running.size >= atOnce) {
        since.skipped += 1;
        counted();
        return answer;
      }
      const other = (async () => second(principal, action, resource))().catch((): SecondAnswer => ({
        decision: "unavailable",
        unverified: false,
      }));
      // The deciding answer's own error reaches its caller; there is then nothing to compare.
      // ast-grep-ignore: no-silent-catch
      const comparison = Promise.all([answer, other])
        .then(([decided, { decision, unverified }]) => {
          since.compared += 1;
          if (decided !== decision && unverified) since.unverified += 1;
          else if (decided !== decision) differ(`${resource.kind}_${action}`, decided, decision);
          counted();
        })
        .catch(() => undefined)
        .finally(() => running.delete(comparison));
      running.add(comparison);
      return answer;
    },
    ready: () => decides.ready(),
    async finish() {
      await Promise.all(running);
      flush();
    },
  };
}
