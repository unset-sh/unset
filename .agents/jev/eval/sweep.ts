// Try other thresholds on saved Jev readings, without calling Jev again.
// `node eval/sweep.ts ../../.agents/artifacts/jev-spike-long-DATE.json ...` prints one line per variant and threshold.
import { readFileSync } from "node:fs";
import cases from "./cases.json" with { type: "json" };
import { evaluate, pickFromReading, type Case, type Reading } from "./score.ts";

const labelled = cases.cases as Case[];

for (const file of process.argv.slice(2)) {
  const saved = JSON.parse(readFileSync(file, "utf8")) as { variant: string; readings: (Reading & { id: string })[] };
  const byId = new Map(saved.readings.map((r) => [r.id, r]));
  const readings = labelled.map((c) => byId.get(c.id) as Reading);
  for (const specialist of [0.2, 0.3, 0.4, 0.5, 0.6, 0.7]) {
    for (const flag of [0.3, 0.5, 0.7]) {
      const m = evaluate(
        labelled,
        readings.map((r) => pickFromReading(r, specialist)),
        { specialist, sensitive: flag, review: flag },
      );
      process.stdout.write(
        `${saved.variant.padEnd(8)} suggest>=${specialist} flag>=${flag}  specialist ${m.specialistAccuracy} (suggested ${m.specialistSuggested}, right when suggested ${m.specialistAccuracyWhenSuggested})  tier ${m.tierAgreement}  sensitive p/r ${m.sensitive.precision}/${m.sensitive.recall}  review p/r ${m.review.precision}/${m.review.recall}\n`,
      );
    }
  }
}
