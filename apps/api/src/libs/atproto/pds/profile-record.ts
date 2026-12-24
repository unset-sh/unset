// Where the member's sh.unset.actor.profile record (the profile page) is in their own repo.
// The record key is the lexicon's literal "self" (packages/lexicons/lexicons/sh/unset/profile.json).
export const PROFILE_COLLECTION = "sh.unset.actor.profile";
export const PROFILE_RKEY = "self";
export const PROFILE = { collection: PROFILE_COLLECTION, rkey: PROFILE_RKEY } as const;
