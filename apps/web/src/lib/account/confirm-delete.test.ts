import { describe, expect, test } from "vitest";
import { confirmationOf, confirmsDeletion } from "./confirm-delete.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const withHandle = { did: DID, handle: "alice.example.com" };
const withoutHandle = { did: DID, handle: null };

describe("confirming an account deletion", () => {
  test("asks for the handle when it verified, else the DID", () => {
    expect(confirmationOf(withHandle)).toBe("@alice.example.com");
    expect(confirmationOf(withoutHandle)).toBe(DID);
  });

  test("a handle matches with or without its @, in any case, and with spaces around it", () => {
    for (const typed of ["@alice.example.com", "alice.example.com", " Alice.Example.COM ", "@ALICE.example.com"]) {
      expect(confirmsDeletion(typed, withHandle), typed).toBe(true);
    }
  });

  test("anything else does not, the DID included when a handle is asked for", () => {
    for (const typed of ["", "@", "alice", "@alice.example.co", "bob.example.com", "@@alice.example.com", DID]) {
      expect(confirmsDeletion(typed, withHandle), typed).toBe(false);
    }
  });

  test("without a handle only the exact DID matches", () => {
    expect(confirmsDeletion(` ${DID} `, withoutHandle)).toBe(true);
    for (const typed of ["", DID.toUpperCase(), "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", "@alice.example.com"]) {
      expect(confirmsDeletion(typed, withoutHandle), typed).toBe(false);
    }
  });
});
