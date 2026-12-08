// Verifying the other person of a conversation, as Element does (element-web v1.12.35 VerificationPanel.tsx,
// VerificationShowSas.tsx), on matrix-js-sdk 43.0.0's own API (crypto-api/verification.ts): CryptoApi
// requestVerificationDM, the VerificationRequest it returns or that CryptoEvent.VerificationRequestReceived brings,
// and its SAS Verifier (m.sas.v1, emoji and decimal). The asker starts SAS once the other person accepts; each side
// then confirms that the 7 emoji or the numbers match, and the SDK cross-signs the other identity on `done`.
//
// QR (m.qr_code.show.v1, scan.v1, m.reciprocate.v1) is not offered (`verificationMethods` in client.ts): showing a code
// needs a QR encoder and scanning needs a decoder, and the page ships neither; and the box's frame on unset.sh has no
// camera permission. Comparing emoji over a call, in person or another app does the same job.
import type { CryptoApi, VerificationRequest } from "matrix-js-sdk/lib/crypto-api/index.js";
import {
  CryptoEvent,
  VerificationPhase,
  VerificationRequestEvent,
  type Verifier,
  VerifierEvent,
} from "matrix-js-sdk/lib/crypto-api/index.js";
import { type MatrixClient, Method } from "matrix-js-sdk/lib/matrix.js";
import { VerificationMethod } from "matrix-js-sdk/lib/types.js";
import type { Verification } from "../core/conversations.ts";

/** The SDK's in-room send of a verification event: `PUT /_matrix/client/v3/rooms/{room}/send/{type}/{txn}`. */
const ROOM_SEND = /^\/_matrix\/client\/v3\/rooms\/([^/]+)\/send\/([^/]+)\/([^/]+)$/u;

/** Whether a room send is the SDK's own verification event (spec v1.18 "Key verification framework"). */
export function verificationSend(
  path: string,
  body: unknown,
): { roomId: string; type: string; txnId: string; content: Record<string, unknown> } | null {
  const match = ROOM_SEND.exec(path);
  if (match === null) return null;
  const [, room = "", type = "", txn = ""] = match;
  let content: unknown;
  try {
    content = typeof body === "string" ? JSON.parse(body) : body;
  } catch {
    return null;
  }
  if (content === null || typeof content !== "object") return null;
  const record = content as Record<string, unknown>;
  const isRequest = type === "m.room.message" && record.msgtype === "m.key.verification.request";
  if (!isRequest && !type.startsWith("m.key.verification.")) return null;
  return {
    roomId: decodeURIComponent(room),
    type: decodeURIComponent(type),
    txnId: decodeURIComponent(txn),
    content: record,
  };
}

/**
 * The SDK sends in-room verification events in the clear (rust-crypto.ts sendVerificationRequestContent,
 * OutgoingRequestProcessor.ts RoomMessageRequest), which the server refuses: every message here is Megolm (private chat
 * design, fix 3). This sends each one through the client's own sendEvent instead, which encrypts it for the room; the
 * other side's SDK reads a verification event once decrypted (rust-crypto.ts onLiveEventFromSync). The answer keeps
 * the shape the SDK asked for: a JSON string for `json: false`, else the object.
 * shortcut: wraps the client's own request function, tied to the pinned SDK; recheck whenever matrix-js-sdk moves,
 * and drop it once the SDK encrypts in-room verification itself.
 */
export function encryptVerification(client: MatrixClient): void {
  const http = client.http;
  const request = http.authedRequest.bind(http) as (...args: unknown[]) => Promise<unknown>;
  http.authedRequest = ((method: Method, path: string, query: unknown, body: unknown, opts?: { json?: boolean }) => {
    const send = method === Method.Put ? verificationSend(path, body) : null;
    if (send === null) return request(method, path, query, body, opts);
    return client
      .sendEvent(send.roomId, send.type as never, send.content as never, send.txnId)
      .then((sent) => (opts?.json === false ? JSON.stringify(sent) : sent));
  }) as typeof http.authedRequest;
}

/**
 * The request's phase, or null for a moment the SDK cannot name: its phase getter throws while the Rust side has moved
 * to a method and the JS verifier is still being made (rust-crypto/verification.ts phase, "Transitioned").
 */
