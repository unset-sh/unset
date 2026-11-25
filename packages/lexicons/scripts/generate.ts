// Writes the code for the schemas in lexicons/ (README.md):
// 1. src/generated/: @atproto/lex-builder, the generator behind `lex build` (@atproto/lex 0.7.0 README, "TypeScript
//    Schemas"). Its output imports `l` from @atproto/lex-schema, the runtime half, so the generator stays a dev
//    dependency (same README, "Installation").
// 2. types/: declarations for src/, which package.json gives TypeScript instead of the sources. The generated sources
//    assume exactOptionalPropertyTypes is off (lex-builder 0.1.20 and 0.1.22 both fail under it), which every
//    workspace here turns on; declarations carry the same types without the failing call. The old app solved the
//    same problem the same way (Undefined6799/unset shared/lexicons/scripts/build.ts, a declaration build with the
//    option off).
// `--check` writes both into a temporary folder and fails when a file differs from the committed one, so a schema
// change cannot land without its code.
import { LexBuilder, LexiconDirectoryIndexer } from "@atproto/lex-builder";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const root = join(import.meta.dirname, "..");
const OUTPUTS = ["src/generated", "types"];
type LexiconDocument = LexiconDirectoryIndexer extends AsyncIterable<infer Doc> ? Doc : never;

async function generate(at: string): Promise<void> {
  // `build()` takes documents in the order `readdir` lists them (lex-builder 0.1.20 dist/lexicon-directory-indexer.js,
  // `listFiles`), and that order decides the order of the generated exports. It differs between file systems, so CI
  // and a laptop wrote different files. This is `LexBuilder.load()` from dist/lex-builder.js with the documents sorted
  // by NSID first; `--check` fails if an upgrade changes what those two steps do.
  const options = { pretty: true, importExt: ".ts", fileExt: ".ts" } as const;
  const builder = new LexBuilder(options);
  const indexer = new LexiconDirectoryIndexer({ lexicons: join(root, "lexicons") });
  const docs: LexiconDocument[] = [];
  for await (const doc of indexer) docs.push(doc);
  docs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const steps = builder as unknown as {
    createDefsFile(doc: LexiconDocument, indexer: LexiconDirectoryIndexer): Promise<void>;
    createExportTree(doc: LexiconDocument): Promise<void>;
  };
  for (const [i, doc] of docs.entries()) {
    if (docs[i - 1]?.id === doc.id) throw new Error(`Duplicate lexicon document id: ${doc.id}`);
    await steps.createDefsFile(doc, indexer);
    await steps.createExportTree(doc);
  }
  await builder.save({ ...options, out: join(at, "src", "generated"), clear: true });
  rmSync(join(at, "types"), { recursive: true, force: true });
  const program = ts.createProgram([join(at, "src", "index.ts")], {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.Preserve,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    exactOptionalPropertyTypes: false,
    allowImportingTsExtensions: true,
    declaration: true,
    emitDeclarationOnly: true,
    rootDir: join(at, "src"),
    declarationDir: join(at, "types"),
    skipLibCheck: true,
    types: [],
  });
  const diagnostics = [...ts.getPreEmitDiagnostics(program), ...program.emit().diagnostics];
  if (diagnostics.length > 0) {
    const host = { getCanonicalFileName: (f: string) => f, getCurrentDirectory: () => at, getNewLine: () => "\n" };
    throw new Error(ts.formatDiagnostics(diagnostics, host));
  }
}

function files(dir: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const out of OUTPUTS) {
    for (const entry of readdirSync(join(dir, out), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const path = join(entry.parentPath, entry.name);
      found.set(relative(dir, path), readFileSync(path, "utf8"));
    }
  }
  return found;
}

if (process.argv.includes("--check")) {
  // Inside the package, so the temporary copy resolves the same @atproto packages.
  const at = mkdtempSync(join(root, ".check-"));
  try {
    mkdirSync(join(at, "src"));
    cpSync(join(root, "src", "index.ts"), join(at, "src", "index.ts"));
    await generate(at);
    const fresh = files(at);
    const committed = files(root);
    const stale = [...new Set([...fresh.keys(), ...committed.keys()])].filter((f) => fresh.get(f) !== committed.get(f));
    if (stale.length > 0) {
      const list = stale.map((file) => `  ${file}\n`).join("");
      process.stderr.write(
        `Generated lexicon code is out of date; run \`bun run generate\` in packages/lexicons:\n${list}`,
      );
      process.exit(1);
    }
  } finally {
    rmSync(at, { recursive: true, force: true });
  }
} else {
  await generate(root);
}
