// A report to unset's moderators (Ozone): what it is about and why. Members file through their own PDS
// (libs/atproto/pds/report.ts); visitors and unset's automatic checks file in unset's own name
// (libs/ozone/service-report.ts).
import { fitsGraphemes, headOf } from "../graphemes.ts";
import type { Did } from "../identity/index.ts";

/** A whole account, or one public repo record at one version. Ozone refuses space records, so those go as the account. */
export type ReportSubject =
  | { readonly kind: "account"; readonly did: Did }
  | { readonly kind: "record"; readonly uri: string; readonly cid: string };

/** The subject as com.atproto.moderation.createReport takes it. */
export const subjectRef = (subject: ReportSubject) =>
  subject.kind === "account"
    ? { $type: "com.atproto.admin.defs#repoRef", did: subject.did }
    : { $type: "com.atproto.repo.strongRef", uri: subject.uri, cid: subject.cid };

/** The account a report is against: the subject itself, or the record's owner. */
export const reportedAccount = (subject: ReportSubject): Did =>
  subject.kind === "account" ? subject.did : (subject.uri.slice("at://".length).split("/")[0] as Did);

/** The reason types unset sends, as com.atproto.moderation.defs and tools.ozone.report.defs name them. */
export const REASON_TYPES = {
  spam: "com.atproto.moderation.defs#reasonSpam",
  rude: "com.atproto.moderation.defs#reasonRude",
  sexual: "com.atproto.moderation.defs#reasonSexual",
  misleading: "com.atproto.moderation.defs#reasonMisleading",
  violation: "com.atproto.moderation.defs#reasonViolation",
  other: "com.atproto.moderation.defs#reasonOther",
  childSafety: "tools.ozone.report.defs#reasonChildSafetyOther",
  childSafetyCsam: "tools.ozone.report.defs#reasonChildSafetyCSAM",
  sexualUnlabeled: "tools.ozone.report.defs#reasonSexualUnlabeled",
  graphicViolence: "tools.ozone.report.defs#reasonViolenceGraphicContent",
} as const;
export type ReasonType = (typeof REASON_TYPES)[keyof typeof REASON_TYPES];

/** What a person may report something for, in unset's words. */
export const REASONS = ["spam", "harassment", "sexual", "child_safety", "misleading", "violation", "other"] as const;
export type Reason = (typeof REASONS)[number];

/** Each reason as Ozone receives it. A child-safety report is urgent. */
export const REASON_TYPE: Readonly<Record<Reason, ReasonType>> = {
  spam: REASON_TYPES.spam,
  harassment: REASON_TYPES.rude,
  sexual: REASON_TYPES.sexual,
  child_safety: REASON_TYPES.childSafety,
  misleading: REASON_TYPES.misleading,
  violation: REASON_TYPES.violation,
  other: REASON_TYPES.other,
};

export type ServiceReport = {
  readonly subject: ReportSubject;
  readonly reasonType: ReasonType;
  /** At most COMMENT_GRAPHEMES graphemes; longer is cut. */
  readonly comment?: string;
  /** Filed by one of unset's checks rather than for a person. */
  readonly automated: boolean;
  /** Sent before, without an answer that it was taken: the moderators may have it already, and are told so. */
  readonly again?: boolean;
};

/** `refused`: Ozone answered that it will not take this report. Undefined when unset has no Ozone or no identity. */
export type ServiceReportPort = ((report: ServiceReport) => Promise<"filed" | "unavailable" | "refused">) | undefined;

/** com.atproto.moderation.createReport `reason` maxGraphemes. */
const COMMENT_GRAPHEMES = 2000;
const CUT = "… [cut to fit]";

/** `text` cut to the report comment's limit, marked where it was cut. */
export function fitComment(text: string): string {
  // The marker is plain characters, one grapheme each.
  return fitsGraphemes(text, COMMENT_GRAPHEMES) ? text : headOf(text, COMMENT_GRAPHEMES - CUT.length) + CUT;
}
