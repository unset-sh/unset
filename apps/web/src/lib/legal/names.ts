// The legal documents' names, apart from their Markdown: the route matcher (params/legal.ts) runs where Vite's `?raw`
// imports do not, at build time under Node, so it imports only this file.
export const LEGAL_DOCUMENTS = ["terms", "privacy", "domains"] as const;
export type LegalDocumentName = (typeof LEGAL_DOCUMENTS)[number];

/** Whether `name` is one of the documents: the route's matcher, so any other name is a 404 before a load runs. */
export const isLegalDocument = (name: string): name is LegalDocumentName =>
  (LEGAL_DOCUMENTS as readonly string[]).includes(name);
