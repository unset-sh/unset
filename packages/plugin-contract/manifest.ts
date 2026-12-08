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

/** A manifest as the package states it, or the first field refused. */
export const parseManifest = (raw: unknown): Manifest | { readonly refused: string } => {
  if (typeof raw !== "object" || raw === null) return { refused: "not an object" };
  if ((raw as { $type?: unknown }).$type !== sh.unset.plugin.manifest.$nsid) return { refused: "$type" };
  const parsed = sh.unset.plugin.manifest.$safeParse(raw);
  if (!parsed.success) {
    const field = parsed.reason.issues[0]?.path[0];
    return { refused: typeof field === "string" ? field : "manifest" };
  }
  const m = parsed.value;
  if (!NAME.test(m.name)) return { refused: "name" };
  if (!VERSION.test(m.version)) return { refused: "version" };
  if (!runsOnCore(m.core)) return { refused: "core" };
  if (m.title.length === 0 || !PLAIN.test(m.title)) return { refused: "title" };
  if (m.description.length === 0 || !PLAIN.test(m.description)) return { refused: "description" };
  if (!m.operations.every(isOperation)) return { refused: "operations" };
  if (!PATH.test(m.backend) || !m.backend.endsWith(".js")) return { refused: "backend" };
  if (!PATH.test(m.ui) || !m.ui.endsWith(".html")) return { refused: "ui" };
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
