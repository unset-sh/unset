// What a profile form was opened on, from its hidden fields: the values it showed and the version of the record they are.
import type { OwnProfile } from "./accounts/index.ts";
import { single } from "./sign-in/sign-in.ts";

/** A form that names no version can only make a first profile. */
export function openedProfile(form: FormData): Pick<OwnProfile, "cid" | "displayName" | "description"> {
  const displayName = single(form, "displayNameWas") ?? "";
  const description = single(form, "descriptionWas") ?? "";
  return {
    cid: single(form, "cidWas") ?? "",
    ...(displayName === "" ? {} : { displayName }),
    ...(description === "" ? {} : { description }),
  };
}
