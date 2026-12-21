# Copyhop

**The download succeeded. Why does Docker say the file is missing?**

Give Copyhop one generated path, a GitHub Actions workflow and a Dockerfile.
It follows that file from the runner into the artifact, back out into a different
job, through the build context and up to `COPY`. Click the first broken step
to see the source line. Replay a proposed fix before spending another CI run.

[Copyhop 0.1.1 release](https://github.com/joaorabuge/copyhop/releases/tag/v0.1.1)

![Copyhop finds the Git context at line 22 while tracing dist/app.js](docs/trace.png)

## Try a failure in 30 seconds

**[Try Copyhop live in your browser →](https://joaorabuge.github.io/copyhop/)** No download, installation or account required. The demo opens on a broken build-context example: click **Replay fix**, then **Undo**. Workflow inputs stay in your browser.

Prefer an offline copy? [Download the starter ZIP](https://github.com/joaorabuge/copyhop/releases/download/v0.1.1/copyhop-0.1.1-starter.zip), extract it and open `START-HERE.html`. The app and example are included. Or [download just the standalone HTML](https://github.com/joaorabuge/copyhop/releases/download/v0.1.1/copyhop-0.1.1.html) ([SHA-256 checksum](https://github.com/joaorabuge/copyhop/releases/download/v0.1.1/copyhop-0.1.1.html.sha256)). Open it in your browser and choose **Replay fix**. Try **Two blockers** next: the first change reveals a second, independent path mismatch. No installation, account, or network connection is required once downloaded.

[Try one pilot case and leave written feedback](https://github.com/joaorabuge/copyhop/issues/1). A GitHub account is needed only to comment.

**Optional: build from source.** From a source checkout, use Node.js 20 or newer.

```sh
npm ci
npm run demo
npm run build
# Open dist/copyhop.html in a browser.
```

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

In the browser, open or drop your YAML, Dockerfile and applicable ignore file
onto the editor. Enter the file's path **before upload**. Without an artifact
transfer, use its location immediately before the build. Click **Trace file**.
The editor keeps all inputs in the current tab. Save a copy if you want to keep edits.

For the CLI, run `npm link` from the source checkout after `npm ci`, or invoke
`node /path/to/copyhop/bin/copyhop.js` directly. Run from your build context root.

```sh
copyhop dist/app.js --workflow .github/workflows/release.yml
copyhop dist/app.js --workflow release.yml --job image --artifact site --replay
copyhop dist/app.js --workflow - --dockerfile docker/release.Dockerfile --json < release.yml
```

Use `--ignore PATH` for an explicit ignore file. Otherwise the CLI checks
`<Dockerfile>.dockerignore` first and then `.dockerignore` in the current directory.
Supply the actual Dockerfile used by your workflow. It defaults to `Dockerfile`.

| Exit | Meaning |
| --- | --- |
| 0 | This version of the file reaches a direct COPY under the stated assumptions. |
| 1 | A modeled step blocks this route. |
| 2 | Evidence is insufficient or input could not be read. |

`--json` returns the trace. `--replay` tries one suggested change and uses the
new result for the exit code. Combining them returns `{before, after}`. The
`after` field is null when no edit is available. For CI checks on what is
actually committed, omit `--replay`. Review paths and names before sharing reports.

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

- [Supported syntax, assumptions and upstream references](docs/semantics.md)
- [Real reports, alternatives and a reproducible Docker experiment](docs/research.md)
- [Contribute a failing workflow or extend a path rule](CONTRIBUTING.md)

## Tests

```sh
npm test             # Unit, integration and CLI tests
npm run test:glob    # Compare predictions with @actions/glob on Linux
npm run test:docker  # Compare predictions with four local BuildKit builds
npm run build && npm run test:release  # Check embedded licenses and package links
```

The optional Docker checks use generated fixtures and `FROM scratch`.
The normal CLI and browser app work without a Docker installation.

[MIT license](LICENSE) · Created by [João Rabuge](https://github.com/joaorabuge)

**SHA-256 for the standalone HTML**

```text
de5ddd09dc7fb2fa033ba6a8076142c676656e142dc0cc3fba51ee95d4e49e45
```
