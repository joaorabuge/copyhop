# Copyhop

**The download succeeded. Why does Docker say the file is missing?**

Trace one generated file through GitHub Actions and Docker `COPY`.
See where its path first goes wrong and try a suggested fix in memory.

**Private offline preview · 0.1.1-rc.4**

Open the supplied HTML in your browser after checking its digest. The file
runs offline without installation, an account or a server. Analysis stays
on your device. If you have the source, see the build instructions below.

Future release links, unavailable during private review · [Offline HTML](https://github.com/joaorabuge/copyhop/releases/download/v0.1.1-rc.4/copyhop-0.1.1-rc.4.html) · [SHA-256 file](https://github.com/joaorabuge/copyhop/releases/download/v0.1.1-rc.4/copyhop-0.1.1-rc.4.html.sha256)

**SHA-256 for `copyhop-0.1.1-rc.4.html`**

```text
7e5f6b3b91bf077a43bd6a952ca3929e19bf440b63ba9e0a3c898170d0ce4244
```

<details>
<summary>How to verify the file</summary>

Save both files in the same folder and run this from that folder on Linux.

```sh
sha256sum --check copyhop-0.1.1-rc.4.html.sha256
```

On macOS, use `shasum -a 256 copyhop-0.1.1-rc.4.html`. In PowerShell, use
`Get-FileHash -Algorithm SHA256 copyhop-0.1.1-rc.4.html`. Compare all 64
characters with the digest above, ignoring letter case. Stop if it differs.
If your browser blocks local files, follow your device policy.

</details>

## Your first trace in 60 seconds

Open the file. The **Git context** example highlights the first blocked
step and its line in the workflow. Select **Replay fix** to try a change,
then **Undo**. The original file stays untouched.

Choose **Late checkout** to see a different failure with a local context.
Try **Pinned action** to see how Copyhop reports uncertainty when it cannot
infer behavior from a commit. Keep SHA pins intact.

![Copyhop finds the Git context at line 22 while tracing dist/app.js](docs/trace.png)

## Why the first example fails

The [sample workflow](examples/git-context/release.yml) builds `dist/app.js`
and uploads the directory `dist/`. The archive contains `app.js`. The next job
downloads it into `dist/`, where it looks correct.

```text
Workspace       dist/app.js
Upload          app.js          release.yml:11
Download        dist/app.js     release.yml:21
Build context   BLOCKED         release.yml:22
```

By default, `docker/build-push-action` reads a Git snapshot. It misses the
newly downloaded version. **The build can still pass** if `COPY` finds an
older tracked file at the same path. This example already checked out the
repository, so the proposed change is one line.

```diff
       - uses: docker/build-push-action@v6
         with:
+          context: .
           push: false
```

**Check your ignore rules before switching.** A workspace context can include
local configuration or credentials. The simulation changes text in memory.
No runner, shell command or Docker build from your workflow is executed.

## Trace your own file

1. Select **New trace** when switching projects. Open, drop or paste the
   workflow, Dockerfile and effective ignore rules. Check each tab's source.
2. Confirm **Dockerfile path in runner workspace**. Browsers usually supply
   only the filename. For a nested file or pasted text, enter the actual
   workspace path, such as `docker/prod.Dockerfile`.
3. Enter the generated file's workspace path **before upload**. Without a
   transfer, use its path just before the build. Select **Trace file**.

Replacing a workflow puts earlier Dockerfile and ignore inputs on hold.
This includes pastes that leave only spaces or line breaks at the edges.
Reopen them or choose **Clear retained inputs** and supply the current files.
Recheck the generated path if you reuse it across workflows.

Reloading clears edits. **Save workflow** downloads the entire YAML, including
any secrets. Check reports for identifying paths, filenames and job names
before sharing.

## Build from source or use the CLI

From the supplied source directory, use Node.js 20+ and npm. The first
install downloads packages from npm, including build tools for the UI.

```sh
npm ci --include=dev
npm run demo
npm run build
```

Look for **BLOCKED** followed by **PASS** in the terminal. Open
`dist/copyhop.html` for the interactive version. Both work offline after setup.

To repeat the demo with JSON output, start at the source root.

```sh
cd examples/git-context
node ../../bin/copyhop.js dist/app.js --workflow release.yml --replay --json
```

For another project, change into its build context root. Invoke the CLI
from the checkout by path, replacing the example paths below with yours.
The file being traced always uses forward slashes relative to the runner
workspace. CLI input files use your host's paths.

```sh
node /path/to/copyhop/bin/copyhop.js dist/app.js --workflow release.yml --job image --artifact site
```

Use `--workflow -` to read YAML from standard input. The CLI defaults to
`Dockerfile` in the build context. Pass `--dockerfile PATH` from that
directory if the workflow selects another file. Copyhop checks the path
against the workflow without opening paths from YAML. It looks for
`<Dockerfile>.dockerignore` beside the selected file, then `.dockerignore`
in the context root. Override both with `--ignore PATH`. Automatic selection
requires regular files. Explicitly name only trusted symlinks.

Copyhop reads UTF-8 configuration text. It never opens the generated file,
executes workflow commands, contacts GitHub or starts Docker during analysis.
The **GitHub** link opens an external site.

| Exit | Meaning |
| --- | --- |
| 0 | This version of the file reaches a direct COPY under the stated assumptions. |
| 1 | A modeled step blocks this route. |
| 2 | Evidence is insufficient or input could not be read. |

`--json` returns the trace. `--replay` tries one suggested change and uses the
new result for the exit code. Combining them returns `{before, after}`. The
`after` field is null when no edit is available. For CI checks on what is
actually committed, omit `--replay`.

## Use the engine

```js
import { trace, applyFix } from './src/index.js'

const input = { file: 'dist/app.js', workflow, dockerfile, dockerfilePath: 'Dockerfile', ignore }
const result = trace(input)
if (result.fix) {
  const changed = applyFix(workflow, result.fix)
  console.log(trace({ ...input, workflow: changed }).status)
}
```

Here `workflow`, `dockerfile` and `ignore` contain source text. Set
`dockerfilePath` to the corresponding workspace path. The report's `inputs`
field records the selected sources and, when resolved, the expected path.

## What the result proves

Copyhop models Linux paths and selected, statically resolvable Actions inputs.
It assumes a regular file exists at the starting path and the selected steps run.
A **pass** means at least one direct `COPY` selects that version of the file.
Docker may skip the matching stage. The final image may omit the file.
Complex selectors and expressions can produce an unresolved result.
Linux is the tested host. Native macOS and Windows checks are pending.
A Windows or macOS workflow runner is outside the path model on every host.

- [Supported syntax, assumptions and upstream references](docs/semantics.md)
- [Real reports, alternatives and a reproducible Docker experiment](docs/research.md)
- [Contribute a failing workflow or extend a path rule](CONTRIBUTING.md)

## Tests

```sh
npm test             # Unit, integration and CLI tests
npm run test:glob    # Compare predictions with @actions/glob on Linux
npm run test:docker  # Compare predictions with five local BuildKit builds
npm run build && npm run test:release  # Check embedded licenses and package links
```

The optional Docker checks use generated fixtures and `FROM scratch`.
The normal CLI and browser app work without a Docker installation.

[MIT license](LICENSE) · Created by [João Rabuge](https://github.com/joaorabuge)
