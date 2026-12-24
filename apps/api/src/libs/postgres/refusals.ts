// Tells of every statement Postgres refuses on a pool, by its code and constraint, before the caller hears of it: many
// callers answer "unavailable" and pass over the failure, and the database's own log cannot name one without the key
// or row it quotes. A connection that was lost or never made has no code and is not told of.
import { type Refusal, refusalOf } from "@unset-sh/db";
import type { SQL } from "bun";

type Fn = (...args: unknown[]) => unknown;
/** What runs a callback on a connection of its own, handing it a client like the pool. */
const SCOPES: ReadonlySet<unknown> = new Set(["begin", "transaction", "savepoint"]);

export function observed(pool: SQL, onRefusal: (refusal: Refusal) => void): SQL {
  // A transaction rejects with the error of the statement that failed in it.
  const told = new WeakSet<object>();
  const tell = (error: unknown) => {
    const refusal = refusalOf(error);
    if (refusal === undefined || told.has(refusal.error)) return;
    told.add(refusal.error);
    onRefusal(refusal);
  };
  /**
   * Listens where the statement is awaited, so it stays lazy and can still be cancelled. Bun's query is a class of its
   * own, so `await` goes through its `then`; on a plain promise it would not (tc39.es/ecma262 `PromiseResolve`).
   */
  const listen = (query: unknown) => {
    if (!(query instanceof Promise)) return query;
    const then = query.then.bind(query) as Fn;
    query.then = ((done?: Fn, failed?: Fn) =>
      then(done, (error: unknown) => {
        tell(error);
        if (typeof failed === "function") return failed(error);
        throw error;
      })) as typeof query.then;
    return query;
  };
  const watch = <C extends object>(client: C): C =>
    new Proxy(client, {
      apply: (target, self, args: unknown[]) => listen(Reflect.apply(target as unknown as Fn, self, args)),
      get(target, name) {
        const value: unknown = Reflect.get(target, name);
        if (typeof value !== "function") return value;
        const call = value as Fn;
        if (name === "unsafe") return (...args: unknown[]) => listen(call.apply(target, args));
        if (!SCOPES.has(name)) return value;
        // A transaction runs at once and answers with a plain promise. COMMIT, too, can be refused.
        return async (...args: unknown[]) => {
          try {
            return await call.apply(
              target,
              args.map((arg) => (typeof arg === "function" ? (inner: object) => (arg as Fn)(watch(inner)) : arg)),
            );
          } catch (error) {
            tell(error);
            throw error;
          }
        };
      },
    });
  return watch(pool);
}
