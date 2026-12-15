# Upgrade notes

Steps to repeat whenever a pinned service or package is upgraded, kept here so they are not lost between upgrades.

## Matrix services (Synapse and Matrix Authentication Service)

These steps apply once Matrix Authentication Service (MAS) is added to the chat stack. It is not deployed yet: chat
still signs in through chat-door's tickets (`deploy/services/synapse/README.md`). The plan is to build MAS from the
official release with one small patch: upstream
[element-hq/matrix-authentication-service#6057](https://github.com/element-hq/matrix-authentication-service/pull/6057),
"Let the policy skip the consent screen on a new account's first sign-in". It adds a `skip_consent` policy
entrypoint, which the consent page evaluates after the policy's violation check, so that unset's own policy can spare
members signing in through unset.sh a MAS consent page. A stock release has no such hook: a custom policy can only
allow or deny a grant, so without the patch the consent page always shows. The spike that checked this is described
in [#896](https://github.com/unset-sh/unset/pull/896).

Once MAS runs, every time Synapse or MAS is updated:

1. Re-apply the #6057 patch to the new MAS release tag and build it. If it no longer applies cleanly, rework it
   against the new release before deploying.
2. Rebuild the policy with the `authorization_grant/skip_consent` entrypoint and keep `skip_consent_entrypoint` set in
   the MAS configuration.
3. Check on staging that a member signing in from unset.sh lands back in chat with no MAS consent page, both on a
   first sign-in and on a later one.
4. Once a MAS release includes #6057, drop the patch, build from the plain release, and remove this section's patch
   steps.

The patch applied cleanly to MAS v1.31.0 in the spike.
