// The `legal` route parameter of /legal/<document>: one of the documents in lib/legal, else a framework 404.
import { isLegalDocument, type LegalDocumentName } from "#lib/legal/names.ts";

/** The param when it names a legal document, else undefined (kit 3.2.0 `defineParams`: undefined means no match). */
export const legal = (param: string): LegalDocumentName | undefined => (isLegalDocument(param) ? param : undefined);
