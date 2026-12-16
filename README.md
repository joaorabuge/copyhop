# Copyhop

**The download succeeded. Why does Docker say the file is missing?**

Trace one generated file through GitHub Actions and Docker `COPY`.
See where its path first goes wrong and try a suggested fix in memory.

**[Download the offline HTML · 0.1.1-rc.2](https://github.com/joaorabuge/copyhop/releases/download/v0.1.1-rc.2/copyhop-0.1.1-rc.2.html)** · [SHA-256 file](https://github.com/joaorabuge/copyhop/releases/download/v0.1.1-rc.2/copyhop-0.1.1-rc.2.html.sha256)

This preview is one self-contained file. No installation, npm, GitHub account
or server is required. Save the HTML, verify it below, then open it in your
browser. You can disconnect before opening it. Your workflows stay on your device.

**SHA-256 for `copyhop-0.1.1-rc.2.html`**

```text
1026e149a16339fa5987cbd52f8a3a2726b58f89d8707c7dc6a84214ea860ebe
```

<details>
<summary>How to verify the file</summary>

Save both files in the same folder and run this from that folder on Linux.

```sh
sha256sum --check copyhop-0.1.1-rc.2.html.sha256
```

On macOS, use `shasum -a 256 copyhop-0.1.1-rc.2.html`. In PowerShell, use
`Get-FileHash -Algorithm SHA256 copyhop-0.1.1-rc.2.html`. Compare all 64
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

By default, `docker/build-push-action` builds from a Git reference. That
snapshot cannot include this newly downloaded file. In this example the
repository was already checked out, so the proposed change is one line.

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

In the browser choose **Blank inputs**. Open or drop your workflow,
Dockerfile and effective ignore file onto the editor. Check the file names
and roles. Enter the file's path **before upload** and click **Trace file**.
Without an artifact transfer, use its location immediately before the build.
Opening files or pasting over an entire example removes other sample inputs.
A partial edit keeps the rest of the example. Save a copy before closing the tab.

## Build from source or use the CLI

Use Git, Node.js 20+ and npm. The first install
downloads packages from npm and needs development dependencies for the UI.
No global npm packages, Docker daemon or GitHub credentials are required.

```sh
git clone https://github.com/joaorabuge/copyhop.git
cd copyhop
npm ci --include=dev
npm run demo
npm run build
```

Look for **BLOCKED** followed by **PASS** in the terminal. Open
`dist/copyhop.html` for the interactive version. The CLI and standalone
page work offline after setup. Initial download time varies.

In a source checkout, try this command after installation.

```sh
node bin/copyhop.js dist/app.js --workflow examples/git-context/release.yml --dockerfile examples/git-context/Dockerfile --replay --json
```

For another project, change into its build context root. Invoke the CLI
from the checkout by path, replacing the example paths below with yours.
The file being traced always uses forward slashes relative to the runner
workspace. CLI input files use your host's paths.

```sh
node /path/to/copyhop/bin/copyhop.js dist/app.js --workflow release.yml --job image --artifact site
```

Use `--workflow -` to read YAML from standard input. Supply the actual
`--dockerfile PATH` used by the build. It defaults to `Dockerfile`.
Unless given `--ignore PATH`, the CLI looks for `<Dockerfile>.dockerignore`
and then `.dockerignore` in the current directory. Use regular files for
automatic selection and explicitly name only trusted symlinks.

Copyhop reads the configuration as UTF-8 text. It never opens the generated
path to find its contents. Analysis runs locally without executing input,
contacting GitHub or starting Docker. Copied reports include file names and
paths. Review them before sharing. The **GitHub** link opens an external site.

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

const input = { file: 'dist/app.js', workflow, dockerfile, ignore }
const result = trace(input)
if (result.fix) {
  const changed = applyFix(workflow, result.fix)
  console.log(trace({ ...input, workflow: changed }).status)
}
```

Here `workflow`, `dockerfile` and `ignore` are strings containing source text.
The engine uses one runtime dependency, the YAML parser.

## What the result proves

Copyhop models Linux paths and selected, statically resolvable Actions inputs.
It assumes a regular file exists at the starting path and the selected steps run.
A **pass** means at least one direct `COPY` selects that version of the file.
Later stages, shell commands and the final image are outside this model.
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
