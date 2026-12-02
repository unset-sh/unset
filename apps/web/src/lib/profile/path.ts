/** Where a public profile is addressed. `handle.invalid` is not an address. */
export function profilePath(profile: { readonly did: string; readonly handle?: string }): string {
  return profile.handle && profile.handle !== "handle.invalid" ? `/@${profile.handle}` : `/@${profile.did}`;
}

/** The one name the title and the heading show: the display name, else a usable handle, else the DID. */
export function profileName(profile: {
  readonly did: string;
  readonly handle?: string;
  readonly displayName?: string;
}): string {
  const displayName = profile.displayName?.trim();
  if (displayName) return displayName;
  return profile.handle && profile.handle !== "handle.invalid" ? profile.handle : profile.did;
}
