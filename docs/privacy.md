# Privacy and network behavior

| Operation | Network activity and local data |
| --- | --- |
| Install tools and run `npm ci` or `uv sync` | Package registries, browser binaries and other installation downloads may use the network. Use an installed local Chrome/Chromium for browser engines if the render phase must stay offline. |
| `make`, `preview`, `compare`, `choose`, `apply`, `edit`, `undo`, `review`, `render` | The built-in prompt workflow processes local media and captions and writes local output. It has no upload step or account requirement. Studio sets `HYPERFRAMES_NO_TELEMETRY=1` for engine subprocesses. Custom HTML and optional browser/asset setup can make their own network requests. |
| `sound`, `verify` | Local only. `sound` runs the sound-effects script through uv with bundled CC0 sounds and `--bundled-only`, and `verify` reads local files and tool versions. Records store relative paths and the Studio command, without the brief text or absolute media paths. `sound --swaps <file> --allow-download` downloads the Mixkit sounds selected in that file from `assets.mixkit.co` into the ignored report folder. Without `--allow-download` a Mixkit selection fails. Playing a Mixkit alternative in the generated `report.html` streams it from Mixkit. |
| `guide "<request>" --offline` | Builds the guide without fetching references. It may include external links that contact their service when opened. |
| `guide "<request>"` | Queries Openverse with a generic inferred term or the exact value of `--search`, and downloads the Khronos showcase index from GitHub. `--board` with `PINTEREST_ACCESS_TOKEN` sends the board ID and credential to Pinterest. Use only public search terms. Opening external thumbnails or links in the guide contacts their hosts. |
| Optional media and SFX tools | Some workflows download licensed sounds, models or other assets. HeyGen and other cloud generation require a separate explicit request and their own terms. The synthetic starter uses none of these. |

Keep plans, briefs, copy tables, source footage, reference files, rendered output and credentials in local ignored paths or outside the checkout. Review filenames, author metadata, source, attachments and command output before sharing. Use synthetic data in issues, commits and CI.

CI checks the tracked snapshot for known artifact paths and secret-file patterns, and Gitleaks scans the checked-out commit's reachable history for recognized secrets with redaction on. Bundled skill media is matched by exact path and Git blob against the [reviewed media list](../scripts/reviewed-skill-media.json). The [notices](../NOTICE.md) document each component's terms. Review prose, renamed files and release artifacts separately before sharing.

Gitleaks exceptions for the HyperFrames [public PostHog ingestion key](https://posthog.com/docs/privacy#is-it-ok-for-my-api-key-to-be-exposed-and-public) and [OAuth client ID](https://www.rfc-editor.org/rfc/rfc6749#section-2.2) match only the upstream values at their respective source paths.

## Preparing a public source snapshot

Use the verified source tree as the starting point for an independent repository with a fresh root commit and a GitHub noreply identity. That snapshot carries the approved license and reviewed files without copying the private repository's commit history or GitHub discussions.

Changing the visibility of the existing repository requires a separate review of all reachable branches and tags, commit metadata, PR and issue content, and release attachments. Old PR refs and cached copies can outlive a branch rewrite. [GitHub guidance on removing sensitive data](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)
