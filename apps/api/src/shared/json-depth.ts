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
