---
version: 2026-12-23
---

# Who we are

The operator of unset.sh decides why the personal information in this notice is used. The person in charge of protecting it can be reached at {{privacyContact}}.

# What we hold

- **Your account identifier (DID) and handle**, so we know who you are when you sign in.
- **Your sign-in tokens** for your AT Protocol account, sealed so that only the unset.sh server can open them, and your unset.sh sessions. We never hold your password: you type it only on your own sign-in server.
- **The browser and system each session started with**, such as "Firefox on Linux", and **the IP address it signed in from**, so Settings › Security can show your signed-in browsers and where each one signed in. See IP addresses below.
- **Your passkeys' public keys**, if you add passkeys. The private key never leaves your device.
- **Your authenticator app's secret and your backup codes**, if you set them up, both encrypted, so we can check the codes you type.
- **The email address you add for sign-in codes**, if you add one under Settings › Security, and when you proved it is yours. Each code is kept only as a hash, for 10 minutes. We count how many codes an address got today, up to 5, so nobody can flood an inbox through us.
- **Whether your sign-in server has confirmed your email address**: yes or no, and when we last asked. We never store the address your sign-in server holds.
- **Notifications**, such as new sign-in alerts, without any text you typed.
- **Your chat account**, if you open chat: a random account name that is not derived from your identifier or handle, and the browsers you signed in to chat with. The Chat section below says what the chat server keeps.
- **Your Search and AI choices**, if you make them under Settings › Privacy: whether search engines and AI search may show your public page, and the search title and description you typed. Both are off until you turn them on.
- **Our copy of your public records**, such as your public page, cards and follows, so we can show them quickly and list you in people search and Explore.
- **The plugins you install and what each one stores for you.** See Plugins below.
- **The agents you connect**, such as an AI assistant using our MCP server, and what you allowed each one to read.
- **Your access to the communities you join**, so unset.sh can act in them for you.
- **Whether your account is still new**: limited, lifted, or held after a report, and when the limits lift. While it is limited, we also count how many follows, friend requests and uploads you made today. See New member limits below.
- **A new picture you upload**, for up to a day before you save it, while it waits to be added to your page.

Your page, its cards, your pictures, your bookmarks and your preferences are records in your own AT Protocol account on your sign-in server, not on unset.sh. Cards you show to fewer than everyone, your bookmarks and your preferences are kept in a private space on that server, which unset.sh reads with your permission. Nobody learns that you bookmarked their page or card.

## IP addresses

We keep the IP address each sign-in came from, with that sign-in, for 30 days. For an IPv6 address we keep only its first half, the part that names your network rather than your device. We use it to keep your account safe: Settings › Security shows it beside each signed-in browser so you can spot one that is not yours, and it is in your data download. After 30 days we clear it, even if you are still signed in, and it goes at once when that session ends.

We keep no other IP address. Our sign-in and request limits count requests under a keyed hash of the address that changes every day and names no one, and those counters last a day at most. Our server logs remove IP addresses and account identifiers before anything is written; we trace an error by its request number instead.

# Pictures

- **Hidden details are removed on your device.** Before a picture leaves your browser, your browser removes its metadata, such as where and when it was taken and the camera. If your browser runs without JavaScript, our server removes it instead, in memory, and never stores it.
- **Who sees a picture** follows the card or page it is on. A picture not on any card is visible only to you.
- **Safety checks.** Before a picture is added or shown, we check it against what our moderators have labelled. Public pictures may also be sent to an outside safety service that looks for child sexual abuse material. Private pictures are never sent out: they are checked only by a hash or a match made on our own servers.
- **Pictures from web search** load through our picture proxy, so the site that holds a picture sees our server, not you.

# Text

**Text safety checks.** When you save a card, on your page, in your private space or on a community page, we check its words and links on our own servers; nothing is sent to an outside service. A card that links to an address on a known child-abuse list from a child-protection organisation is not saved. If a listed term appears, or our own text classifier scores the words as likely harmful, our moderators are asked to review it; nothing is removed automatically. For text in your private space, moderators are told who wrote it and where, but not the words themselves. We keep only the review report, not a copy of your words.

