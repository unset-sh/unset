// What a profile form was opened on, from its hidden fields: the values it showed and the version of the record they are.
import type { OwnProfile } from "./accounts/index.ts";
import { single } from "./sign-in/sign-in.ts";

/** `cid` null: the form names no version, or more than one. An empty one says there was no record yet. */
export type OpenedProfile = Pick<OwnProfile, "displayName" | "description"> & { readonly cid: string | null };

export function openedProfile(form: FormData): OpenedProfile {
  const displayName = single(form, "displayNameWas") ?? "";
  const description = single(form, "descriptionWas") ?? "";
  return {
    cid: single(form, "cidWas"),
    ...(displayName === "" ? {} : { displayName }),
    ...(description === "" ? {} : { description }),
  };
}
