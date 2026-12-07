# Privacy and network behavior

| Operation | Network activity and local data |
| --- | --- |
| Install tools and run `npm ci` or `uv sync` | Package registries, browser binaries and other installation downloads may use the network. Use an installed local Chrome/Chromium for browser engines if the render phase must stay offline. |
| `make`, `preview`, `compare`, `choose`, `edit`, `undo`, `review`, `render` | The built-in prompt workflow processes local media and captions and writes local output. It has no upload step or account requirement. Studio sets `HYPERFRAMES_NO_TELEMETRY=1` for engine subprocesses. Custom HTML and optional browser/asset setup can make their own network requests. |
| `guide "<request>" --offline` | Builds the guide without fetching references. It may include external links that contact their service when opened. |
| `guide "<request>"` | Queries Openverse with a generic inferred term or the exact value of `--search`, and downloads the Khronos showcase index from GitHub. `--board` with `PINTEREST_ACCESS_TOKEN` sends the board ID and credential to Pinterest. Use only public search terms. Opening external thumbnails or links in the guide contacts their hosts. |
| Optional media and SFX tools | Some workflows download licensed sounds, models or other assets. HeyGen and other cloud generation require a separate explicit request and their own terms. The synthetic starter uses none of these. |

Keep plans, briefs, copy tables, source footage, reference files, rendered output and credentials in local ignored paths or outside the checkout. Review filenames, author metadata, source, attachments and command output before sharing. Use synthetic data in issues, commits and CI.

CI checks the tracked snapshot for known artifact paths and secret-file patterns, and Gitleaks scans the checked-out commit's reachable history for recognized secrets with redaction on. Existing bundled skill media is matched by exact path and Git blob against the reviewed revision in [NOTICE.md](../NOTICE.md). An exception permits the existing bytes in this private repository. CI does not review the rights to those bytes or infer whether arbitrary prose or renamed files contain private material.
