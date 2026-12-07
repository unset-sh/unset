import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import { type Role, roleChange, roleOf } from "./roles.ts";

const me = "did:plc:me" as Did;
const them = "did:plc:them" as Did;
const change = (actorRole: Role | null, current: Role | null, next: Role | null, target = them) =>
  roleChange({ actor: me, actorRole, target, current, next });

describe("roleChange", () => {
  test("someone outside the community changes nothing", () => {
    expect(change(null, "member", null)).toEqual({ ok: false, code: "not_member" });
  });

  test("a moderator admits and removes members, but cannot give roles", () => {
    expect(change("moderator", null, "member").ok).toBe(true);
    expect(change("moderator", "member", null).ok).toBe(true);
    expect(change("moderator", "member", "moderator")).toEqual({ ok: false, code: "not_allowed" });
    expect(change("moderator", "moderator", null)).toEqual({ ok: false, code: "not_allowed" });
  });

  test("a plain member cannot admit anyone", () => {
    expect(change("member", null, "member")).toEqual({ ok: false, code: "not_allowed" });
  });

  test("an admin gives roles below their own to members below them", () => {
    expect(change("admin", "member", "moderator").ok).toBe(true);
    expect(change("admin", "moderator", "member").ok).toBe(true);
    expect(change("admin", "member", "admin")).toEqual({ ok: false, code: "not_allowed" });
    expect(change("admin", "admin", "member")).toEqual({ ok: false, code: "not_allowed" });
    expect(change("admin", "admin", null)).toEqual({ ok: false, code: "not_allowed" });
  });

  test("the owner makes and removes admins, but ownership only moves by transfer", () => {
    expect(change("owner", "member", "admin").ok).toBe(true);
    expect(change("owner", "admin", null).ok).toBe(true);
    expect(change("owner", "admin", "owner")).toEqual({ ok: false, code: "owner_transfer" });
    expect(change("admin", "owner", null)).toEqual({ ok: false, code: "owner_transfer" });
  });

  test("anyone may step down or leave, except the owner, so the community keeps one", () => {
    expect(change("admin", "admin", "moderator", me).ok).toBe(true);
    expect(change("moderator", "moderator", null, me).ok).toBe(true);
    expect(change("moderator", "moderator", "admin", me)).toEqual({ ok: false, code: "not_allowed" });
    expect(change("owner", "owner", null, me)).toEqual({ ok: false, code: "owner_transfer" });
    expect(change("owner", "owner", "admin", me)).toEqual({ ok: false, code: "owner_transfer" });
  });

  test("a role is given only to a member", () => {
    expect(change("owner", null, "admin")).toEqual({ ok: false, code: "target_not_member" });
  });
});

test("roleOf reads an unknown or missing role as a plain member", () => {
  expect(roleOf("admin")).toBe("admin");
  expect(roleOf("member")).toBe("member");
  expect(roleOf("superuser")).toBe("member");
  expect(roleOf(undefined)).toBe("member");
});
