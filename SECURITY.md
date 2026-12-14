# Security reporting

Report vulnerabilities in `unset-sh/unset` privately to **[security@unset.sh](mailto:security@unset.sh)**, the
contact in the organisation's [security policy](https://github.com/unset-sh/.github/blob/main/SECURITY.md).
If this repository offers **Security → Advisories → Report a vulnerability**, you can use that private form
instead. Do not put vulnerability details in an issue, pull request, discussion or public attachment.

## What to include

- The affected app, package or deployment configuration, and its version, commit or image digest.
- The security boundary you expected, what happened instead and the potential impact.
- Steps to reproduce, with a minimal example using accounts and data you control.

Remove credentials, private keys and other people's personal data from supporting material, and explain what you
removed. Keep follow-up details in the private report or email thread and coordinate public disclosure with the
maintainers. Do not access other people's data, disrupt services or test systems without permission.

## Scope and versions

This policy covers the apps, shared packages and deployment definitions in this repository. Which services talk to
each other and what each boundary checks is in [docs/trust-boundaries.md](docs/trust-boundaries.md). Development is on
[`staging`](https://github.com/unset-sh/unset/tree/staging). This repository has no published product releases or
declared supported release lines; identify the affected revision in your report rather than assuming a version
is supported.

The [organisation policy](https://github.com/unset-sh/.github/blob/main/SECURITY.md) also applies, including its
reporting and disclosure guidance. Ordinary bugs and usage questions follow
[Support](https://github.com/unset-sh/.github/blob/main/SUPPORT.md).
