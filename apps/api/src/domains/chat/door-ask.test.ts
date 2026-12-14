// A door envelope's claims to its question: exactly the fields its `cmd` names, signed by the door, each in its form.
import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import type { Localpart } from "./account.ts";
import { parseDoorAsk } from "./door-ask.ts";

const VIEWER = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const REF = "R".repeat(43);
const LOCAL = "a".repeat(24) as Localpart;
const base = { aud: "api", exp: 1, jti: "j".repeat(22), kid: "door.0a1b2c3d", sessionRef: REF, viewer: VIEWER };

describe("parseDoorAsk", () => {
  test("each command reads its one field", () => {
    expect(parseDoorAsk({ ...base, cmd: "contact", did: VIEWER }, "contact")).toEqual({
      cmd: "contact",
      viewer: VIEWER,
      sessionRef: REF,
      did: VIEWER,
    });
    for (const cmd of ["name", "block", "report"] as const) {
      expect(parseDoorAsk({ ...base, cmd, localpart: LOCAL }, cmd)).toEqual({
        cmd,
        viewer: VIEWER,
        sessionRef: REF,
        localpart: LOCAL,
      });
    }
    expect(parseDoorAsk({ ...base, cmd: "end_device", deviceId: "ABCDEFGH12345678" }, "end_device")).toMatchObject({
      deviceId: "ABCDEFGH12345678",
    });
    expect(parseDoorAsk({ ...base, cmd: "passkeys", has: "yes" }, "passkeys")).toMatchObject({ has: true });
    expect(parseDoorAsk({ ...base, cmd: "passkeys", has: "no" }, "passkeys")).toMatchObject({ has: false });
    expect(parseDoorAsk({ ...base, cmd: "setup", state: "key_saved" }, "setup")).toMatchObject({ state: "key_saved" });
    expect(parseDoorAsk({ ...base, cmd: "space_copy", op: "read" }, "space_copy")).toMatchObject({ op: "read" });
    const challenge = "c".repeat(43);
    expect(parseDoorAsk({ ...base, cmd: "verify_passkey", challenge }, "verify_passkey")).toMatchObject({ challenge });
  });

  test("another signer, another command, or a missing or extra field is refused", () => {
    const ask = { ...base, cmd: "name", localpart: LOCAL };
    expect(parseDoorAsk({ ...ask, kid: "api.0a1b2c3d" }, "name")).toBeNull();
    expect(parseDoorAsk({ ...ask, kid: "door" }, "name")).toBeNull();
    expect(parseDoorAsk(ask, "block")).toBeNull();
    const { localpart: _, ...missing } = ask;
    expect(parseDoorAsk(missing, "name")).toBeNull();
    expect(parseDoorAsk({ ...ask, did: VIEWER }, "name")).toBeNull();
  });

  test("a field out of its form is refused", () => {
    expect(parseDoorAsk({ ...base, viewer: "did:example:x", cmd: "name", localpart: LOCAL }, "name")).toBeNull();
    expect(parseDoorAsk({ ...base, sessionRef: "short", cmd: "name", localpart: LOCAL }, "name")).toBeNull();
    expect(parseDoorAsk({ ...base, cmd: "name", localpart: "A".repeat(24) }, "name")).toBeNull();
    expect(parseDoorAsk({ ...base, cmd: "contact", did: "not-a-did" }, "contact")).toBeNull();
    expect(parseDoorAsk({ ...base, cmd: "end_device", deviceId: "abcdefgh12345678" }, "end_device")).toBeNull();
    expect(parseDoorAsk({ ...base, cmd: "passkeys", has: "maybe" }, "passkeys")).toBeNull();
    expect(parseDoorAsk({ ...base, cmd: "setup", state: "ready" }, "setup")).toBeNull();
    expect(parseDoorAsk({ ...base, cmd: "space_copy", op: "delete" }, "space_copy")).toBeNull();
    expect(parseDoorAsk({ ...base, cmd: "verify_passkey", challenge: "short" }, "verify_passkey")).toBeNull();
  });
});
