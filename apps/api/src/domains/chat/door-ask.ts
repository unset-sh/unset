// The chat door's lookups. The door on unset.cc has no unset.sh session, so it asks the API with an envelope signed by
// its own key (role `door`, audience `api`, adapters/chat-server); the command set and checks are in docs/domains.md.
import { DEVICE_ID, DOOR_ROLE, roleOf, VALUE_43 as SESSION_REF } from "@unset-sh/chat-envelope";
import { type Did, parseDid } from "../identity/index.ts";
import { type ChatSetupReport, LOCALPART, type Localpart, MEDIA_ID, type MediaId } from "./account.ts";
import { sessionRef } from "./ticket.ts";

export const DOOR_ASK_AUDIENCE = "api";

type Viewer = { readonly viewer: Did; readonly sessionRef: string };
export type DoorAsk =
  | (Viewer & { readonly cmd: "contact"; readonly did: Did })
  | (Viewer & { readonly cmd: "name" | "block" | "report"; readonly localpart: Localpart })
  | (Viewer & { readonly cmd: "end_device"; readonly deviceId: string })
  | (Viewer & { readonly cmd: "passkeys"; readonly has: boolean })
  | (Viewer & { readonly cmd: "setup"; readonly state: ChatSetupReport })
  | (Viewer & { readonly cmd: "space_copy"; readonly op: SpaceCopyOp })
  | (Viewer & { readonly cmd: "delete_media"; readonly mediaId: MediaId })
  | (Viewer & { readonly cmd: "verify_passkey"; readonly challenge: string });

export type SpaceCopyOp = "status" | "save" | "read";

/** Records `jti` until `exp` (epoch seconds); false when it was already recorded. */
export type BurnJti = (jti: string, exp: number) => Promise<boolean>;

/** Verifies a door envelope for `cmd` and burns its jti: the question, or null for any refusal. */
export type ReadDoorAsk = (cmd: DoorAsk["cmd"], token: string) => Promise<DoorAsk | null>;

const FIELDS = {
  contact: "did",
  name: "localpart",
  block: "localpart",
  report: "localpart",
  end_device: "deviceId",
  passkeys: "has",
  setup: "state",
  space_copy: "op",
  delete_media: "mediaId",
  verify_passkey: "challenge",
} as const;

/** A verified body's question, if its signer is the door and its fields are exactly `cmd`'s; otherwise null. */
export function parseDoorAsk(body: Readonly<Record<string, string | number>>, cmd: DoorAsk["cmd"]): DoorAsk | null {
  const keys = Object.keys(body).sort().join();
  const expected = ["aud", "cmd", "exp", "jti", "kid", "sessionRef", "viewer", FIELDS[cmd]].sort().join();
  if (roleOf(String(body.kid)) !== DOOR_ROLE || body.cmd !== cmd || keys !== expected) return null;
  const viewer = parseDid(String(body.viewer));
  const ref = String(body.sessionRef);
  if (viewer === null || !SESSION_REF.test(ref)) return null;
  if (cmd === "contact") {
    const did = parseDid(String(body.did));
    return did === null ? null : { cmd, viewer, sessionRef: ref, did };
  }
  if (cmd === "end_device") {
    const deviceId = String(body.deviceId);
    return DEVICE_ID.test(deviceId) ? { cmd, viewer, sessionRef: ref, deviceId } : null;
  }
  if (cmd === "passkeys") {
    return body.has === "yes" || body.has === "no" ? { cmd, viewer, sessionRef: ref, has: body.has === "yes" } : null;
  }
  if (cmd === "setup") {
    const state = body.state;
    return state === "key_saved" || state === "needs_attention" ? { cmd, viewer, sessionRef: ref, state } : null;
  }
  if (cmd === "space_copy") {
    const op = body.op;
    return op === "status" || op === "save" || op === "read" ? { cmd, viewer, sessionRef: ref, op } : null;
  }
  if (cmd === "verify_passkey") {
    const challenge = String(body.challenge);
    return SESSION_REF.test(challenge) ? { cmd, viewer, sessionRef: ref, challenge } : null;
  }
  if (cmd === "delete_media") {
    const mediaId = String(body.mediaId);
    return MEDIA_ID.test(mediaId) ? { cmd, viewer, sessionRef: ref, mediaId: mediaId as MediaId } : null;
  }
  const localpart = String(body.localpart);
  return LOCALPART.test(localpart) ? { cmd, viewer, sessionRef: ref, localpart: localpart as Localpart } : null;
}

/**
 * Whether `assertion`, made on unset.cc for unset.sh's rpId, is of one of `did`'s unset.sh passkeys and answers
 * `challenge`: its credential id, or null (adapters/auth/chat-unlock.ts).
 */
export type CheckUnsetPasskey = (
  did: Did,
  challenge: string,
  assertion: Readonly<Record<string, unknown>>,
) => Promise<string | null>;

/** A member's unset.sh sessions that have not expired, with when each began (adapters/auth). */
export type LiveSessions = (did: Did) => Promise<{ readonly id: string; readonly createdAt: Date }[]>;

/** When the ask's session began, or null when it is not one of its viewer's live unset.sh sessions. */
export async function signedInAt(liveSessions: LiveSessions, ask: DoorAsk): Promise<Date | null> {
  for (const session of await liveSessions(ask.viewer)) {
    if ((await sessionRef(session.id)) === ask.sessionRef) return session.createdAt;
  }
  return null;
}

/** Whether the ask's session reference is one of its viewer's live unset.sh sessions. */
export const askedAsSignedIn = async (liveSessions: LiveSessions, ask: DoorAsk): Promise<boolean> =>
  (await signedInAt(liveSessions, ask)) !== null;
