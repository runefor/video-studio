# Architecture and extensions

## From brief to export

1. [Studio CLI](../scripts/studio.mjs) accepts a brief or a local media folder. [Brief parsing](../scripts/brief.mjs) and [storyboard creation](../scripts/storyboard.mjs) create a plan in `private/<slug>/video.json` and a keyed caption table in `public/<slug>/copy.md`.
2. [Plan loading](../src/prompt/plan.mjs) and the [copy-table parser](../src/shared/copy-table.mjs) turn these into render inputs. Plans contain caption keys. Engines read the corresponding text from the local table.
3. [Render dispatch](../scripts/render-project.mjs) selects the FFmpeg adapter or HyperFrames generator. Native projects live under `hyperframes/<slug>/`. [Engine execution](../scripts/engine.mjs) invokes the installed CLI.
4. [A/B choices](../scripts/choices.mjs) and [edit history](../scripts/history.mjs) manage local previews and reversible plan changes. Generated videos and review pages go under `out/`.

## Add a prompt technique

Use `push-in` in [techniques.mjs](../src/prompt/techniques.mjs) and [camera.mjs](../src/prompt/camera.mjs) as a starting point. Register a stable ID, compatible scene types and defaults. Implement the bounded frame-based parameters and map them in the FFmpeg and HyperFrames adapters that support the technique. Keep the loader compatible with saved plans and update validation if the technique introduces new plan fields. For an engine that cannot represent it, report the limitation before render and document the supported engines.

Use synthetic fixtures with [technique tests](../scripts/techniques.test.mjs) and the [local smoke checks](local-verification.md). Verify the rendered output for each engine you claim to support. Keep the source and attributions for any dependency or vendored asset in [NOTICE.md](../NOTICE.md).

## Add a native project

Use a neutral slug and the engine layout in [AGENTS.md](../AGENTS.md). HyperFrames uses a seekable HTML timeline. Store the caption table and project media locally.
