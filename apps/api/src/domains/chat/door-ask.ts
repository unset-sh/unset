// The chat door's lookups (Undefined6799/unset ADRs 0101 decision 3 and 0107): the door on unset.cc has no unset.sh
// session, so it asks the API with an envelope signed by its own key (kid `door`, audience `api`, adapters/chat-admin)
// that names the viewer, the member its browser signed in as, and what it asks about. Once the envelope verifies and
// its jti is accepted once, the API answers as it would answer that viewer: the same profile read and the same 404.
import { type Did, parseDid } from "../identity/index.ts";
import { LOCALPART, type Localpart } from "./account.ts";

export const DOOR_ASK_AUDIENCE = "api";
export const DOOR_KID = "door";

export type DoorAsk =
  | { readonly cmd: "contact"; readonly viewer: Did; readonly did: Did }
  | { readonly cmd: "name"; readonly viewer: Did; readonly localpart: Localpart };

/** Records `jti` until `exp` (epoch seconds); false when it was already recorded. */
export type BurnJti = (jti: string, exp: number) => Promise<boolean>;

/** Verifies a door envelope for `cmd` and burns its jti: the question, or null for any refusal. */
export type ReadDoorAsk = (cmd: DoorAsk["cmd"], token: string) => Promise<DoorAsk | null>;

const FIELDS = { contact: "did", name: "localpart" } as const;

/** A verified body's question, if its signer is the door and its fields are exactly `cmd`'s; otherwise null. */
export function parseDoorAsk(body: Readonly<Record<string, string | number>>, cmd: DoorAsk["cmd"]): DoorAsk | null {
  const keys = Object.keys(body).sort().join();
  const expected = ["aud", "cmd", "exp", "jti", "kid", "viewer", FIELDS[cmd]].sort().join();
  if (body.kid !== DOOR_KID || body.cmd !== cmd || keys !== expected) return null;
  const viewer = parseDid(String(body.viewer));
  if (viewer === null) return null;
  if (cmd === "contact") {
    const did = parseDid(String(body.did));
    return did === null ? null : { cmd, viewer, did };
  }
  const localpart = String(body.localpart);
  return LOCALPART.test(localpart) ? { cmd, viewer, localpart: localpart as Localpart } : null;
}
