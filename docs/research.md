# Why a successful download can still break Docker COPY

The [example workflow](../examples/git-context/release.yml) builds `dist/app.js`,
uploads `dist/` as `site`, then downloads `site` into `dist/` in a second job.
The [Dockerfile](../examples/git-context/Dockerfile) expects `dist/app.js`.
The names and paths agree. Where does the file disappear?

By default, [docker/build-push-action uses the Git reference](https://github.com/docker/build-push-action/tree/v6#git-context)
as its build context. The downloaded file exists only in the runner's workspace.
For this workflow, adding `context: .` under the build step's `with:` selects
the checked-out workspace, including the download. Review the files eligible
for that context before switching, especially if earlier steps create secrets.

## Reports from developers

These reports illustrate several causes of similar errors. Their frequency is unknown.

- A [participant in issue 691](https://github.com/docker/build-push-action/issues/691#issuecomment-1416494975)
  reported that switching to `context: .` fixed a missing file. The original reporter already used a path context.
- [Another participant](https://github.com/docker/build-push-action/issues/691#issuecomment-1331716266)
  traced the loss to a checkout that cleaned the workspace after download.
- In [issue 1390](https://github.com/docker/build-push-action/issues/1390#issuecomment-3197773797),
  the working recipe copied `artifact/dist` to `./dist` before building. The [Dockerfile](https://github.com/docker/build-push-action/issues/1390#issuecomment-3180846314) expected `dist/`.
- [Upload issue 614](https://github.com/actions/upload-artifact/issues/614) describes
  explicitly named hidden files skipped by default in v4.4.0. In that case the loss occurs before download.

## Reproduce the context difference locally

Start at the Copyhop repository root with Git and a BuildKit-enabled Docker CLI.
The three inspection commands are optional. The experiment uses a temporary
repository and writes both build outputs outside its working tree.

```sh
(
  set -eu
  tmp=$(mktemp -d)
  printf 'Experiment directory: %s\n' "$tmp"
  mkdir "$tmp/fixture"
  cp examples/git-context/release.yml examples/git-context/Dockerfile "$tmp/fixture/"
  cd "$tmp/fixture"
  git init -q
  git add -f release.yml Dockerfile
  git -c user.name=fixture -c user.email=fixture@example.invalid commit -qm fixture --no-gpg-sign

  # Stand in for the downloaded file, created after the commit.
  mkdir dist
  echo hello > dist/app.js

  # Optional inspections, if installed.
  if command -v actionlint >/dev/null; then actionlint release.yml; fi
  if command -v artifactline >/dev/null; then artifactline audit release.yml; fi
  if command -v dctx >/dev/null; then dctx explain . dist/app.js; fi

  # Expect Dockerfile line 2 to fail because /dist/app.js is absent.
  if git archive HEAD | docker build --network none --output type=local,dest=../snapshot - \
      >../snapshot.log 2>&1; then
    echo 'Unexpected success with the committed snapshot' >&2
    exit 1
  fi
  cat ../snapshot.log
  grep -q 'dist/app.js.*not found' ../snapshot.log

  docker build --network none --output type=local,dest=../local .
  cat ../local/app.js
)
```

### Observed results

| Check | Result |
| --- | --- |
| [actionlint 1.7.12](https://github.com/rhysd/actionlint) | Exit 0, no workflow diagnostics |
| [Artifactline 0.1.0](https://github.com/KanadeK/artifactline/tree/c8f85df07a3487e419dac7ec3a100990c8e2e288) | `FLOW compile -> image: site`, 0 errors, 0 warnings |
| [dctx 0.1.1](https://github.com/thisbejim/docker-context-viewer) | `dist/app.js` included in the local context, 6 bytes |
| Docker with the committed snapshot | `COPY` failed at line 2 with `"/dist/app.js": not found` |
| Docker with the working directory | Build succeeded. Exported `app.js` contained `hello` and a newline. |

The inspections cover workflow validity, artifact dependencies and local context
membership. Each result is consistent with the failed build. Copyhop connects
those checks by following one file into the context selected by the workflow.

## Scope of the evidence

These were real local Docker builds. The tar stream from `git archive HEAD`
simulated the committed file set for this fixture. It did not exercise a remote
Git fetch, a GitHub runner or the artifact service. The test isolates context
selection and cannot establish that an arbitrary workflow will succeed.

Other useful approaches include [dockerignore-audit](https://github.com/Dtoxic28/dockerignore-audit)
for local `COPY` and `ADD` sources and [WRKFLW](https://github.com/bahdotsh/wrkflw)
for local workflow execution. These comparisons use their published documentation.
Searches of GitHub, npm, PyPI and crates.io covered terms such as `artifact handoff`,
`artifact flow`, `download-artifact` and `dockerignore`. They cannot establish uniqueness.
