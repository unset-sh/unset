// Test support: the shared clients as fakes, registered through the same named plugins main.ts uses
// (https://elysiajs.com/patterns/unit-test). A fake that is never given fails the test the moment it is used.
import { type Clients, type Libs, libsOf } from "../index.ts";

/** A stand-in that throws when called, so a test names only the clients it reaches; reading a member gives another. */
const absent = <T>(name: string): T =>
  new Proxy(() => undefined, {
    get(_target, key) {
      if (typeof key === "symbol" || key === "then" || key === "constructor" || key === "toJSON") return undefined;
      return absent<unknown>(`${name}.${key}`);
    },
    apply() {
      throw new Error(`test used ${name}, which it did not provide`);
    },
  }) as T;

/** Every client /health asks, each answering `ready` (a fixed answer or a function). */
export function readiness(ready: boolean | (() => Promise<boolean>)): Fakes {
  const answer = typeof ready === "boolean" ? () => Promise.resolve(ready) : ready;
  const up = () => Promise.resolve(true);
  return {
    db: { ready: answer },
    authDatabase: { ready: up },
    openfga: { authorizer: { ready: up } },
    valkey: { ready: up },
  };
}

/** A client with only the members a test reaches, nested objects included. */
type Fake<T> = {
  readonly [K in keyof T]?: T[K] extends (...args: never[]) => unknown ? T[K] : Fake<T[K]>;
};

/** Fakes for some clients: each holds only what the test reaches. */
export type Fakes = { readonly [K in keyof Clients]?: Fake<Clients[K]> };

/** The libs plugins over fakes: `fakes` replaces any client; the rest throw when used. */
export function testLibs(fakes: Fakes = {}): Libs {
  const clients = {
    db: absent("db"),
    authDatabase: absent("authDatabase"),
    openfga: absent("openfga"),
    openfgaSeed: {
      url: "http://openfga.test",
      storeId: "test",
      modelId: "test",
    },
    valkey: absent("valkey"),
    ...fakes,
  };
  return libsOf(clients as Clients);
}
