// Fakes for profiles, discoverability, preferences and styles.
import type { DiscoverabilityPort } from "../../modules/profile/discoverability/contracts.ts";
import type { ProfilesPort, PublicProfilesPort } from "../../modules/profile/contracts.ts";
import type { InternalApiDeps } from "../../app.ts";
import { unused } from "./unused.ts";

export type ProfileOverrides = {
  profiles?: Partial<ProfilesPort>;
  publicProfiles?: Partial<PublicProfilesPort>;
  discoverability?: Partial<DiscoverabilityPort>;
};

export const profileDefaults = {
  preferences: {
    get: unused("preferences.get"),
    edit: unused("preferences.edit"),
  },
  styles: { get: unused("styles.get"), edit: unused("styles.edit") },
} satisfies Partial<InternalApiDeps>;

export function profileDeps(overrides: ProfileOverrides) {
  const profiles: ProfilesPort = {
    get: unused("profiles.get"),
    edit: unused("profiles.edit"),
    ...overrides.profiles,
  };
  const publicProfiles: PublicProfilesPort = {
    read: unused("publicProfiles.read"),
    identity: unused("publicProfiles.identity"),
    servedByHost: unused("publicProfiles.servedByHost"),
    ...overrides.publicProfiles,
  };
  const discoverability: DiscoverabilityPort = {
    get: unused("discoverability.get"),
    save: unused("discoverability.save"),
    listed: unused("discoverability.listed"),
    ...overrides.discoverability,
  };
  return { profiles, publicProfiles, discoverability };
}
