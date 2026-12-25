// Where the member's sh.unset.actor.profile record (the profile page) is in their own repo.
// The record key is the lexicon's literal "self" (packages/lexicons/lexicons/sh/unset/actor/profile.json).
import { sh } from "@unset-sh/lexicons";

export const PROFILE = { collection: sh.unset.actor.profile.$nsid, rkey: "self" } as const;
