// A plugin package's manifest, and how Core reads it.
import { CORE_CONTRACT, isOperation, type OperationName } from "./operations.ts";

export type Manifest = {
  readonly name: string;
  readonly version: string;
  readonly core: number;
  readonly title: string;
  readonly description: string;
  /** The operations it may ask its member to grant; any other is refused unasked. */
  readonly operations: readonly OperationName[];
  /** The backend's entry file and the UI page, relative to the package root. */
  readonly backend: string;
  readonly ui: string;
};

const NAME = /^[a-z][a-z0-9-]{1,39}$/;
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const PATH = /^[a-z0-9-]+(\/[a-z0-9-]+)*\.(js|html)$/;
// eslint-disable-next-line no-control-regex -- the refused characters are the control characters
const PLAIN = /^[^\u0000-\u001f\u007f]+$/u;
const text = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max && PLAIN.test(value);

/** A manifest as the package states it, or why it is refused. */
export const parseManifest = (raw: unknown): Manifest | { readonly refused: string } => {
  if (typeof raw !== "object" || raw === null) return { refused: "not an object" };
  const m = raw as Record<string, unknown>;
  if (typeof m.name !== "string" || !NAME.test(m.name)) return { refused: "name" };
  if (typeof m.version !== "string" || !VERSION.test(m.version)) return { refused: "version" };
  if (m.core !== CORE_CONTRACT) return { refused: "core" };
  if (!text(m.title, 40)) return { refused: "title" };
  if (!text(m.description, 200)) return { refused: "description" };
  if (!Array.isArray(m.operations) || !m.operations.every(isOperation)) return { refused: "operations" };
  if (typeof m.backend !== "string" || !PATH.test(m.backend) || !m.backend.endsWith(".js"))
    return { refused: "backend" };
  if (typeof m.ui !== "string" || !PATH.test(m.ui) || !m.ui.endsWith(".html")) return { refused: "ui" };
  return {
    name: m.name,
    version: m.version,
    core: m.core,
    title: m.title,
    description: m.description,
    operations: [...new Set(m.operations)],
    backend: m.backend,
    ui: m.ui,
  };
};
