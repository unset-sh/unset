/** Whether this address is the signed-in member's own page. `handle.invalid` is not an address. */
export function ownsPage(actor: string, profile: { readonly did: string; readonly handle?: string }): boolean {
  if (actor === profile.did) return true;
  return profile.handle !== undefined && profile.handle !== "handle.invalid" && actor === profile.handle;
}
