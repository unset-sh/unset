// The legal pages: the terms, the privacy notice and our domains, each a Markdown file beside this one, read at build
// time (Vite `?raw`). A file starts with front matter that holds only its version, a date; its {{holes}} are filled
// from the server's settings as plain text, and Streamdown renders the result with raw HTML off.
import domains from "./domains.md?raw";
import privacy from "./privacy.md?raw";
import terms from "./terms.md?raw";

import type { LegalDocumentName } from "./names.ts";

export const LEGAL_TITLES: Readonly<Record<LegalDocumentName, string>> = {
  terms: "Terms of service",
  privacy: "Privacy notice",
  domains: "Our domains",
};

const SOURCES: Readonly<Record<LegalDocumentName, string>> = { terms, privacy, domains };

/** The values a document's {{holes}} name. Unset ones read as "not published yet". */
export type LegalValues = Readonly<{ privacyContact: string | undefined; supportContact: string | undefined }>;
const HOLE = /\{\{(privacyContact|supportContact)\}\}/g;
const FRONT_MATTER = /^---\nversion: (\d{4}-\d{2}-\d{2})\n---\n/;

export type LegalDocument = Readonly<{ title: string; version: string; markdown: string }>;

function frontOf(name: LegalDocumentName): RegExpExecArray {
  const front = FRONT_MATTER.exec(SOURCES[name]);
  if (front === null) throw new Error(`legal: ${name}.md has no version`);
  return front;
}

/** The versions a member agrees to at sign-up (Setup › Terms), and is asked again for when either changes. */
export const AGREED_VERSIONS = { terms: frontOf("terms")[1] as string, privacy: frontOf("privacy")[1] as string };

/** A document with its version read and its holes filled; a file that lost its version is a build-time mistake. */
export function legalDocument(name: LegalDocumentName, values: LegalValues): LegalDocument {
  const source = SOURCES[name];
  const front = frontOf(name);
  const markdown = source
    .slice(front[0].length)
    .replace(HOLE, (_, key: keyof LegalValues) => values[key] ?? "(not published yet)");
  return { title: LEGAL_TITLES[name], version: front[1] as string, markdown };
}
