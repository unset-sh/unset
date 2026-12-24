// The automatic text checks on what a member saves, all on unset's own servers. A record holding an address on the
// known-abuse list is not saved, nor one nested too deep to be read whole. A saved record the classifier scores
// harmful, or that holds a listed term, goes to unset's moderators in Ozone for review; nothing is removed
// automatically. Text in a space is checked the same way, and its report names the author and the place, never the
// words.
import type { Did } from "../identity/index.ts";
import type { Logger } from "../log/index.ts";
import {
  fitComment,
  REASON_TYPES,
  type ReportSubject,
  type ServiceReport,
  type ServiceReportPort,
} from "../reports/report.ts";
import { blockedAddress, type SafetyLists, termHits } from "./lists.ts";
import { recordText } from "./record-text.ts";

export type Score = { readonly label: string; readonly score: number };
/** Each label's highest score across `words`, or `unavailable` when the classifier did not answer. */
export type TextClassifier = (words: readonly string[]) => Promise<readonly Score[] | "unavailable">;
/** A score at `threshold` or above on a `flag` or `childSafety` label flags the text; `childSafety` reports as such. */
export type ClassifierPolicy = {
  readonly threshold: number;
  readonly flag: ReadonlySet<string>;
  readonly childSafety: ReadonlySet<string>;
};

/**
 * Who wrote, and where: a repo, whose records Ozone can name, or a space, described in words, whose records it
 * cannot (deploy/services/ozone/README.md).
 */
export type Where = { readonly author: Did } & ({ readonly repo: Did } | { readonly space: string });

export type Written = {
  readonly collection: string;
  readonly rkey: string;
  readonly record: Readonly<Record<string, unknown>>;
};

export type TextScreen = {
  /**
   * Whether `write` may not be saved: it holds a listed address, which is reported in the background, or nests too deep
   * to be read whole.
   */
  refuses(write: Written): boolean;
  /** Checks a record once it is saved with `cid`, and reports what it flags. Never throws. */
  saved(write: Written, cid: string): Promise<void>;
  /** Resolves when the background reports started so far are done. */
  settled(): Promise<void>;
};

export const OPEN_SCREEN: TextScreen = {
  refuses: () => false,
  saved: () => Promise.resolve(),
  settled: () => Promise.resolve(),
};

/**
 * Saves a text that is no card, such as a name, a description or a join form: `save` runs only when `screen` lets
 * `write` through, and what was saved is then checked in the background, as a card is (documents/own-documents.ts).
 * `write` holds only what the member sends now, so a text saved before is never judged again. `cidOf` gives the saved
 * record's version, for a report that names it.
 */
export async function saveScreened<T extends { readonly ok: boolean }>(
  screen: TextScreen,
  write: Written,
  save: () => Promise<T>,
  cidOf: (saved: T) => string = () => "",
): Promise<T | "refused"> {
  if (screen.refuses(write)) return "refused";
  const saved = await save();
  if (saved.ok) void screen.saved(write, cidOf(saved));
  return saved;
}

export type TextSafetyDeps = {
  readonly lists: () => SafetyLists;
  readonly classifier?: { readonly classify: TextClassifier; readonly policy: ClassifierPolicy };
  readonly review: ServiceReportPort;
  readonly log: Logger;
};

const PREFIX = "Automatic text check by unset";

export function createTextSafety(deps: TextSafetyDeps): (where: Where) => TextScreen {
  const file = async (report: Pick<ServiceReport, "subject" | "reasonType">, comment: string, kind: string) => {
    deps.log.info("text_check.flagged", { kind });
    if (deps.review === undefined) {
      deps.log.warn("text_check.unfiled", { kind, reason: "unconfigured" });
      return;
    }
    try {
      const answer = await deps.review({ ...report, comment: fitComment(comment), automated: true });
      if (answer !== "filed") deps.log.warn("text_check.unfiled", { kind, reason: answer });
    } catch (error) {
      deps.log.warn("text_check.unfiled", { kind, reason: error instanceof Error ? error.name : "thrown" });
    }
  };

  return (where) => {
    const pending = new Set<Promise<void>>();
    const place = (write: Written) =>
      "space" in where ? ` In ${where.space}, ${write.collection} ${write.rkey}.` : "";
    const subjectOf = (write: Written, cid: string): ReportSubject =>
      "repo" in where
        ? { kind: "record", uri: `at://${where.repo}/${write.collection}/${write.rkey}`, cid }
        : { kind: "account", did: where.author };

    return {
      refuses(write) {
        const { urls, tooDeep = false } = recordText(write.record);
        if (!blockedAddress(deps.lists(), urls)) return tooDeep;
        const filing = file(
          {
            subject: { kind: "account", did: where.author },
            reasonType: REASON_TYPES.childSafetyCsam,
          },
          `${PREFIX}: an address on the known-abuse list; the record was not saved.${place(write)}`,
          "address",
        );
        pending.add(filing);
        void filing.finally(() => pending.delete(filing));
        return true;
      },

      async saved(write, cid) {
        const { words } = recordText(write.record);
        if (words.length === 0) return;
        const terms = termHits(deps.lists(), words);
        const flagged: Score[] = [];
        if (deps.classifier !== undefined) {
          const { classify, policy } = deps.classifier;
          const scores = await classify(words).catch(() => "unavailable" as const);
          if (scores === "unavailable") deps.log.warn("text_check.unavailable", { kind: "classifier" });
          else
            flagged.push(
              ...scores.filter(
                (score) =>
                  score.score >= policy.threshold &&
                  (policy.flag.has(score.label) || policy.childSafety.has(score.label)),
              ),
            );
        }
        if (terms === 0 && flagged.length === 0) return;
        const child = flagged.some((score) => deps.classifier?.policy.childSafety.has(score.label));
        const found = [
          ...(flagged.length === 0
            ? []
            : [`classifier labels ${flagged.map((score) => `${score.label} ${score.score.toFixed(2)}`).join(", ")}`]),
          ...(terms === 0 ? [] : [`${terms} known-abuse term${terms === 1 ? "" : "s"}`]),
        ];
        await file(
          {
            subject: subjectOf(write, cid),
            reasonType:
              terms > 0 ? REASON_TYPES.childSafetyCsam : child ? REASON_TYPES.childSafety : REASON_TYPES.other,
          },
          `${PREFIX}: ${found.join("; ")}.${place(write)}`,
          terms > 0 ? "term" : "classifier",
        );
      },

      async settled() {
        await Promise.all([...pending]);
      },
    };
  };
}
