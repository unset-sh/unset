// A plugin package's manifest (lexicon sh.unset.plugin.manifest), and how Core reads it.
import { sh } from "@unset-sh/lexicons";
import { CORE_VERSION, isOperation, type OperationName } from "./operations.ts";
import { parseSettings, type Setting } from "./settings.ts";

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
  /** Empty when the manifest names none. */
  readonly settings: readonly Setting[];
};

/** An author who fits a record key (atproto.com/specs/record-key): what a plugin stores is kept under its name and author. */
const AUTHOR = /^did:[a-z]+:[A-Za-z0-9._:-]{1,440}$/;
const NAME = /^[a-z][a-z0-9-]{1,39}$/;
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const PATH = /^[a-z0-9-]+(\/[a-z0-9-]+)*\.(js|html)$/;
// eslint-disable-next-line no-control-regex -- the refused characters are the control characters
const PLAIN = /^[^\u0000-\u001f\u007f]+$/u;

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
  "settings",
]);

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
  author: "The author's DID, such as did:plc:… or did:web:example.com, up to 448 characters and with no port or path.",
  core: `A semver range that takes in this Core, ${CORE_VERSION}, such as ^${CORE_VERSION.split(".")[0]}.0.0.`,
  title: "One line of plain text, 1 to 40 characters.",
  description: "One line of plain text, 1 to 200 characters.",
  operations: "Up to 16 operations, each one Core offers, such as sh.unset.plugin.profile.read.",
  backend: `The backend's .js file: ${FILE}.`,
  ui: `The UI's .html file: ${FILE}.`,
  settings: "Up to 16 settings, each with a key, a label and a kind (toggle, text or choice).",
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
  // A field this Core does not read is refused, not dropped: most are typos, and a field a later Core reads comes with
  // a `core` range this one does not take in.
  const unread = Object.keys(raw).find((key) => !FIELDS.has(key));
  if (unread !== undefined) return refuse(unread, `Core ${CORE_VERSION} reads no manifest field "${unread}".`);
  const parsed = sh.unset.plugin.manifest.$safeParse(raw);
  if (!parsed.success) {
    const field = parsed.reason.issues[0]?.path[0];
    return typeof field === "string" ? refuse(field) : refuse("manifest", "It does not match the manifest lexicon.");
  }
  const m = parsed.value;
  if (!NAME.test(m.name)) return refuse("name");
  if (!VERSION.test(m.version)) return refuse("version");
  if (!AUTHOR.test(m.author)) return refuse("author");
  if (!runsOnCore(m.core)) return refuse("core");
  if (m.title.length === 0 || !PLAIN.test(m.title)) return refuse("title");
  if (m.description.length === 0 || !PLAIN.test(m.description)) return refuse("description");
  const unknown = m.operations.find((op) => !isOperation(op));
  if (unknown !== undefined) return refuse("operations", `Core offers no operation ${unknown}. ${WHY.operations}`);
  const repeated = m.operations.findIndex((op, at) => m.operations.indexOf(op) !== at);
  if (repeated !== -1)
    return refuse(`operations[${repeated}]`, `${m.operations[repeated]} is already named: each operation once.`);
  if (!PATH.test(m.backend) || !m.backend.endsWith(".js")) return refuse("backend");
  if (!PATH.test(m.ui) || !m.ui.endsWith(".html")) return refuse("ui");
  const settings = parseSettings(m.settings ?? []);
  if ("why" in settings) return refuse(`settings[${settings.at}]`, settings.why);
  return {
    $type: sh.unset.plugin.manifest.$nsid,
    name: m.name,
    version: m.version,
    author: m.author,
    core: m.core,
    title: m.title,
    description: m.description,
    operations: m.operations.filter(isOperation),
    backend: m.backend,
    ui: m.ui,
    settings,
  };
};
