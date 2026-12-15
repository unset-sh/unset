// Prints what publishing the sh.unset lexicons on the AT Protocol network needs: a com.atproto.lexicon.schema record
// per document, keyed by its NSID, and a `_lexicon.<authority>` DNS TXT record `did=<DID>` per authority. It writes
// nothing, reads no credential and makes no network call: the account holder creates the records and sets the DNS.
//
//   bun scripts/publish-network.ts --did <did>
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SCHEMA_COLLECTION = "com.atproto.lexicon.schema";
const LEXICONS = join(import.meta.dirname, "..", "lexicons", "sh", "unset");

export type LexiconDocument = { id: string } & Record<string, unknown>;

export function authorityDomain(nsid: string): string {
  const segments = nsid.split(".");
  return segments.slice(0, -1).reverse().join(".");
}

export function txtName(nsid: string): string {
  return `_lexicon.${authorityDomain(nsid)}`;
}

export function schemaRecord(document: LexiconDocument): { rkey: string; record: Record<string, unknown> } {
  return { rkey: document.id, record: { $type: SCHEMA_COLLECTION, ...document } };
}

export function groupByAuthority(nsids: string[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const nsid of [...nsids].sort()) {
    const name = txtName(nsid);
    groups.set(name, [...(groups.get(name) ?? []), nsid]);
  }
  return groups;
}

export function readDocuments(folder: string): LexiconDocument[] {
  const documents: LexiconDocument[] = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) documents.push(...readDocuments(path));
    else if (entry.name.endsWith(".json")) documents.push(JSON.parse(readFileSync(path, "utf8")) as LexiconDocument);
  }
  return documents.sort((a, b) => (a.id < b.id ? -1 : 1));
}

export function didArgument(args: readonly string[]): string | null {
  const did = args[0] === "--did" ? args[1] : undefined;
  return args.length === 2 && did !== undefined && /^did:[a-z]+:\S+$/.test(did) ? did : null;
}

export function plan(did: string, documents: readonly LexiconDocument[]): string {
  const lines = ["DNS TXT records (each authority once):"];
  for (const [name, nsids] of groupByAuthority(documents.map((document) => document.id))) {
    lines.push(`  ${name}  TXT  "did=${did}"  (${nsids.length} lexicons)`);
  }
  lines.push("", `${SCHEMA_COLLECTION} records in the repository of ${did}:`);
  for (const document of documents) {
    const { rkey, record } = schemaRecord(document);
    lines.push("", `  at://${did}/${SCHEMA_COLLECTION}/${rkey}`, JSON.stringify(record, null, 2));
  }
  return `${lines.join("\n")}\n`;
}

if (import.meta.main) {
  const did = didArgument(process.argv.slice(2));
  if (did === null) {
    process.stderr.write(
      "usage: bun scripts/publish-network.ts --did <did>\nPrints records and DNS only; writes nothing.\n",
    );
    process.exit(2);
  }
  process.stdout.write(plan(did, readDocuments(LEXICONS)));
}
