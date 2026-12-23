// Greets the member by their profile's name and counts the greetings in its own storage. It can also send the member a
// notice and save their own page to their bookmarks, and sends one when their profile has changed, if they set it to.
/** @type {import("@unset-sh/plugin-sdk").Backend} */
export default async (input, core) => {
  const kind = /** @type {{ $type?: unknown, action?: unknown } | null} */ (input);
  if (kind?.$type === "sh.unset.plugin.event.profileChanged") {
    const chosen = await core.call("sh.unset.plugin.settings.read", {});
    if (!chosen.ok || chosen.value.values.tell !== true) return { told: false };
    const sent = await core.call("sh.unset.plugin.notify", { text: "Your profile has changed." });
    return { told: sent.ok };
  }
  if (kind?.action === "notice") {
    const sent = await core.call("sh.unset.plugin.notify", { text: "Hello from the Hello plugin." });
    return sent.ok ? { notice: "sent" } : { notice: null, refused: sent.error };
  }
  if (kind?.action === "bookmark") {
    const mine = await core.call("sh.unset.plugin.profile.read", {});
    if (!mine.ok) return { bookmark: null, refused: mine.error };
    const subject = `at://${mine.value.did}/sh.unset.actor.page/self`;
    const saved = await core.call("sh.unset.plugin.bookmark.add", { subject });
    return saved.ok ? { bookmark: "saved" } : { bookmark: null, refused: saved.error };
  }
  const profile = await core.call("sh.unset.plugin.profile.read", {});
  if (!profile.ok) return { greeting: null, refused: profile.error };
  const { displayName, handle } = profile.value;
  const greeting = `Hello, ${displayName || handle || "there"}!`;
  const counted = await core.call("sh.unset.plugin.storage.read", { key: "greetings" });
  if (!counted.ok) return { greeting, refused: counted.error };
  const times = Number(/** @type {{ times?: unknown } | undefined} */ (counted.value.value)?.times ?? 0) + 1;
  const saved = await core.call("sh.unset.plugin.storage.write", { key: "greetings", value: { times } });
  return { greeting, times: saved.ok ? times : null };
};
