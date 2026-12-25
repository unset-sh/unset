// GET and POST /settings/privacy: who sees the member's profile, public copies of follows and friends, and search and
// AI listing. Backend keeps the audience on the main page record and the authorizer, the opt-ins in the private space,
// and the Search and AI choices in its database. The audience and those two copies are setup's too (audience-form.ts).
import { type Cookies, type RequestEvent, fail } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import { LABELS } from "#lib/image-library/sensitive.ts";
import { parseSearchForm } from "#lib/profile/search-choices.ts";
import type { PictureChoice, Preferences, SearchChoices, SensitivePictures } from "#lib/server/accounts/index.ts";
import { AUDIENCES, edited, readAudience, saveAudience } from "#lib/server/audience-form.ts";
import { services } from "#lib/server/compose.ts";
import { only } from "#lib/server/only.ts";
import { config } from "#lib/server/runtime.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import type { Actions } from "./$types";
import { memberOf, shown } from "#lib/server/route.ts";

const FRIEND_REQUESTS: ReadonlySet<string> = new Set(["anyone", "followers", "nobody"]);

const EXTERNAL_CONTENT: ReadonlySet<string> = new Set(["never", "click", "always"]);

const PICTURE_CHOICES: ReadonlySet<string> = new Set<PictureChoice>(["show", "blur", "hide"]);

const NAMED_PEOPLE = 50;

export const load = async ({ locals, cookies }: Pick<RequestEvent, "locals" | "cookies">) => {
  const member = memberOf(locals);
  const [{ audience, preferences }, search, chosen] = await Promise.all([
    readAudience({ locals, cookies }),
    services().accounts.searchChoices(member.token, locals.deadline),
    services()
      .accounts.chosen(member.token, locals.deadline)
      .catch(() => null),
  ]);
  // Each person picked, named from their public profile; one that cannot be read shows by DID, as does everyone past
  // the first NAMED_PEOPLE, so a long list costs a bounded number of profile reads on every load.
  const people = chosen?.ok
    ? await Promise.all(
        chosen.members.map(async (did, index) => {
          if (index >= NAMED_PEOPLE) return { did, name: did, handle: undefined };
          const read = await services()
            .accounts.publicProfile(did, locals.deadline)
            .catch(() => null);
          const handle = read?.ok ? (read.profile.handle ?? read.profile.lastHandle) : undefined;
          return { did, name: (read?.ok ? read.profile.displayName : undefined) ?? handle ?? did, handle };
        }),
      )
    : null;
  // Search and AI listing off for the whole site (staging): the choices are kept and do nothing yet, and the page says so.
  const siteListed = config.SEARCH_LISTING === "on";
  return {
    ...audience,
    connections: preferences === null ? null : only(preferences, "friendRequests", "followerCount"),
    externalContent: preferences?.externalContent ?? null,
    sensitivePictures: preferences?.sensitivePictures ?? null,
    people,
    search: search.ok ? only(search.choices, "searchEngines", "aiSearch", "title", "description") : null,
    searchError: search.ok ? null : shown(search, cookies),
    siteListed,
  };
};

/**
 * What the member was shown for the fields `edit` changes, so that the save stops at a choice made since then. The API
 * checks each value.
 */
const shownFor = <T extends object>(form: FormData, edit: T): Partial<T> =>
  Object.fromEntries(
    Object.keys(edit).flatMap((name) => {
      const was = single(form, `${name}Was`);
      return was === null ? [] : [[name, was]];
    }),
  ) as Partial<T>;

/** Adds or takes off one person picked; the page shows the outcome. */
async function choose(locals: App.Locals, cookies: Cookies, did: string, on: boolean) {
  const saved = await services().accounts.setChosen(memberOf(locals).token, did, on, locals.deadline);
  if (!saved.ok) return fail(ERROR_CODES[saved.code].status, { chosenError: shown(saved, cookies) });
  return { chosenSaved: true, chosenWaiting: saved.waiting === true };
}

