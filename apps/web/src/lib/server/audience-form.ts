// The privacy form of Settings › Privacy and of setup: who sees the member's page, and the public copies of their follows
// and friends. The copies are read apart, so their failure leaves the audience usable.
import { type RequestEvent, fail } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import type { Preferences, Visibility } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { only } from "#lib/server/only.ts";
import { memberOf, shown } from "#lib/server/route.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";

/** The audiences a member can choose; `signed-in` and `owner-only` are older values the API still reads. */
export const AUDIENCES: ReadonlySet<string> = new Set<Visibility>([
  "public",
  "followers",
  "friends",
  "chosen",
  "only-me",
]);

/** What the form shows, and the preferences it read for that; null when they could not be read. */
export async function readAudience({ locals, cookies }: Pick<RequestEvent, "locals" | "cookies">) {
  const member = memberOf(locals);
  const [read, answer] = await Promise.all([
    services().accounts.visibility(member.token, locals.deadline),
    services()
      .accounts.preferences(member.token, locals.deadline)
      .catch(() => null),
  ]);
  const preferences = answer?.ok === true ? answer.preferences : null;
  const audience = {
    // Older values read as what they now mean: `owner-only` is only-me, and nobody new is offered `signed-in`.
    visibility: read.ok ? (read.visibility === "owner-only" ? "only-me" : read.visibility) : null,
    /** The member never chose who sees their page. */
    unchosen: read.ok && read.chosen === false,
    /** The page was opened again outside unset, or opening it here did not finish: the level shown holds until they save. */
    reopened: read.ok && read.unfinished === "conflict",
    /** That is because their server was put back to an earlier state. */
    putBack: read.ok && read.putBack === true,
    /** A change to fewer people is not over: others may still see cards outside unset. */
    moving: read.ok && read.unfinished === "moving",
    /** Cards whose public copy stays until the member says which to keep. */
    undecided: read.ok ? (read.undecided ?? 0) : 0,
    lists: preferences === null ? null : only(preferences, "publicFollows", "publicFriends"),
    listsError: answer === null ? messageOf("privacy.unavailable") : answer.ok ? null : shown(answer, cookies),
    error: read.ok ? null : shown(read, cookies),
  };
  return { audience, preferences };
}

/**
 * The fields the member changed: each form field carries the value it was rendered with as `<name>Was`, so a tab left
 * open while another saved sends only what was edited in it and cannot put back a setting it did not touch.
 */
export function edited<T extends Record<string, string>>(form: FormData, fields: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(fields).filter(([name, value]) => form.get(`${name}Was`) !== value),
  ) as Partial<T>;
}

/** Saves the audience, then the copies the member changed. */
export async function saveAudience({ request, locals, cookies }: Pick<RequestEvent, "request" | "locals" | "cookies">) {
  const member = memberOf(locals);
  const form = await request.formData();
  const chosen = single(form, "visibility");
  if (chosen === null || !AUDIENCES.has(chosen)) return fail(400, { error: messageOf("profile.invalid") });
  const saved = await services().accounts.setVisibility(member.token, chosen as Visibility, locals.deadline);
  if (!saved.ok) return fail(ERROR_CODES[saved.code].status, { error: shown(saved, cookies) });
  // Unchecked boxes send nothing; each box shown sends what it was rendered with, so one not shown is left alone.
  const boxes = Object.fromEntries(
    ["publicFollows", "publicFriends"]
      .filter((name) => form.has(`${name}Was`))
      .map((name) => [name, String(form.has(name))]),
  );
  const lists = Object.fromEntries(
    Object.entries(edited(form, boxes)).map(([name, on]) => [name, on === "true"]),
  ) as Partial<Pick<Preferences, "publicFollows" | "publicFriends">>;
  if (Object.keys(lists).length > 0) {
    const was = Object.fromEntries(Object.entries(lists).map(([name, on]) => [name, !on]));
    const listsSaved = await services().accounts.setPreferences(member.token, { ...lists, was }, locals.deadline);
    if (!listsSaved.ok) return fail(ERROR_CODES[listsSaved.code].status, { error: shown(listsSaved, cookies) });
  }
  return {
    saved: saved.visibility,
    unmoved: saved.unmoved ?? 0,
    finishing: saved.unfinished === "moving",
    undecided: saved.undecided ?? 0,
    late: saved.late === true,
    picturesPublic: saved.picturesPublic === true,
    picturesStay: saved.picturesStay,
    picturesRetried: saved.picturesRetried === true,
  };
}
