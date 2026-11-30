// Try other thresholds on saved Jev readings, without calling Jev again.
// `node eval/sweep.ts ../../.agents/artifacts/jev-spike-long-DATE.json ...` prints one line per variant and threshold.
import { readFileSync } from "node:fs";
import cases from "./cases.json" with { type: "json" };
import { readingFromFeatures } from "./atomic.ts";
import { evaluate, pickFromReading, type Case, type Reading } from "./score.ts";

const split = process.argv.find((a) => a.startsWith("--split="))?.slice(8) ?? "dev";
const labelled = (cases.cases as Case[]).filter((c) => split === "all" || c.split === split);

for (const file of process.argv.slice(2).filter((a) => !a.startsWith("--"))) {
  const saved = JSON.parse(readFileSync(file, "utf8")) as { variant: string; readings: (Reading & { id: string })[] };
  const byId = new Map(saved.readings.map((r) => [r.id, r]));
  const readings = labelled.map((c) => {
    const r = byId.get(c.id) as Reading;
    return r.features ? readingFromFeatures(r.features) : r;
  });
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

// Tier cut-offs: the difficulty score below which Haiku is enough and from which Opus is used.
for (const file of process.argv.slice(2).filter((a) => !a.startsWith("--"))) {
  const saved = JSON.parse(readFileSync(file, "utf8")) as { variant: string; readings: (Reading & { id: string })[] };
  const byId = new Map(saved.readings.map((r) => [r.id, r]));
  const readings = labelled.map((c) => {
    const r = byId.get(c.id) as Reading;
    return r.features ? readingFromFeatures(r.features) : r;
  });
  for (const haikuBelow of [0.8, 1, 1.2, 1.5, 1.8]) {
    for (const opusFrom of [2, 2.3, 2.5, 2.8, 3.2]) {
      for (const flag of [0.3, 0.5, 0.7, 1.1]) {
        const m = evaluate(
          labelled,
          readings.map((r) => pickFromReading(r, 0.2, 0.05)),
          { specialist: 0.2, sensitive: flag, review: flag, tier: { haikuBelow, opusFrom } },
        );
        process.stdout.write(
          `tier ${saved.variant.padEnd(8)} haiku<${haikuBelow} opus>=${opusFrom} sensitive>=${flag}  agree ${m.tierAgreement}  too low ${m.tierTooLow}  too high ${m.tierTooHigh}\n`,
        );
      }
    }
  }
}
