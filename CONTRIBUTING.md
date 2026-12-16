# Contributing to Copyhop

A real mismatch makes a great first contribution. Reduce the workflow to the
smallest failing example and replace identifying paths, tokens, private URLs and
environment variables with synthetic values. Include the action versions,
expected archive entry, restored location, and the Dockerfile line you expected
to match. A sanitized example without a patch is welcome.

## Work locally

Use Node.js 20 or newer. Run `npm ci --include=dev`, `npm test` and `npm run build`.
Run `npm run demo` to trace the fixture from `examples/git-context/`.
Expect **BLOCKED** before replay and **PASS** after it.
Open `dist/copyhop.html` to try the UI. `npm run test:glob` compares with the
published Actions glob library on Linux. `npm run test:docker` opts into five
local BuildKit builds. They only send generated fixtures to your Docker daemon.

- `src/workflow.js` parses YAML and proposes small line edits.
- `src/inputs.js` checks the selected Dockerfile path and retained inputs.
- `src/artifact.js` models the upload and restore paths.
- `src/docker.js` checks the effective ignore rules and direct COPY sources.
- `src/index.js` links steps, jobs and paths.
- `bin/copyhop.js` and `web/app.js` use the same public functions.

Add a failing example before changing a rule. Cite the upstream version or
reproduction that justifies it. Include a nearby case that should stay
unchanged. Keep the engine browser-compatible and free of filesystem, shell and
network access. Prefer an unresolved result when supporting only part of a rule.

## Good starting points

1. Add anonymized examples for real monorepo layouts and multiple upload roots.
2. Extend Docker character class matching with a BuildKit comparison.
3. Propose a way to supply the observed number of matching downloads in v5+.
4. Test keyboard navigation and the editor on a browser you use.

For a new CI provider, open a design discussion first with a minimal failing
workflow. Please keep changes focused and explain how you tested them.

## Check the standalone page

After building, run these optional Python Playwright checks from the checkout.
Use Chromium for the browser and contrast checks, and Firefox for the project
checks. The contrast script also accepts `--firefox`. Copyhop itself has no
Python dependency.

```sh
python3 scripts/check-browser.py   # Examples, repair replay, undo and file handling
python3 scripts/check-projects.py  # Switching workflows and handling retained inputs
python3 scripts/check-contrast.py  # Text contrast and keyboard focus at two widths
```

For path changes, include a nested Dockerfile and a different file with the
same name. Verify the trace cannot pass using inputs from the previous project.

For a candidate, also test the packaged HTML. With Python Playwright and its
Firefox test engine available, run `python3 scripts/check-download.py PATH`
where PATH is the versioned HTML beside its matching `.sha256` file. This
checks the digest against the README, renames the HTML in an otherwise empty
temporary folder and navigates to it directly in an offline context. It tests
the first reported step, replay and undo, a late checkout and a pinned action.

## Prepare a local review build

Before committing a candidate, update the version in the package and lockfile.
Build the page and update the README verification commands and both release
links. Put the digest from `sha256sum dist/copyhop.html` on its own line.
The package step checks the versioned HTML and `.html.sha256` links and
rejects stale digests. Mark the links as future destinations during private
review. Verify them without signing in before advertising public downloads.

Use a fresh, clean Git checkout on Linux. Run `npm ci --include=dev`,
`npm test`, `npm run demo` and `npm run package:local`. The last command
builds the page, checks the packed documentation, licenses and script hash,
and writes a source ZIP, page, checksum file, CLI tarball, build record and
SHA-256 manifest to `dist/copyhop-<version>/`. This step requires Git.
It creates no tags and publishes nothing. The tarball needs its runtime
dependency at install time.

Run `sha256sum --check SHA256SUMS.txt` inside the output directory.
For a reproducibility check, repeat in another checkout of the same commit
using the Node, npm and Git versions in `BUILD.json` and compare manifests.
Use a trusted manifest to check an external download.

On a public repository, a manual CI run also tests macOS and Windows hosts.
Check those results before announcing support. Tests that require filesystem
symlinks may be skipped if the host lacks permission.