export const actions = {
  /** Adds someone to "People I choose", by handle or DID: anyone on the network. */
  addChosen: async ({ request, locals, cookies }) => {
    const actor = single(await request.formData(), "actor")
      ?.trim()
      .replace(/^@/, "");
    if (!actor) return fail(400, { chosenError: "Type a handle, such as alex.bsky.social." });
    const found = await services()
      .accounts.identity(actor, memberOf(locals).token, locals.deadline)
      .catch(() => null);
    if (found === null) return fail(503, { chosenError: messageOf("graph.unavailable") });
    if (!found.ok && found.code !== "http.not_found")
      return fail(ERROR_CODES[found.code].status, { chosenError: shown(found, cookies) });
    if (!found.ok) return fail(404, { chosenError: `No account was found for ${actor}.` });
    return choose(locals, cookies, found.did, true);
  },
  removeChosen: async ({ request, locals, cookies }) => {
    const did = single(await request.formData(), "did");
    if (did === null || !did.startsWith("did:")) return fail(400, { chosenError: messageOf("http.bad_request") });
    return choose(locals, cookies, did, false);
  },
  /** Who may send a friend request, and who sees the follower count. */
  connections: async ({ request, locals, cookies }) => {
    const form = await request.formData();
    const friendRequests = single(form, "friendRequests");
    const followerCount = single(form, "followerCount");
    if (!FRIEND_REQUESTS.has(friendRequests ?? "") || !AUDIENCES.has(followerCount ?? ""))
      return fail(400, { connectionsError: messageOf("profile.invalid") });
    const edit: Partial<Preferences> = edited(form, {
      friendRequests: friendRequests as Preferences["friendRequests"],
      followerCount: followerCount as Preferences["followerCount"],
    });
    if (Object.keys(edit).length === 0) return { connectionsSaved: true };
    const saved = await services().accounts.setPreferences(
      memberOf(locals).token,
      { ...edit, was: shownFor(form, edit) },
      locals.deadline,
    );
    if (!saved.ok) return fail(ERROR_CODES[saved.code].status, { connectionsError: shown(saved, cookies) });
    return { connectionsSaved: true };
  },
  /** Whether content another site serves, such as search pictures, loads at once, on a click, or never. */
  external: async ({ request, locals, cookies }) => {
    const form = await request.formData();
    const externalContent = single(form, "externalContent");
    if (!EXTERNAL_CONTENT.has(externalContent ?? "")) return fail(400, { externalError: messageOf("profile.invalid") });
    const edit = edited(form, { externalContent: externalContent as Preferences["externalContent"] });
    if (Object.keys(edit).length === 0) return { externalSaved: true };
    const saved = await services().accounts.setPreferences(
      memberOf(locals).token,
      { ...edit, was: shownFor(form, edit) },
      locals.deadline,
    );
    if (!saved.ok) return fail(ERROR_CODES[saved.code].status, { externalError: shown(saved, cookies) });
    return { externalSaved: true };
  },
  /** Whether a picture carrying each label shows, is blurred behind a button, or is left out. */
  pictures: async ({ request, locals, cookies }) => {
    const form = await request.formData();
    const chosen = LABELS.map(({ key }) => [key, single(form, key) ?? ""] as const);
    if (chosen.some(([, choice]) => !PICTURE_CHOICES.has(choice)))
      return fail(400, { picturesError: messageOf("profile.invalid") });
    const changed = edited(form, Object.fromEntries(chosen)) as Partial<SensitivePictures>;
    if (Object.keys(changed).length === 0) return { picturesSaved: true };
    const saved = await services().accounts.setPreferences(
      memberOf(locals).token,
      { sensitivePictures: changed, was: { sensitivePictures: shownFor(form, changed) } },
      locals.deadline,
    );
    if (!saved.ok) return fail(ERROR_CODES[saved.code].status, { picturesError: shown(saved, cookies) });
    return { picturesSaved: true };
  },
  visibility: saveAudience,

  search: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const parsed = parseSearchForm(await request.formData());
    if (parsed === null) return fail(400, { searchError: messageOf("profile.invalid"), searchField: null });
    const choices: SearchChoices = {
      searchEngines: parsed.searchEngines,
      aiSearch: parsed.aiSearch,
      ...(parsed.title === "" ? {} : { title: parsed.title }),
      ...(parsed.description === "" ? {} : { description: parsed.description }),
    };
    const saved = await services().accounts.setSearchChoices(member.token, choices, locals.deadline);
    if (!saved.ok) {
      const field = saved.field === "title" || saved.field === "description" ? saved.field : null;
      // The texts as typed come back, so a refused one can be corrected without retyping the other.
      return fail(ERROR_CODES[saved.code].status, {
        searchError: shown(saved, cookies),
        searchField: field,
        searchValues: parsed,
      });
    }
    return { searchSaved: only(saved.choices, "searchEngines", "aiSearch", "title", "description") };
  },
} satisfies Actions;
