// The server never sees chat text, so the moderators get the messages labelled as the reporter's word.

/** `mine`: the reporter's own message. */
export type ReportedLine = { readonly mine: boolean; readonly at: number; readonly text: string };

/** com.atproto.moderation.createReport `reason` maxGraphemes. */
export const COMMENT_GRAPHEMES = 2000;
const CUT = "… [cut to fit]";
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Line breaks, control and bidi characters, so one message cannot start a line that reads as the template's. */
const BREAKING = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu;

const line = (label: string, { mine, at, text }: ReportedLine) =>
  `${label} (${new Date(at).toISOString()}, ${mine ? "reporter" : "reported member"}): ${text.replace(BREAKING, " ")}`;

/** The reported message goes first, so a cut drops the oldest context. */
export function chatReportComment(
  reason: string,
  message: ReportedLine | undefined,
  earlier: readonly ReportedLine[],
): string {
  const lines = [
    `Reported from chat: ${reason}.`,
    "Supplied by the reporter: their browser decrypted these messages; the server cannot confirm them.",
    message === undefined ? "No message attached." : line("Reported message", message),
    ...[...earlier].reverse().map((entry) => line("Earlier", entry)),
  ];
  const parts = Array.from(graphemes.segment(lines.join("\n")), (part) => part.segment);
  if (parts.length <= COMMENT_GRAPHEMES) return parts.join("");
  return parts.slice(0, COMMENT_GRAPHEMES - [...graphemes.segment(CUT)].length).join("") + CUT;
}
