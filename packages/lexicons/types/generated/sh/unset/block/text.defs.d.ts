import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.block.text";
type $nsid = typeof $nsid;
export { $nsid };
/** Formatted text, shown like a README. */
type Main = {
    $type?: 'sh.unset.block.text';
    /**
     * Markdown: CommonMark, which readers may extend with common syntax such as GFM tables, task lists and strikethrough. Syntax a reader does not support is shown as plain text. Readers never render raw HTML and keep only http and https links. Each reader chooses how to show a picture in the text, for example as a link, or loaded through its own proxy so the address never learns who reads it.
     */
    text: string;
    /**
     * How the tables in the text look. Only the look: a reader that ignores it shows the tables its own way, and the text means the same.
     */
    tableStyle?: TableStyle;
    /**
     * How blocks of the text are aligned. Only the look: a reader that ignores it shows the text its own way, and the text means the same.
     */
    textStyle?: TextStyle;
};
export type { Main };
/** Formatted text, shown like a README. */
declare const main: l.TypedObjectSchema<"sh.unset.block.text", l.Validator<Main, Main>>;
export { main };
declare const $type = "sh.unset.block.text";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends Record<string, unknown>>(value: TValue) => value is l.MaybeTypedObject<"sh.unset.block.text", TValue>;
export declare const $build: {
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.block.text";
        text: string;
        tableStyle?: TableStyle
        /**
         * How blocks of the text are aligned. Only the look: a reader that ignores it shows the text its own way, and the text means the same.
         */
         | undefined;
        textStyle?: TextStyle | undefined;
    };
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.block.text";
        text: string;
        tableStyle?: TableStyle
        /**
         * How blocks of the text are aligned. Only the look: a reader that ignores it shows the text its own way, and the text means the same.
         */
         | undefined;
        textStyle?: TextStyle | undefined;
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    $type?: "sh.unset.block.text"
    /**
     * Markdown: CommonMark, which readers may extend with common syntax such as GFM tables, task lists and strikethrough. Syntax a reader does not support is shown as plain text. Readers never render raw HTML and keep only http and https links. Each reader chooses how to show a picture in the text, for example as a link, or loaded through its own proxy so the address never learns who reads it.
     */
     | undefined;
    text: string;
    tableStyle?: TableStyle
    /**
     * How blocks of the text are aligned. Only the look: a reader that ignores it shows the text its own way, and the text means the same.
     */
     | undefined;
    textStyle?: TextStyle | undefined;
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.block.text"
    /**
     * Markdown: CommonMark, which readers may extend with common syntax such as GFM tables, task lists and strikethrough. Syntax a reader does not support is shown as plain text. Readers never render raw HTML and keep only http and https links. Each reader chooses how to show a picture in the text, for example as a link, or loaded through its own proxy so the address never learns who reads it.
     */
     | undefined;
    text: string;
    tableStyle?: TableStyle
    /**
     * How blocks of the text are aligned. Only the look: a reader that ignores it shows the text its own way, and the text means the same.
     */
     | undefined;
    textStyle?: TextStyle | undefined;
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    $type?: "sh.unset.block.text"
    /**
     * Markdown: CommonMark, which readers may extend with common syntax such as GFM tables, task lists and strikethrough. Syntax a reader does not support is shown as plain text. Readers never render raw HTML and keep only http and https links. Each reader chooses how to show a picture in the text, for example as a link, or loaded through its own proxy so the address never learns who reads it.
     */
     | undefined;
    text: string;
    tableStyle?: TableStyle
    /**
     * How blocks of the text are aligned. Only the look: a reader that ignores it shows the text its own way, and the text means the same.
     */
     | undefined;
    textStyle?: TextStyle | undefined;
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    $type?: "sh.unset.block.text"
    /**
     * Markdown: CommonMark, which readers may extend with common syntax such as GFM tables, task lists and strikethrough. Syntax a reader does not support is shown as plain text. Readers never render raw HTML and keep only http and https links. Each reader chooses how to show a picture in the text, for example as a link, or loaded through its own proxy so the address never learns who reads it.
     */
     | undefined;
    text: string;
    tableStyle?: TableStyle
    /**
     * How blocks of the text are aligned. Only the look: a reader that ignores it shows the text its own way, and the text means the same.
     */
     | undefined;
    textStyle?: TextStyle | undefined;
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    $type?: "sh.unset.block.text"
    /**
     * Markdown: CommonMark, which readers may extend with common syntax such as GFM tables, task lists and strikethrough. Syntax a reader does not support is shown as plain text. Readers never render raw HTML and keep only http and https links. Each reader chooses how to show a picture in the text, for example as a link, or loaded through its own proxy so the address never learns who reads it.
     */
     | undefined;
    text: string;
    tableStyle?: TableStyle
    /**
     * How blocks of the text are aligned. Only the look: a reader that ignores it shows the text its own way, and the text means the same.
     */
     | undefined;
    textStyle?: TextStyle | undefined;
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    $type?: "sh.unset.block.text"
    /**
     * Markdown: CommonMark, which readers may extend with common syntax such as GFM tables, task lists and strikethrough. Syntax a reader does not support is shown as plain text. Readers never render raw HTML and keep only http and https links. Each reader chooses how to show a picture in the text, for example as a link, or loaded through its own proxy so the address never learns who reads it.
     */
     | undefined;
    text: string;
    tableStyle?: TableStyle
    /**
     * How blocks of the text are aligned. Only the look: a reader that ignores it shows the text its own way, and the text means the same.
     */
     | undefined;
    textStyle?: TextStyle | undefined;
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.block.text"
    /**
     * Markdown: CommonMark, which readers may extend with common syntax such as GFM tables, task lists and strikethrough. Syntax a reader does not support is shown as plain text. Readers never render raw HTML and keep only http and https links. Each reader chooses how to show a picture in the text, for example as a link, or loaded through its own proxy so the address never learns who reads it.
     */
     | undefined;
    text: string;
    tableStyle?: TableStyle
    /**
     * How blocks of the text are aligned. Only the look: a reader that ignores it shows the text its own way, and the text means the same.
     */
     | undefined;
    textStyle?: TextStyle | undefined;
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    $type?: "sh.unset.block.text"
    /**
     * Markdown: CommonMark, which readers may extend with common syntax such as GFM tables, task lists and strikethrough. Syntax a reader does not support is shown as plain text. Readers never render raw HTML and keep only http and https links. Each reader chooses how to show a picture in the text, for example as a link, or loaded through its own proxy so the address never learns who reads it.
     */
     | undefined;
    text: string;
    tableStyle?: TableStyle
    /**
     * How blocks of the text are aligned. Only the look: a reader that ignores it shows the text its own way, and the text means the same.
     */
     | undefined;
    textStyle?: TextStyle | undefined;
}>;
/** Lines of the tables in the text, beside the Markdown and never in it. Each switch left out means the reader's usual lines. A reader that ignores this shows the tables its own way. */
type TableStyle = {
    $type?: 'sh.unset.block.text#tableStyle';
    /**
     * Hide the line under each table's header row.
     */
    hideHeaderLine?: boolean;
    /**
     * Hide the lines between body rows.
     */
    hideRowLines?: boolean;
    /**
     * Show lines between columns.
     */
    showColumnLines?: boolean;
    /**
     * Show a line around each table.
     */
    showOutline?: boolean;
    /**
     * Single cell sides, one entry for each table that has them.
     */
    tables?: TableEdges[];
};
export type { TableStyle };
/** Lines of the tables in the text, beside the Markdown and never in it. Each switch left out means the reader's usual lines. A reader that ignores this shows the tables its own way. */
declare const tableStyle: l.TypedObjectSchema<"sh.unset.block.text#tableStyle", l.Validator<TableStyle, TableStyle>>;
export { tableStyle };
/** Single cell sides of one table, shown or hidden whatever the switches say. */
type TableEdges = {
    $type?: 'sh.unset.block.text#tableEdges';
    /**
     * The block this look was made for: one fingerprint for each of its source lines, in order. A table's delimiter row is left out.
     */
    lines: LineFingerprint[];
    /**
     * Two neighbouring cells share one edge, so each side is stored once. A reader ignores an edge the table has no place for; when two entries name the same edge, the later one counts.
     */
    edges: Edge[];
};
export type { TableEdges };
/** Single cell sides of one table, shown or hidden whatever the switches say. */
declare const tableEdges: l.TypedObjectSchema<"sh.unset.block.text#tableEdges", l.Validator<TableEdges, TableEdges>>;
export { tableEdges };
/** One cell side. The top of the cell in row r and column c (rows from 0 with the header as row 0, columns from 0) is horizontal line r, cell c; its bottom is horizontal line r + 1, cell c; its left is vertical line c, cell r; its right is vertical line c + 1, cell r. */
type Edge = {
    $type?: 'sh.unset.block.text#edge';
    /**
     * horizontal: a side between rows; vertical: a side between columns.
     */
    direction: 'horizontal' | 'vertical' | l.UnknownString;
    /**
     * Which grid line, from 0 at the top edge (horizontal) or the left edge (vertical).
     */
    line: number;
    /**
     * Which cell along that line: the column for a horizontal line, the row for a vertical one.
     */
    cell: number;
    /**
     * Hide this side. Left out, the side is shown.
     */
    hide?: boolean;
};
export type { Edge };
/** One cell side. The top of the cell in row r and column c (rows from 0 with the header as row 0, columns from 0) is horizontal line r, cell c; its bottom is horizontal line r + 1, cell c; its left is vertical line c, cell r; its right is vertical line c + 1, cell r. */
declare const edge: l.TypedObjectSchema<"sh.unset.block.text#edge", l.Validator<Edge, Edge>>;
export { edge };
/** Alignment of paragraphs, headings and block quotes, beside the Markdown and never in it. A block not listed keeps the reader's start side. A reader that ignores this shows the text its own way. */
type TextStyle = {
    $type?: 'sh.unset.block.text#textStyle';
    /**
     * One entry for each aligned block.
     */
    align?: BlockAlign[];
};
export type { TextStyle };
/** Alignment of paragraphs, headings and block quotes, beside the Markdown and never in it. A block not listed keeps the reader's start side. A reader that ignores this shows the text its own way. */
declare const textStyle: l.TypedObjectSchema<"sh.unset.block.text#textStyle", l.Validator<TextStyle, TextStyle>>;
export { textStyle };
/** The alignment of one block. */
type BlockAlign = {
    $type?: 'sh.unset.block.text#blockAlign';
    /**
     * The block this look was made for: one fingerprint for each of its source lines, in order. A table's delimiter row is left out.
     */
    lines: LineFingerprint[];
    /**
     * center, or end: the right side in left-to-right text.
     */
    value: 'center' | 'end' | l.UnknownString;
};
export type { BlockAlign };
/** The alignment of one block. */
declare const blockAlign: l.TypedObjectSchema<"sh.unset.block.text#blockAlign", l.Validator<BlockAlign, BlockAlign>>;
export { blockAlign };
/** The first 8 lowercase hexadecimal characters of SHA-256 over one source line as UTF-8, with every space and tab removed. Lines end as CommonMark defines. Blocks are read as CommonMark with the GFM table extension only: no math and no footnote extension. A look applies to a top-level block whose lines give exactly these fingerprints, in order, and which ends there: the next line is blank, the end of the text, or the start of another top-level block. Looks with the same fingerprints go to the matching blocks in order; if their numbers differ, none applies. */
type LineFingerprint = string;
export type { LineFingerprint };
/** The first 8 lowercase hexadecimal characters of SHA-256 over one source line as UTF-8, with every space and tab removed. Lines end as CommonMark defines. Blocks are read as CommonMark with the GFM table extension only: no math and no footnote extension. A look applies to a top-level block whose lines give exactly these fingerprints, in order, and which ends there: the next line is blank, the end of the text, or the start of another top-level block. Looks with the same fingerprints go to the matching blocks in order; if their numbers differ, none applies. */
declare const lineFingerprint: l.StringSchema<{
    readonly minLength: 8;
    readonly maxLength: 8;
}>;
export { lineFingerprint };