# New member limits

A new unset.sh account is limited for its first 7 days: fewer follows, friend requests and uploads each day, no messages to people who neither follow you nor are your friends, and no new communities. The limits lift early once two of these add up: a passkey or authenticator app, a friendship with an established member, a filled-in page with no reports, or real public history elsewhere on the AT Protocol network. To check that history, we send only your account identifier (DID) to Bluesky's public AppView and read your account's age, posts and followers from its public answer. We store only the result, limited or lifted, and when the limits lift, never the reasons behind it. A report can keep the limits in place until a moderator decides.

# Content from other sites

A card can hold a video, song or other content from another site, such as YouTube, Vimeo, Spotify, SoundCloud or CodePen. Nothing loads from that site until you press Play, unless you chose otherwise under Settings › Privacy › Content from other sites (Click to load, Always or Never). Once it loads, that site gets your IP address and browser details, and it may set its own cookies under its own privacy policy.

# Cookies

All our cookies are our own. None of them tracks you across sites or serves advertising, so we do not ask for consent with a banner. Each is sent only to the site that set it.

Needed for the site to work:

| Cookie                 | What it does                                             | How long                        |
| ---------------------- | -------------------------------------------------------- | ------------------------------- |
| `__Host-sid`           | Keeps you signed in                                      | 400 days, or until you sign out |
| `__Host-oauth_nonce`   | Ties a sign-in to this browser                           | 1 hour                          |
| `__Host-login_attempt` | Counts sign-in attempts from this browser, naming no one | 1 day                           |
| `__Host-login_target`  | Holds the sign-in server's address for the next step     | 2 minutes                       |
| `__Host-passkey`       | Holds a passkey setup that this browser started          | 5 minutes                       |
| `__Host-chat_return`   | Brings you back to chat after signing in                 | 10 minutes                      |
| `__Host-login_next`    | Brings you back to the page you were on after signing in | 10 minutes                      |
| `__Host-agent_request` | Holds an agent's request while you sign in to allow it   | 10 minutes                      |

Remembering a choice you made:

| Cookie           | What it remembers                        | How long |
| ---------------- | ---------------------------------------- | -------- |
| `__Host-theme`   | Light, dark or system theme              | 1 year   |
| `__Host-access`  | Your accessibility choices               | 1 year   |
| `__Host-break`   | When the break you took ends             | 8 days   |
| `__Host-quiet`   | That you turned off the passkey reminder | 1 year   |
| `__Host-started` | That you hid the "Get started" card      | 1 year   |

`__Host-avatar` keeps the avatar you just chose for 10 minutes, so the top bar shows it at once.

The chat site, unset.cc, sets its own: `__Host-chat-browser` recognises your browser so chat can find its keys again (400 days), and `__Host-chat-state` and `__Host-chat-return` carry a sign-in for 10 minutes.

Your browser also keeps, in its own storage, whether you turned off single-key shortcuts, and chat keeps your message keys there, locked.

# Plugins

Plugins add features to unset.sh. A plugin sees only what you grant it when you install it. It never sees your session, your sign-in tokens or your password. What a plugin stores for you is kept by unset.sh, apart for each plugin, and is deleted when you remove the plugin or delete your account.

# Agents

You can let an agent, such as an AI assistant, read your unset data through our MCP server. You allow each agent on a consent page, and it can then read only for you and only what you allowed. Until you allow it, it gets nothing.

# Chat

Chat messages are end-to-end encrypted: your browser locks each message before it leaves, and only you and the person you write to hold the keys that open it.

