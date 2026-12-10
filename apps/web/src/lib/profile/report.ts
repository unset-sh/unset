// What someone can report an account or an item for (POST /reports `reason`), with the words the report dialog shows.
export const REPORT_REASONS = {
  spam: "Spam",
  harassment: "Harassment or bullying",
  sexual: "Unwanted sexual content",
  child_safety: "A child's safety: abuse, grooming or sexual content involving a minor",
  misleading: "Impersonation or a scam",
  violation: "Something illegal or against the rules",
  other: "Something else",
} as const;
export type ReportReason = keyof typeof REPORT_REASONS;

/** Where a child-safety report can also go: Canada's national tipline, run by the Canadian Centre for Child Protection. */
export const CYBERTIP = "https://www.cybertip.ca/en/report/";

export const isReportReason = (value: unknown): value is ReportReason =>
  typeof value === "string" && Object.hasOwn(REPORT_REASONS, value);
