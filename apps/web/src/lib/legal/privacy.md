---
version: 2026-12-03
---

# Who we are

The operator of unset.sh decides why the personal information in this notice is used. The person in charge of protecting it can be reached at {{privacyContact}}.

# What we hold

- **Your account identifier (DID) and handle**, so we know who you are when you sign in.
- **Your sign-in tokens** for your AT Protocol account, sealed so that only the unset.sh server can open them, and your unset.sh sessions. We never hold your password: you type it only on your own sign-in server.
- **The browser description each session started with** (its user agent), so Settings › Security can name your signed-in browsers. We do not store IP addresses.
- **Your passkeys' public keys**, if you add passkeys. The private key never leaves your device.
- **Whether your sign-in server has confirmed your email address**: yes or no, and when we last asked. We never store the address itself.
- **Notifications**, such as new sign-in alerts, without any text you typed.
- **Your chat account**, if you open chat: a random account name that is not derived from your identifier or handle, and the browsers you signed in to chat with. The Chat section below says what the chat server keeps.
- **Your Search and AI choices**, if you make them under Settings › Privacy: whether search engines and AI search may show your public page, and the search title and description you typed. Both are off until you turn them on.

Your page, its cards and your pictures are records in your own AT Protocol account on your sign-in server, not on unset.sh. Cards you show to fewer than everyone are kept in a private space on that server, which unset.sh reads with your permission.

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
- The hosting provider will be named here before launch.

# How long we keep it

| What                                                    | How long                                                            |
| ------------------------------------------------------- | ------------------------------------------------------------------- |
| Account, handle, passkeys and email confirmation answer | Until you delete your unset.sh account                              |
| Sessions and the browser description                    | Until you sign out, or 7 days without use                           |
| Sealed sign-in tokens                                   | Until your last session ends or you delete your account             |
| Notifications                                           | 30 days                                                             |
| Chat account                                            | Until you delete your unset.sh account                              |
| Chat sessions                                           | 24 hours from sign-in                                               |
| Encrypted chat history                                  | Until you delete it                                                 |
| Search and AI choices                                   | Until you turn them all off or delete your account                  |
| Rate-limit counters                                     | Minutes, under a keyed hash that changes every day and names no one |

Backups and logs: their retention will be set here before launch.

# Your rights

You can ask for a copy of the information we hold, for a correction, or for erasure. Raise it with us first, at {{privacyContact}}. You can complain to the [Office of the Privacy Commissioner of Canada](https://www.priv.gc.ca/en/report-a-concern/) and to [Quebec's Commission d'accès à l'information](https://www.cai.gouv.qc.ca/english/).

You can delete your unset.sh account yourself under Settings › Account. It takes effect at once: we delete what is listed above, end our access to your AT Protocol account, and close your chat account. Your AT Protocol account and its records stay on your sign-in server until you delete them there.

# Federation

Public cards and your public profile are records in your AT Protocol account, so relays and other apps can copy them, and we cannot erase every copy. Your account identifier (DID) and every handle it has had are written to the public PLC directory, which keeps that history forever. Nobody, including us, can remove it.

# Contact

Privacy: {{privacyContact}}. Support: {{supportContact}}. See also [our domains](/legal/domains).

# Changes

- 2026-10-17: First placeholder. Not reviewed by a lawyer. Not legal advice.
- 2026-11-19: Added Search and AI choices and the public PLC history of your identifier.
- 2026-12-02: Rewritten for the new unset.sh: sign-in from any AT Protocol server, no account email sent by us, private cards kept in your own private space, passkeys, chat accounts, web search, and immediate deletion from Settings.
- 2026-12-03: Added what chat stores, what it cannot read, reports from chat, and how to delete or download your messages.
