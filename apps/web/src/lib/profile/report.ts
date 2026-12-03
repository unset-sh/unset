// What a member can report an account for (POST /reports `reason`), with the words the report dialog shows.
export const REPORT_REASONS = {
  spam: "Spam",
  harassment: "Harassment or bullying",
  sexual: "Unwanted sexual content",
  misleading: "Impersonation or a scam",
  violation: "Something illegal or against the rules",
  other: "Something else",
} as const;
export type ReportReason = keyof typeof REPORT_REASONS;

export const isReportReason = (value: unknown): value is ReportReason =>
  typeof value === "string" && Object.hasOwn(REPORT_REASONS, value);
