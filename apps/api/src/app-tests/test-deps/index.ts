// Test support: internal API dependencies whose every operation fails the test if called, so a test names only what
// it uses.
import type { InternalApiDeps } from "../../app.ts";
import { accountDefaults, accountDeps, type AccountOverrides } from "./accounts.ts";
import { chatDeps, type ChatOverrides } from "./chat.ts";
import { communityDefaults } from "./communities.ts";
import { imageDeps, type ImageOverrides } from "./images.ts";
import { notificationDefaults, notificationDeps, type NotificationOverrides } from "./notifications.ts";
import { pageDefaults, pageDeps, type PageOverrides } from "./pages.ts";
import { profileDefaults, profileDeps, type ProfileOverrides } from "./profiles.ts";
import { searchDefaults } from "./search.ts";
import { socialDefaults } from "./social.ts";
import { unused } from "./unused.ts";
import { readiness, testClients } from "../../libs/testing/index.ts";

export const WEB_ORIGIN = "http://127.0.0.1:8080";

type PortOverrides = AccountOverrides &
  ChatOverrides &
  ImageOverrides &
  NotificationOverrides &
  PageOverrides &
  ProfileOverrides;

export function testDeps(overrides: Partial<Omit<InternalApiDeps, keyof PortOverrides>> & PortOverrides = {}) {
  return {
    probes: testClients(readiness(true)),
    oauthClientMetadata: unused("oauthClientMetadata"),
    serviceDidDocument: () => undefined,
    signInServer: unused("signInServer"),
    report: unused("report"),
    serviceReports: unused("serviceReports"),
    recordVersion: unused("recordVersion"),
    found: Object.assign(unused("found"), {
      handleDomain: unused("found.handleDomain"),
    }),
    webOrigin: WEB_ORIGIN,
    graphChanged: unused("graphChanged"),
    graphChangedLater: unused("graphChangedLater"),
    settingsChanged: unused("settingsChanged"),
    pluginsWhenOff: { list: unused("list"), switchOff: unused("switchOff") },
    ...accountDefaults,
    ...communityDefaults,
    ...notificationDefaults,
    ...pageDefaults,
    ...profileDefaults,
    ...searchDefaults,
    ...socialDefaults,
    ...overrides,
    ...accountDeps(overrides),
    ...chatDeps(overrides),
    ...imageDeps(overrides),
    ...notificationDeps(overrides),
    ...pageDeps(overrides),
    ...profileDeps(overrides),
  } satisfies InternalApiDeps;
}
