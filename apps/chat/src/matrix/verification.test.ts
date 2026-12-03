// The in-room verification sends the SDK makes in the clear go through the client's encrypting sendEvent instead.
import { expect, test } from "bun:test";
import type { CryptoApi } from "matrix-js-sdk/lib/crypto-api/index.js";
import { CryptoEvent, VerificationPhase, VerificationRequestEvent } from "matrix-js-sdk/lib/crypto-api/index.js";
import { type MatrixClient, Method } from "matrix-js-sdk/lib/matrix.js";
import { createVerifications, encryptVerification, verificationSend } from "./verification.ts";

const ROOM = "!room:unset.cc";
const path = (type: string) => `/_matrix/client/v3/rooms/${encodeURIComponent(ROOM)}/send/${type}/txn1`;

test("only the SDK's verification events are taken for encryption", () => {
  const request = { msgtype: "m.key.verification.request", methods: ["m.sas.v1"] };
  expect(verificationSend(path("m.room.message"), JSON.stringify(request))).toEqual({
    roomId: ROOM,
    type: "m.room.message",
    txnId: "txn1",
    content: request,
  });
  expect(verificationSend(path("m.key.verification.mac"), { mac: {} })?.type).toBe("m.key.verification.mac");
  expect(verificationSend(path("m.room.message"), { msgtype: "m.text", body: "hi" })).toBeNull();
  expect(verificationSend(path("m.room.encrypted"), {})).toBeNull();
  expect(verificationSend(path("m.key.verification.start"), "not json")).toBeNull();
  expect(verificationSend(`/rooms/${ROOM}/send/m.key.verification.mac/t`, {})).toBeNull();
});

test("a verification send goes out through sendEvent, in the shape the SDK asked for; anything else as before", async () => {
  const plain: unknown[][] = [];
  const encrypted: unknown[][] = [];
  const client = {
    http: Object.create({
      authedRequest: (...args: unknown[]) => (plain.push(args), Promise.resolve({ plain: true })),
    }) as object,
    sendEvent: (...args: unknown[]) => (encrypted.push(args), Promise.resolve({ event_id: "$e" })),
  } as unknown as MatrixClient;
  encryptVerification(client);
  const ready = { "m.relates_to": { rel_type: "m.reference", event_id: "$r" } };
  expect(
    await client.http.authedRequest(Method.Put, path("m.key.verification.ready"), {}, JSON.stringify(ready), {
      json: false,
    }),
  ).toBe('{"event_id":"$e"}');
  expect(
    await client.http.authedRequest(
      Method.Put,
      path("m.room.message"),
      undefined,
      '{"msgtype":"m.key.verification.request"}',
    ),
  ).toEqual({
    event_id: "$e",
  });
  expect(encrypted).toEqual([
    [ROOM, "m.key.verification.ready", ready, "txn1"],
    [ROOM, "m.room.message", { msgtype: "m.key.verification.request" }, "txn1"],
  ]);
  expect(await client.http.authedRequest(Method.Get, "/sync")).toEqual({ plain: true });
  expect(plain).toHaveLength(1);
});

test("a cancelled verification discards the room's outbound session, so the unproved identity reads nothing later", () => {
  let received: ((request: unknown) => void) | undefined;
  let change: (() => void) | undefined;
  const discarded: string[] = [];
  const client = {
    on: (event: CryptoEvent, handler: (request: unknown) => void) => {
      if (event === CryptoEvent.VerificationRequestReceived) received = handler;
    },
  } as unknown as MatrixClient;
  const crypto = {
    forceDiscardSession: (roomId: string) => (discarded.push(roomId), Promise.resolve()),
  } as unknown as CryptoApi;
  createVerifications(client, crypto, () => undefined);
  const request = {
    roomId: ROOM,
    initiatedByMe: true,
    phase: VerificationPhase.Requested,
    on: (event: VerificationRequestEvent, handler: () => void) => {
      if (event === VerificationRequestEvent.Change) change = handler;
    },
  };
  received?.(request);
  change?.();
  expect(discarded).toEqual([]);
  request.phase = VerificationPhase.Cancelled;
  change?.();
  expect(discarded).toEqual([ROOM]);
});
