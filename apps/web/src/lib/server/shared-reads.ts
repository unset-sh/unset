// One backend answer per read and token within a page request: the layout and the page, or two helpers of one page,
// that read the same thing share the first call's promise. Only a GET or HEAD request keeps reads (hooks.server.ts),
// so a form action's own reads, and the load after it, always ask backend again.
import { requestLocals } from "./request.ts";

/** Where a request's shared reads are kept: its locals, which hold them only for a GET or HEAD. */
export type ReadsHolder = { reads?: Map<string, unknown> };

/** `target` with each call to a method in `names` shared, per request, by its first argument (the member's token). */
export function sharedReads<T extends object>(
  target: T,
  names: readonly (keyof T & string)[],
  note: () => ReadsHolder | undefined = requestLocals,
): T {
  const shared = new Set<string>(names);
  return new Proxy(target, {
    get(object, key, receiver) {
      const value: unknown = Reflect.get(object, key, receiver);
      if (typeof value !== "function" || typeof key !== "string" || !shared.has(key)) return value;
      return (...args: unknown[]) => {
        const reads = note()?.reads;
        if (reads === undefined || typeof args[0] !== "string") return Reflect.apply(value, object, args) as unknown;
        const id = `${key} ${args[0]}`;
        const held = reads.get(id);
        if (held !== undefined) return held;
        const read = Reflect.apply(value, object, args) as unknown;
        reads.set(id, read);
        return read;
      };
    },
  });
}