function phaseOf(request: VerificationRequest): VerificationPhase | null {
  try {
    return request.phase;
  } catch {
    return null;
  }
}

type Tracked = { readonly request: VerificationRequest; confirmed: boolean; verifying: boolean };

/** The verification under way, or last ended, in each conversation; `changed` repaints the views. */
export function createVerifications(client: MatrixClient, crypto: CryptoApi, changed: () => void) {
  const byRoom = new Map<string, Tracked>();

  const run = (tracked: Tracked, verifier: Verifier) => {
    verifier.on(VerifierEvent.ShowSas, changed);
    verifier.on(VerifierEvent.Cancel, changed);
    void verifier
      .verify()
      .catch(() => undefined)
      .finally(changed);
    tracked.verifying = true;
  };

  /** The asker starts SAS once the other person accepted; the other side runs the verifier the start made. */
  const advance = (tracked: Tracked) => {
    const { request } = tracked;
    if (tracked.verifying) return;
    const phase = phaseOf(request);
    if (phase === VerificationPhase.Ready && request.initiatedByMe) {
      tracked.verifying = true;
      void request.startVerification(VerificationMethod.Sas).then(
        (verifier) => run(tracked, verifier),
        () => undefined,
      );
    } else if (phase === VerificationPhase.Started && request.verifier !== undefined) {
      run(tracked, request.verifier);
    }
  };

  const track = (request: VerificationRequest) => {
    const roomId = request.roomId;
    if (roomId === undefined || byRoom.get(roomId)?.request === request) return;
    const tracked: Tracked = { request, confirmed: false, verifying: false };
    byRoom.set(roomId, tracked);
    request.on(VerificationRequestEvent.Change, () => {
      // The request went out in the room's session, which the SDK shared with the unproved identity's devices.
      if (phaseOf(request) === VerificationPhase.Cancelled)
        void crypto.forceDiscardSession(roomId).catch(() => undefined);
      advance(tracked);
      changed();
    });
    advance(tracked);
    changed();
  };

  client.on(CryptoEvent.VerificationRequestReceived, track);

  return {
    /** Asks `userId` in `roomId`; false when the request could not go. */
    async start(roomId: string, userId: string): Promise<boolean> {
      try {
        track(await crypto.requestVerificationDM(userId, roomId));
        return true;
      } catch {
        return false;
      }
    },

    viewOf(roomId: string, userId: string): Verification | null {
      const tracked = byRoom.get(roomId);
      if (tracked === undefined || tracked.request.otherUserId !== userId) return null;
      const { request } = tracked;
      const cancel = () => void request.cancel().catch(() => undefined);
      const dismiss = () => {
        if (byRoom.get(roomId) === tracked) byRoom.delete(roomId);
        changed();
      };
      switch (phaseOf(request)) {
        case VerificationPhase.Unsent:
        case VerificationPhase.Requested:
          return request.initiatedByMe
            ? { kind: "waiting", cancel }
            : {
                kind: "incoming",
                accept: () =>
                  request.accept().then(
                    () => true,
                    () => false,
                  ),
                decline: cancel,
              };
        case VerificationPhase.Ready:
        case null:
          return { kind: "waiting", cancel };
        case VerificationPhase.Started: {
          const sas = request.verifier?.getShowSasCallbacks() ?? null;
          if (tracked.confirmed) return { kind: "confirmed", cancel };
          if (sas === null) return { kind: "waiting", cancel };
          return {
            kind: "compare",
            emoji: sas.sas.emoji?.map(([symbol, name]) => ({ symbol, name })) ?? null,
            decimal: sas.sas.decimal ?? null,
            match: async () => {
              tracked.confirmed = true;
              changed();
              const done = await sas.confirm().then(
                () => true,
                () => false,
              );
              if (!done) {
                tracked.confirmed = false;
                changed();
              }
              return done;
            },
            mismatch: () => sas.mismatch(),
          };
        }
        case VerificationPhase.Done:
          return { kind: "done", dismiss };
        case VerificationPhase.Cancelled:
          return { kind: "cancelled", mismatch: request.cancellationCode === "m.mismatched_sas", dismiss };
      }
    },
  };
}
