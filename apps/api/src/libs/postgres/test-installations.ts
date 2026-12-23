// Test support: an installation written whatever stood before, as a test sets one up. The API's own writes name the
// version they were decided on.
import type { InstallationState, InstallationStore } from "../../modules/plugins/broker.ts";
import type { AccountUser } from "../../shared/identity/index.ts";

export async function putInstallation(
  store: Pick<InstallationStore, "get" | "save">,
  who: AccountUser,
  plugin: string,
  state: InstallationState,
): Promise<void> {
  const since = (await store.get(who.did, plugin))?.version ?? null;
  if ((await store.save(who, plugin, state, since)) === null) throw new Error("the installation changed meanwhile");
}
