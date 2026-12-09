/** Where a public profile is addressed. `handle.invalid` is not an address. */
export function profilePath(profile: { readonly did: string; readonly handle?: string }): string {
  return profile.handle && profile.handle !== "handle.invalid" ? `/@${profile.handle}` : `/@${profile.did}`;
}

/**
 * The one name a member goes by wherever they are listed or titled: the display name, else a usable handle as @handle,
 * else the DID. A list that has the display name shows the handle beneath it (`hasName`).
 */
export function profileName(profile: {
  readonly did: string;
  readonly handle?: string;
  readonly displayName?: string;
}): string {
  const displayName = profile.displayName?.trim();
  if (displayName) return displayName;
  return profile.handle && profile.handle !== "handle.invalid" ? `@${profile.handle}` : profile.did;
}

/** Whether the member has a display name, so their handle is worth showing under it rather than as their name. */
export const hasName = (profile: { readonly displayName?: string }): boolean => !!profile.displayName?.trim();
