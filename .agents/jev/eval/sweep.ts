// Try other thresholds on saved Jev readings, without calling Jev again.
// `node eval/sweep.ts ../../.agents/artifacts/jev-spike-long-DATE.json ...` prints one line per variant and threshold.
import { readFileSync } from "node:fs";
import cases from "./cases.json" with { type: "json" };
import { evaluate, pickFromReading, type Case, type Reading } from "./score.ts";

const split = process.argv.find((a) => a.startsWith("--split="))?.slice(8) ?? "dev";
const labelled = (cases.cases as Case[]).filter((c) => split === "all" || c.split === split);

for (const file of process.argv.slice(2).filter((a) => !a.startsWith("--"))) {
  const saved = JSON.parse(readFileSync(file, "utf8")) as { variant: string; readings: (Reading & { id: string })[] };
  const byId = new Map(saved.readings.map((r) => [r.id, r]));
  const readings = labelled.map((c) => byId.get(c.id) as Reading);
  for (const specialist of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7]) {
    for (const leadMin of [specialist, 0.05]) {
      const flag = 0.3;
      const m = evaluate(
        labelled,
        readings.map((r) => pickFromReading(r, specialist, leadMin)),
        { specialist, sensitive: flag, review: flag },
      );
      process.stdout.write(
        `${saved.variant.padEnd(8)} role>=${specialist} lead>=${leadMin}  lead hit ${m.leadHit}  exact ${m.exactSet}  precision ${m.setPrecision}  recall ${m.setRecall}  suggested ${m.suggested}  tier ${m.tierAgreement}  sensitive p/r ${m.sensitive.precision}/${m.sensitive.recall}\n`,
      );
    }
  }
}
