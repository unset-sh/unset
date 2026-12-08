// A plugin package's manifest (lexicon sh.unset.plugin.manifest), and how Core reads it.
import { sh } from "@unset-sh/lexicons";
import { CORE_VERSION, isOperation, type OperationName } from "./operations.ts";

export type Manifest = {
  readonly $type: typeof sh.unset.plugin.manifest.$nsid;
  readonly name: string;
  readonly version: string;
  readonly author: string;
  readonly core: string;
  readonly title: string;
  readonly description: string;
  readonly operations: readonly OperationName[];
  readonly backend: string;
  readonly ui: string;
};

const NAME = /^[a-z][a-z0-9-]{1,39}$/;
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const PATH = /^[a-z0-9-]+(\/[a-z0-9-]+)*\.(js|html)$/;
// eslint-disable-next-line no-control-regex -- the refused characters are the control characters
const PLAIN = /^[^\u0000-\u001f\u007f]+$/u;

// Bun.semver.satisfies reads any text as some range ("not a range" matches), so only range syntax reaches it.
const RANGE = /^(?=.*\d)[\d\s.x*^~<>=|-]+$/;

/** Whether a manifest's `core` range takes in this Core. */
export const runsOnCore = (range: string): boolean => RANGE.test(range) && Bun.semver.satisfies(CORE_VERSION, range);

/** The first field Core refused, and what it must be, for the plugin's developer. */
export type Refusal = { readonly refused: string; readonly why: string };

const FILE = "a path in the package of a-z, 0-9 and - names, separated by /";
const WHY: Readonly<Record<string, string>> = {
  name: "2 to 40 characters: a lowercase letter, then a-z, 0-9 or -.",
  version: "An exact version, MAJOR.MINOR.PATCH, such as 1.0.0.",
  author: "The author's DID, such as did:plc:… or did:web:example.com.",
  core: `A semver range that takes in this Core, ${CORE_VERSION}, such as ^${CORE_VERSION.split(".")[0]}.0.0.`,
  title: "One line of plain text, 1 to 40 characters.",
  description: "One line of plain text, 1 to 200 characters.",
  operations: "Up to 16 operations, each one Core offers, such as sh.unset.plugin.profile.read.",
  backend: `The backend's .js file: ${FILE}.`,
  ui: `The UI's .html file: ${FILE}.`,
};
const refuse = (field: string, why = WHY[field] ?? "Required, as the manifest lexicon states."): Refusal => ({
  refused: field,
  why,
});

/** A manifest as the package states it, or the first field refused and why. */
export const parseManifest = (raw: unknown): Manifest | Refusal => {
  if (typeof raw !== "object" || raw === null) return refuse("manifest", "The manifest must be a JSON object.");
  if ((raw as { $type?: unknown }).$type !== sh.unset.plugin.manifest.$nsid)
    return refuse("$type", `Must be "${sh.unset.plugin.manifest.$nsid}".`);
  const parsed = sh.unset.plugin.manifest.$safeParse(raw);
  if (!parsed.success) {
    const field = parsed.reason.issues[0]?.path[0];
    return typeof field === "string" ? refuse(field) : refuse("manifest", "It does not match the manifest lexicon.");
  }
  const m = parsed.value;
  if (!NAME.test(m.name)) return refuse("name");
  if (!VERSION.test(m.version)) return refuse("version");
  if (!runsOnCore(m.core)) return refuse("core");
  if (m.title.length === 0 || !PLAIN.test(m.title)) return refuse("title");
  if (m.description.length === 0 || !PLAIN.test(m.description)) return refuse("description");
  const unknown = m.operations.find((op) => !isOperation(op));
  if (unknown !== undefined) return refuse("operations", `Core offers no operation ${unknown}. ${WHY.operations}`);
  if (!PATH.test(m.backend) || !m.backend.endsWith(".js")) return refuse("backend");
  if (!PATH.test(m.ui) || !m.ui.endsWith(".html")) return refuse("ui");
  return {
    $type: sh.unset.plugin.manifest.$nsid,
    name: m.name,
    version: m.version,
    author: m.author,
    core: m.core,
    title: m.title,
    description: m.description,
    operations: [...new Set(m.operations.filter(isOperation))],
    backend: m.backend,
    ui: m.ui,
  };
};

const FIELDS: ReadonlySet<string> = new Set<keyof Manifest>([
  "$type",
  "name",
  "version",
  "author",
  "core",
  "title",
  "description",
  "operations",
  "backend",
  "ui",
]);

/**
 * The manifest's fields Core does not read. Lexicon objects stay open to fields a later version adds, so Core ignores
 * them rather than refuse the package; a developer should still hear of them, since most are typos.
 */
export const ignoredFields = (raw: unknown): readonly string[] =>
  typeof raw === "object" && raw !== null ? Object.keys(raw).filter((key) => !FIELDS.has(key)) : [];
