// Pure scoring for the rule checks: how well a yes/no probability finds the subjects that break a rule.
export interface RuleCase {
  id: string;
  rule: string;
  breaks: boolean;
  subject: string;
}

export interface CheckMetrics {
  threshold: number;
  accuracy: number;
  precision: number;
  recall: number;
  falseAlarms: string[];
  missed: string[];
}

const ratio = (n: number, d: number) => (d === 0 ? 0 : Math.round((n / d) * 1000) / 1000);

/** A case is flagged when its probability of "breaks the rule" reaches the threshold. */
export function evaluateChecks(
  cases: readonly RuleCase[],
  probabilities: readonly number[],
  threshold: number,
): CheckMetrics {
  const rows = cases.map((c, i) => ({ c, flagged: (probabilities[i] ?? 0) >= threshold }));
  const caught = rows.filter((r) => r.c.breaks && r.flagged).length;
  const flagged = rows.filter((r) => r.flagged).length;
  const breaking = rows.filter((r) => r.c.breaks).length;
  return {
    threshold,
    accuracy: ratio(rows.filter((r) => r.c.breaks === r.flagged).length, rows.length),
    precision: ratio(caught, flagged),
    recall: ratio(caught, breaking),
    falseAlarms: rows.filter((r) => !r.c.breaks && r.flagged).map((r) => r.c.id),
    missed: rows.filter((r) => r.c.breaks && !r.flagged).map((r) => r.c.id),
  };
}
