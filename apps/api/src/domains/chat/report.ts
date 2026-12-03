// The server never sees chat text, so the moderators get the messages labelled as the reporter's word.

/** `mine`: the reporter's own message. */
export type ReportedLine = { readonly mine: boolean; readonly at: number; readonly text: string };

/** com.atproto.moderation.createReport `reason` maxGraphemes. */
export const COMMENT_GRAPHEMES = 2000;
const CUT = "… [cut to fit]";
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const line = (label: string, { mine, at, text }: ReportedLine) =>
  `${label} (${new Date(at).toISOString()}, ${mine ? "reporter" : "reported member"}): ${text}`;

/** The reported message goes first, so a cut drops the oldest context. */
export function chatReportComment(
  reason: string,
  message: ReportedLine | undefined,
  earlier: readonly ReportedLine[],
): string {
  const lines = [
    `Reported from chat: ${reason}.`,
    message === undefined
      ? "No message attached."
      : "Supplied by the reporter: their browser decrypted these messages; the server cannot confirm them.",
    ...(message === undefined ? [] : [line("Reported message", message)]),
    ...[...earlier].reverse().map((entry) => line("Earlier", entry)),
  ];
  const parts = Array.from(graphemes.segment(lines.join("\n")), (part) => part.segment);
  if (parts.length <= COMMENT_GRAPHEMES) return parts.join("");
  return parts.slice(0, COMMENT_GRAPHEMES - [...graphemes.segment(CUT)].length).join("") + CUT;
}
