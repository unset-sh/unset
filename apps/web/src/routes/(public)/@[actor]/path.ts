/** Where a public profile is addressed. `handle.invalid` is not an address. */
export function profilePath(profile: { readonly did: string; readonly handle?: string }): string {
  return profile.handle && profile.handle !== "handle.invalid" ? `/@${profile.handle}` : `/@${profile.did}`;
}