- **What our chat server stores:** who you talk to and when, whether a request is waiting or accepted, the people you blocked, your signed-in browsers and when each was last used, how many unread conversations each one has, and your messages, encrypted. Reactions are one of eight emoji and are not encrypted, so the server can check them.
- **What it cannot read:** the text of your messages, any pictures sent in chat, and your keys. Your keys are kept only locked with your recovery key or your chat passkey, and neither leaves your device.
- **What leaves your device readable:** only a report. When you report someone in chat, your browser sends the reason and the messages you choose to include, as it decrypted them, to our moderators.
- **Where it is kept:** on our chat server at unset.cc. If you keep a copy of your message keys in your own space, that copy, still locked with your recovery key, is also on your sign-in server.
- **How long:** a browser's chat session ends 24 hours after it signs in. Your message history stays until you delete it.
- **Deleting it:** you can delete a message you sent, for both of you. Deleting a message with a photo or file deletes the file from our server too. Settings › Security › Delete my message history deletes the messages kept for old recovery keys and every photo and file you sent. Deleting your unset.sh account erases your chat account and every file you sent. The person you wrote to keeps their own copy of the conversation.
- **Third parties:** none. Chat uses no outside service, and its server is ours.

You can download your messages from the chat page (Download my messages). Your browser decrypts them and saves the file itself: it never passes through our servers.

# Who else receives it

- **Your sign-in server** receives the records unset.sh writes for you, and answers whether your email is confirmed.
- **Web search**: when you search the web from the search bar, your query goes from our server to the search engines our search service uses. They see our server, not your browser.
- **Email**: sign-in codes go out through an email delivery service over SMTP (Resend today), which receives your address and the code.
- **Picture safety**: public pictures may be sent to an outside safety service, as Pictures above says. Reports and moderation go to our own moderation service.
- **Bluesky's public AppView** receives your account identifier while your account is new, to look up its public history, as New member limits above says.
- **Sites whose content you load**, as Content from other sites above says.
- The hosting provider will be named here before launch.

# How long we keep it

| What                                                               | How long                                                                         |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| Account, handle, passkeys and email confirmation answer            | Until you delete your unset.sh account                                           |
| Sessions and their browser and system name                         | Until you sign out, or 7 days without use                                        |
| The IP address a sign-in came from                                 | 30 days, or until that session ends if sooner                                    |
| Authenticator secret, backup codes and sign-in email               | Until you remove them or delete your unset.sh account                            |
| Email codes                                                        | 10 minutes                                                                       |
| A new picture not yet saved                                        | 1 day                                                                            |
| Our copy of your public records                                    | Until you change or delete them, or delete your unset.sh account                 |
| New member state                                                   | Until you delete your unset.sh account                                           |
| New member daily counts                                            | 2 days                                                                           |
| Plugin data                                                        | Until you remove the plugin or delete your unset.sh account                      |
| Sealed sign-in tokens                                              | Until your last session ends or you delete your account                          |
| Notifications                                                      | 30 days                                                                          |
| Which events you were notified of, so none is repeated             | 30 days                                                                          |
| Which senders' notifications you hide or keep off the bell         | Until you delete your unset.sh account                                           |
| Chat account                                                       | Until you delete your unset.sh account                                           |
| Chat sessions                                                      | 24 hours from sign-in                                                            |
| Encrypted chat history                                             | Until you delete it                                                              |
| Agents you allowed and what each may read                          | Until you delete your unset.sh account                                           |
| Your access to communities                                         | Until you delete your unset.sh account                                           |
| People you removed or blocked, while your server is away           | Until your sign-in server has them, or you delete your unset.sh account          |
| Someone being added to your followers, friends or people you chose | Until your sign-in server's list is checked, or you delete your unset.sh account |
| Search and AI choices                                              | Until you turn them all off or delete your account                               |
| A note that work on your account is under way                      | 1 to 2 hours                                                                     |
| Rate-limit counters                                                | A day at most, under a keyed hash that changes every day and names no one        |

Server logs and request logs hold no IP address or account identifier, and are kept about 30 days. When a page fails in your browser, your browser tells our server which page it was and what kind of error it hit, and we log that; it carries no error text, web address or account identifier. We do not record your clicks. If we ever count how the site is used, it will be only as totals, or with your opt-in. We keep encrypted backups of our servers for about 5 weeks, so anything deleted is gone from them within that time.

# Your rights

