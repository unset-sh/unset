// The words a profile form was opened on, beside those sent or read since. A browser sends each line end as CRLF, hidden
// fields included (HTML, "converting an entry list to a list of name-value pairs"), and a record may hold any.

/** `text` with every line end as a plain newline, as a profile is saved. */
export const plainLines = (text: string): string => text.replace(/\r\n?/g, "\n");

type Words = { readonly displayName?: string | undefined; readonly description?: string | undefined };

/** Whether both hold the same name and description, whichever line ends they have. */
export const sameWords = (one: Words, other: Words): boolean =>
  (["displayName", "description"] as const).every(
    (field) => plainLines(one[field] ?? "") === plainLines(other[field] ?? ""),
  );
