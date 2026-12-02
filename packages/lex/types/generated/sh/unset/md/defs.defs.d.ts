import { l } from '@atproto/lex-schema';
import * as EmbedDefs from '../embed/defs.defs.ts';
declare const $nsid = "sh.unset.md.defs";
type $nsid = typeof $nsid;
export { $nsid };
/** A markdown document, embedded in a parent record. The text is CommonMark; readers may also honor GFM tables, task lists and strikethrough. Raw HTML is not rendered. A picture destination is an at:// URI equal to one images[].image.uri; an http or https image address is not allowed. Table borders, column widths, paragraph alignment and line fingerprints are not fields of a document. */
type Document = {
    $type?: 'sh.unset.md.defs#document';
    /**
     * The markdown source.
     */
    text: string;
    /**
     * The library images the text shows, each listed once, with alt text and optional crop.
     */
    images?: EmbedDefs.ImageRef[];
};
export type { Document };
/** A markdown document, embedded in a parent record. The text is CommonMark; readers may also honor GFM tables, task lists and strikethrough. Raw HTML is not rendered. A picture destination is an at:// URI equal to one images[].image.uri; an http or https image address is not allowed. Table borders, column widths, paragraph alignment and line fingerprints are not fields of a document. */
declare const document: l.TypedObjectSchema<"sh.unset.md.defs#document", l.Validator<Document, Document>>;
export { document };