Under Settings › Account you can download a copy of your public records, and a copy of everything unset.sh itself keeps about you, including your sign-ins and the IP address each came from. Secrets such as sign-in tokens and your authenticator secret are left out of it. Before each download of that copy we ask you to confirm it's you, with a passkey or a code, so someone holding only your signed-in browser cannot take it. If you have no way to confirm yet, you need to have signed in within the last ten minutes instead. You can ask for a copy of the information we hold, for a correction, or for erasure. Raise it with us first, at {{privacyContact}}. You can complain to the [Office of the Privacy Commissioner of Canada](https://www.priv.gc.ca/en/report-a-concern/) and to [Quebec's Commission d'accès à l'information](https://www.cai.gouv.qc.ca/english/).

You can delete your unset.sh account yourself under Settings › Account. It takes effect at once: we delete what is listed above, including our copy of your public records, so people search and Explore stop listing you and we stop showing your page, and every plugin's data for you; we end our access to your AT Protocol account and to communities through it, and close your chat account. If someone removed or blocked you and their sign-in server has not taken that yet, we keep that note, with your account identifier, until it has or they delete their account, so that coming back does not let you in again. We keep no saved copy of your pictures; a picture you uploaded but never saved expires within a day. Your AT Protocol account stays on your sign-in server. When you delete your unset.sh account you can choose to also delete what unset.sh saved in it (your page, cards, pictures, follows and friends, public and private); we delete those records first, and if that does not finish we delete nothing and you can try again. Otherwise your records stay on your sign-in server until you delete them there; what other apps saved always stays.

# Federation

Public cards and your public profile are records in your AT Protocol account, so relays and other apps can copy them, and we cannot erase every copy. Your account identifier (DID) and every handle it has had are written to the public PLC directory, which keeps that history forever. Nobody, including us, can remove it.

# Contact

Privacy: {{privacyContact}}. Support: {{supportContact}}. See also [our domains](/legal/domains).

# Changes

- 2026-10-17: First placeholder. Not reviewed by a lawyer. Not legal advice.
- 2026-11-19: Added Search and AI choices and the public PLC history of your identifier.
- 2026-12-02: Rewritten for the new unset.sh: sign-in from any AT Protocol server, no account email sent by us, private cards kept in your own private space, passkeys, chat accounts, web search, and immediate deletion from Settings.
- 2026-12-03: Added what chat stores, what it cannot read, reports from chat, and how to delete or download your messages.
- 2026-12-10: Added cookies, IP addresses, pictures and their safety checks, content from other sites, sign-in codes by email, authenticator apps, bookmarks, plugins, agents, our copy of your public records, what account deletion also removes, and how long logs are kept. Not reviewed by a lawyer.
- 2026-12-10: Added automatic text safety checks.
- 2026-12-10: Added new member limits and the public history lookup that can lift them early.
- 2026-12-11: We now keep the IP address each sign-in came from for 30 days, shown in Settings › Security; sessions keep only the browser and system name; you can download everything unset.sh keeps about you. Not reviewed by a lawyer.
- 2026-12-14: Added the agents you allow and your access to communities to what we hold and how long we keep it. Not reviewed by a lawyer.
- 2026-12-14: Downloading everything unset.sh keeps about you now asks you to confirm it's you each time. Not reviewed by a lawyer.
- 2026-12-14: Added the error reports your browser sends when a page fails. Not reviewed by a lawyer.
- 2026-12-22: Added the short-lived note that work on your account is under way, such as saving your page. Not reviewed by a lawyer.
- 2026-12-22: Added our copy of which notifications you hide, which we keep so that they stay hidden while your server is away. Not reviewed by a lawyer.
- 2026-12-23: Added what we keep after you delete your account when someone had removed or blocked you and their sign-in server has not taken it yet. Not reviewed by a lawyer.
- 2026-12-23: Added the 30-day note of which events you were notified of, so that none is repeated. Not reviewed by a lawyer.
- 2026-12-23: The cookie that keeps you signed in now stays for up to 400 days. After 7 days without use you are still signed out. The one that ties a sign-in to this browser stays for an hour. Not reviewed by a lawyer.
