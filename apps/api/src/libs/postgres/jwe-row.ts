// How the OAuth tables keep a value: as a JWE in `jwe`, beside a mark in `sealed`, the column of the releases before.
// A row without the mark was last written by one of those, and what it holds is not read: the member signs in again, which
// replaces it. The mark reads there as sealed with a key the process lacks, so such a release keeps the row and fails as
// unavailable, and a sign-in on it writes over the mark. Once no such release can run again, `sealed` can go.
import { type JweSealer, SealError } from "@unset-sh/seal";
import type { Logger } from "../../shared/log/index.ts";
import { StoreError } from "../../shared/store-error.ts";
import { type SealedColumnId, sealedContext } from "./sealed-columns.ts";

const MARK = "s1.jwe.";
/** The kinds of stored value, by the column each is sealed to. */
const COLUMN = {
  state: "app.oauth_state.jwe",
  session: "app.oauth_session.jwe",
  replaced: "app.replaced_grant.jwe",
  group_grant: "app.group_grant.jwe",
} as const satisfies Record<string, SealedColumnId>;

export type SealedKind = keyof typeof COLUMN;

export type JweRow = { readonly sealed: string; readonly jwe: string | null };

/** Whether this release's form of storage wrote the row last. `sealed` names one write: no two marks are alike. */
export const isMarked = (sealed: string): boolean => sealed.startsWith(MARK);

/** Why a value did not open, by the error `openJwe` gave for it; undefined for any other failure. */
export function whyClosed(error: unknown): "key_missing" | "unreadable" | undefined {
  const cause = error instanceof StoreError ? error.cause : undefined;
  if (!(cause instanceof SealError)) return undefined;
  return cause.code === "seal.unknown_kid" ? "key_missing" : "unreadable";
}

export function createJweRows<V>(options: {
  readonly kind: SealedKind;
  readonly sealer: JweSealer;
  readonly log: Logger;
}) {
  const { kind, sealer, log } = options;
  const context = (key: string) => sealedContext(COLUMN[kind], key);
  const sealJwe = (key: string, value: V): Promise<string> => sealer.sealJson(value, context(key));
  /** The value, or `store.unavailable` when it does not open; the log says whether a key is missing. */
  async function openJwe(key: string, jwe: string): Promise<V> {
    try {
      return (await sealer.unsealJson(jwe, context(key))) as V;
    } catch (error) {
      if (!(error instanceof SealError)) throw error;
      log.warn(error.code === "seal.unknown_kid" ? "oauth.unseal_key_missing" : "oauth.unseal_failed", { kind });
      throw new StoreError("store.unavailable", { cause: error });
    }
  }
  return {
    sealJwe,
    openJwe,
    /** The columns for `value`, with a mark of its own. */
    async seal(key: string, value: V): Promise<{ readonly sealed: string; readonly jwe: string }> {
      return { sealed: `${MARK}${crypto.randomUUID()}.x.x.x`, jwe: await sealJwe(key, value) };
    },
    /** The value, as `openJwe` gives it, or `store.old_format` for a row an earlier release wrote last. */
    async open(key: string, { sealed, jwe }: JweRow): Promise<V> {
      if (jwe === null || !isMarked(sealed)) throw new StoreError("store.old_format");
      return openJwe(key, jwe);
    },
  };
}
