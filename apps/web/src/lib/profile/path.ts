/** Where a public profile is addressed. `handle.invalid` is not an address, nor is a `lastHandle`, which others may hold by now. */
export function profilePath(profile: { readonly did: string; readonly handle?: string }): string {
  return profile.handle && profile.handle !== "handle.invalid" ? `/@${profile.handle}` : `/@${profile.did}`;
}

/**
 * The one name a member goes by wherever they are listed or titled: the display name, else a usable handle as @handle,
 * else the last one known while theirs can't be checked, else the DID. A list that has the display name shows the handle beneath it (`hasName`).
 */
export function profileName(profile: {
  readonly did: string;
  readonly handle?: string;
  readonly lastHandle?: string;
  readonly displayName?: string;
}): string {
  const displayName = profile.displayName?.trim();
  if (displayName) return displayName;
  const handle = profile.handle ?? profile.lastHandle;
  return handle && handle !== "handle.invalid" ? `@${handle}` : profile.did;
}

/**
 * `profileName` where the name says who did or asks something: a handle counts only while it verifies, never the last
 * one known, as the reader acts on the strength of it.
 */
export const actorName = ({ lastHandle: _, ...profile }: Parameters<typeof profileName>[0]): string =>
  profileName(profile);

/** Whether the member has a display name, so their handle is worth showing under it rather than as their name. */
export const hasName = (profile: { readonly displayName?: string }): boolean => !!profile.displayName?.trim();
