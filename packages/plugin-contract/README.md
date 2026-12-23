# @unset-sh/plugin-contract

What unset Core and a plugin package agree on: the Core operations a plugin may call and the events Core runs it for,
with the permission each needs and the sentence a member agrees to, and the plugin manifest and how Core reads it. Each
operation and the manifest are `sh.unset.plugin.*` lexicons in
[`@unset-sh/lexicons`](https://www.npmjs.com/package/@unset-sh/lexicons).

An event says that something changed, not how often. Several changes close together may arrive as one, and one may arrive
twice or, rarely, not at all, so a plugin reads the current state instead of counting events.

How to write, test and ship a plugin: [docs/plugins.md](https://github.com/unset-sh/unset/blob/staging/docs/plugins.md).

MIT. Copyright (c) 2026 Alex (Undefined6799).
