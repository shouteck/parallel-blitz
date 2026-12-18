# Security

Parallel Blitz runs your test suite, installs packages and, with `--pr`, uses a GitHub token. It is built to keep that token out of child processes and to never write outside the planned files (see the trust boundary in [docs/architecture.md](../docs/architecture.md)).

If you find a way around that, or any other vulnerability, please report it privately through [GitHub's vulnerability reporting](https://github.com/shouteck/parallel-blitz/security/advisories/new) rather than in a public issue. You should get a reply within a week.

Only the latest commit on `main` is supported.
