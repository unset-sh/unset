// The report of a known-abuse match to unset's moderators (modules/image/safety.ts). It is sent as the match is found;
// when Ozone did not take it, its evidence package says so, and this sends it again, with growing waits, until Ozone did.
// It ends otherwise only with the package (docs/domains.md). A report that Ozone took and whose answer was lost comes
// twice, so one sent again is marked.
import { type JweSealer, SealError } from "@unset-sh/seal";
import type { EvidencePackages, UnreportedMatch } from "../libs/postgres/evidence-store.ts";
import { sealedContext } from "../libs/postgres/sealed-columns.ts";
import { parseDid, type Did } from "../shared/identity/index.ts";
import type { Logger } from "../shared/log/index.ts";
import { REASON_TYPES, type ServiceReportPort } from "../shared/reports/report.ts";
import type { JobsWiring } from "./jobs.ts";

/** Asked at once: an Ozone that never answers holds a pass up for ten seconds for each batch. */
const BATCH = 20;

const context = (id: string) => sealedContext("evidence.package.unreported", id);

type Deps = {
  readonly log: Logger;
  readonly sealer: Pick<JweSealer, "seal" | "unseal">;
  readonly packages: Pick<EvidencePackages, "takeUnreported" | "reported">;
  readonly report: NonNullable<ServiceReportPort>;
  readonly now?: () => Date;
};

export function createEvidenceReports({ log, sealer, packages, report, now = () => new Date() }: Deps) {
  const send = (did: Did, again: boolean) =>
    report({
      subject: { kind: "account", did },
      reasonType: REASON_TYPES.childSafetyCsam,
      comment: "A new picture matched the known-abuse hash list. Its evidence is sealed; it was not kept.",
      automated: true,
      again,
    });
  const accountOf = async ({ id, unreported }: UnreportedMatch): Promise<Did | undefined> => {
    try {
      return parseDid(new TextDecoder().decode(await sealer.unseal(unreported, context(id)))) ?? undefined;
    } catch (error) {
      if (!(error instanceof SealError)) throw error;
      return undefined;
    }
  };
  const again = async (match: UnreportedMatch) => {
    const did = await accountOf(match);
    // Kept: another copy, or a corrected key ring, may open it.
    if (did === undefined) return "unreadable";
    const answer = await send(did, true);
    if (answer === "filed") await packages.reported(match.id);
    return answer;
  };
  return {
    owe: (id: string, did: Did) => sealer.seal(new TextEncoder().encode(did), context(id)),
    first: (did: Did) => send(did, false),
    async pass(signal: AbortSignal): Promise<void> {
      for (;;) {
        signal.throwIfAborted();
        const due = await packages.takeUnreported(now(), BATCH);
        if (due.length === 0) return;
        const answers = await Promise.all(due.map(again));
        for (const answer of ["filed", "unavailable", "refused", "unreadable"] as const) {
          const count = answers.filter((each) => each === answer).length;
          if (count === 0) continue;
          if (answer === "filed") log.info("evidence.reported_again", { count });
          else log.warn("evidence.unreported", { count, reason: answer });
        }
      }
    },
  };
}

export type EvidenceReports = ReturnType<typeof createEvidenceReports>;

export const wireEvidenceReports = ({ pass }: Pick<EvidenceReports, "pass">, jobs: NonNullable<JobsWiring>) =>
  jobs.start({
    name: "evidence-reports",
    sweeps: [{ id: "due", cron: "* * * * *" }],
    timeoutMs: 5 * 60_000,
    run: (_id, signal) => pass(signal),
  });
