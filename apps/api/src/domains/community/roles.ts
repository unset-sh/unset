// Who may change whose place in a community (docs/protocol/community.md). The member list of the community's space
// says who is in; sh.unset.community.role records say who holds more. unset writes both as the community's account,
// and only after this answers ok for the member asking.
import type { Did } from "../identity/index.ts";

/** Lowest first. A member with no role record is a `member`. */
export const ROLES = ["member", "moderator", "admin", "owner"] as const;
export type Role = (typeof ROLES)[number];

const rank = (role: Role) => ROLES.indexOf(role);

/** A role record's value as a role: an unknown one is a plain member (lexicons/sh/unset/community/role.json). */
export const roleOf = (value: unknown): Role =>
  ROLES.includes(value as Role) && value !== "member" ? (value as Role) : "member";

export type RoleRefusal =
  /** The one asking is not a member. */
  | "not_member"
  /** A role for someone who is not a member yet: admit them first. */
  | "target_not_member"
  /** Ownership moves only by transfer, with the founder's rotation key; the owner cannot leave or step down. */
  | "owner_transfer"
  /** Only roles below one's own, for members below one's own. */
  | "not_allowed";

/**
 * Whether `actor` may move `target` from `current` to `next`. null is "not a member": `next` null removes them, or is
 * leaving when they are the actor. One may step down or leave, give only a role below one's own, and change only a
 * member below oneself; admitting someone takes a moderator. The owner stays until ownership is transferred, so a
 * community always has someone who holds every role.
 */
export function roleChange(change: {
  readonly actor: Did;
  readonly actorRole: Role | null;
  readonly target: Did;
  readonly current: Role | null;
  readonly next: Role | null;
}): { readonly ok: true } | { readonly ok: false; readonly code: RoleRefusal } {
  const { actor, actorRole, target, current, next } = change;
  if (actorRole === null) return { ok: false, code: "not_member" };
  if (current === "owner" || next === "owner") return { ok: false, code: "owner_transfer" };
  if (current === null && next !== null && next !== "member") return { ok: false, code: "target_not_member" };
  if (actor === target) {
    return next === null || rank(next) < rank(actorRole) ? { ok: true } : { ok: false, code: "not_allowed" };
  }
  if (current === null) return rank(actorRole) >= rank("moderator") ? { ok: true } : { ok: false, code: "not_allowed" };
  const above = rank(actorRole) > rank(current) && (next === null || rank(actorRole) > rank(next));
  return above ? { ok: true } : { ok: false, code: "not_allowed" };
}
