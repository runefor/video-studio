# Contributing

Use an authorized checkout and branch from `develop`. Open work pull requests against `develop` and follow the [release rules in AGENTS.md](AGENTS.md#git) to promote production-ready changes to `main`. Start with the [synthetic quickstart](README.md#quickstart) and check the [architecture](docs/architecture.md) for extension points.

- Use neutral slugs and synthetic examples. Keep working briefs, project copy, media, output and credentials in ignored local paths. Before submitting, run `node scripts/check-private-files.mjs` and review `git diff --cached --name-only`. The checker uses the tracked index and requires the inventory revision to be available locally. Unshallow the checkout if that revision is missing.
- Run `npm run verify`. For render changes, run `npm run ci:local` and exercise the affected engines. Report the platform, engine, versions and actual output checks.
- Provide source URLs, upstream revisions, SPDX identifiers and any required notices for new dependencies or copied material. See [NOTICE.md](NOTICE.md) for unresolved approvals and asset rights.
- Keep your change focused and use a Conventional Commit. Include a related issue and reproducible verification in the pull request. Use the reporting route in [SECURITY.md](SECURITY.md) for sensitive problems.
