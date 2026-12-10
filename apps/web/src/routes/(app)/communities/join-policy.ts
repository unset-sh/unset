// The three ways into a community, as the founding form and the settings form offer them.
import type { JoinPolicy } from "#lib/server/accounts/index.ts";

export const JOIN_POLICIES = [
  { value: "open", label: "Open", hint: "Anyone can join right away." },
  { value: "approval", label: "Ask to join", hint: "People ask, and an admin lets them in or declines." },
  { value: "invite", label: "Invite only", hint: "People join only when invited. There is no request form." },
] as const satisfies readonly { value: JoinPolicy; label: string; hint: string }[];

/** A posted choice, or null for anything that is not one of the three. */
export const joinPolicyOf = (raw: FormDataEntryValue): JoinPolicy | null =>
  JOIN_POLICIES.find((each) => each.value === raw)?.value ?? null;
