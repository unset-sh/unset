import { AsyncLocalStorage } from "node:async_hooks";

/** The most levels of objects and lists JSON from outside may have. Our lexicons need about ten. */
export const MOST_LEVELS = 100;

const [QUOTE, BACKSLASH, OPEN_LIST, CLOSE_LIST, OPEN_OBJECT, CLOSE_OBJECT] = [0x22, 0x5c, 0x5b, 0x5d, 0x7b, 0x7d];
/** A byte order mark, which a decoder drops, and JSON's white space. */
const BEFORE_JSON = new Set([0xef, 0xbb, 0xbf, 0x20, 0x09, 0x0a, 0x0d]);

const anyDepth = new AsyncLocalStorage<true>();

/**
 * Runs `work` with answers of any depth let through. For the erasure's listings that are read for their keys alone: a
 * record nested too deep must not keep a member's records from being deleted.
 */
export const readingAnyDepth = <T>(work: () => Promise<T>): Promise<T> => anyDepth.run(true, work);

/**
 * Whether the JSON in `bytes` is nested deeper than code that walks it by calling itself can follow: that code would
 * run out of stack. Read before the JSON is parsed; bytes that do not start as an object or list are no such JSON.
 */
export function nestedTooDeep(bytes: Uint8Array): boolean {
  if (anyDepth.getStore() === true) return false;
  const start = bytes.findIndex((byte) => !BEFORE_JSON.has(byte));
  if (bytes[start] !== OPEN_LIST && bytes[start] !== OPEN_OBJECT) return false;
  let levels = 0;
  let inText = false;
  for (let at = start; at < bytes.length; at += 1) {
    const byte = bytes[at];
    if (inText) {
      if (byte === BACKSLASH) at += 1;
      else if (byte === QUOTE) inText = false;
    } else if (byte === QUOTE) inText = true;
    else if (byte === OPEN_LIST || byte === OPEN_OBJECT) {
      levels += 1;
      if (levels > MOST_LEVELS) return true;
    } else if (byte === CLOSE_LIST || byte === CLOSE_OBJECT) levels -= 1;
  }
  return false;
}

/** `json` with every object and list below its first `levels` replaced by null, so what is nested deeper is not parsed. */
export function cutBelow(json: string, levels: number): string {
  let kept = "";
  let from = 0;
  let level = 0;
  let inText = false;
  for (let at = 0; at < json.length; at += 1) {
    const char = json[at];
    if (inText) {
      if (char === "\\") at += 1;
      else if (char === '"') inText = false;
    } else if (char === '"') inText = true;
    else if (char === "[" || char === "{") {
      if (level === levels) kept += `${json.slice(from, at)}null`;
      level += 1;
    } else if (char === "]" || char === "}") {
      level -= 1;
      if (level === levels) from = at + 1;
    }
  }
  return level > levels ? kept : kept + json.slice(from);
}
