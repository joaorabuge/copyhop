# What Copyhop follows

A path identifies one generated file version. A tracked file with the same name
can satisfy Docker while delivering stale contents. Copyhop treats losing the
generated version as a blocked route even if that build succeeds.

## Which inputs are active

Supply snapshots of the workflow, Dockerfile and effective ignore rules.
Copyhop checks paths against the selected build. It never follows a path
from YAML to open a file. You supply the corresponding contents. A matching
path alone cannot establish that two snapshots came from the same commit.

For a build with `context: ./app`, run the CLI from `app/`. Enter paths in
the browser relative to the runner workspace, using forward slashes.

| Workflow Dockerfile selection | Browser or API path | CLI from `app/` |
| --- | --- | --- |
| Default | `app/Dockerfile` | Omit `--dockerfile` |
| `file: Dockerfile` | `Dockerfile` | `--dockerfile ../Dockerfile` |
| `file: docker/prod.Dockerfile` | `docker/prod.Dockerfile` | `--dockerfile ../docker/prod.Dockerfile` |

The default Dockerfile lives in the context. A literal `with.file` starts
at the workspace root. An unresolved selector, inline Dockerfile or path
mismatch stops the trace at **Build context** without suggesting a repair.
The API accepts `dockerfilePath`. Omitting it assumes the default snapshot
only when the workflow omits `file`. Explicit `null` means unconfirmed.

In the browser, check the origin shown for each input. A partial edit keeps
the other inputs. Replacing a supplied workflow resets job and artifact
options and puts earlier Dockerfile and ignore inputs on hold. Reopen or
clear them and check the reused generated path. **New trace** clears all
inputs and options. Confirm the full path for pasted or nested Dockerfiles.
A paste that leaves only whitespace outside the selection replaces the
whole input. When no ignore file is supplied, the browser report labels
the absence of rules as an assumption. An explicitly supplied empty
ignore file counts as an input.

## Inputs and stage boundaries

1. **Workspace.** Supply the relative POSIX path of a regular file that exists
   at upload time. A local trace starts just before the build. Paths outside the
   workspace and shell expansions are unsupported. The engine never reads the
   traced file.
2. **Upload.** For `actions/upload-artifact@v4` through v7, the archive root is
   the common ancestor of positive search roots. A lone literal file loses its
   parent path. Directory roots, line-separated patterns, exclusions, `*`,
   `?` and `**` are modeled. A directory match includes descendants. Hidden
   entries are skipped by default starting with v4.4.0, including floating v4.
   Traversal starts at each effective search root. A literal file inside a hidden
   directory need not visit that ancestor.
3. **Download.** Select one upload and one download before the build. Cross-job
   transfers require a transitive `needs` dependency. A named download extracts
   into the given directory, defaulting to the workspace. An unnamed v4 download
   adds an artifact-name directory unless merging. In v5 through v8 the matching
   artifact count can change that path. Without a known count, Copyhop reports
   uncertainty where the count matters. Explicit `--artifact` selects which
   artifact to trace and leaves the action's actual download settings intact.
   A literal download `name` takes precedence over `pattern`. An unsupported
   selector, such as a pattern alone or artifact IDs, leaves the upload
   unchecked and marks **Download** unresolved at the selector line.
4. **Build context.** A checkout after a download can clear its destination.
   A matching unconditional checkout with default cleaning is treated as a loss.
   With conditional or uncertain cleanup the trace stops unresolved. A default
   Git context sees the commit. A literal local context such as `./app` restricts
   subsequent paths to that directory. The workflow picker targets
   `docker/build-push-action@v2` through v7. Specify a job when several jobs build.
5. **Ignore rules.** Supply the effective context-relative rules. A Dockerfile-specific
   ignore file replaces the context's default file, including when empty.
   The last matching rule determines inclusion, accounting for parent directories,
   `!` exceptions and recursive `**` segments.
6. **COPY.** Sources are relative to the build context root. Shell and JSON forms,
   multiple sources, ordinary directory copies, continuations and common flags
   are supported. `COPY --from` does not read the default build context.
   A direct match in any stage is sufficient for a pass. Docker can skip an
   unused stage or omit the file from the final image.

## Confidence and limits

- The host and the modeled runner are separate. A missing `runs-on` in a
  reduced example assumes Linux. For explicit runners the selected upload and
  build need a Linux or Ubuntu label. Windows, macOS, dynamic and unrecognized
  labels give an unresolved result. Keep workflow keys such as `with` lowercase.
- A missing or cyclic prerequisite of the build stops the trace. A literal
  `if: false` on a prerequisite makes the downstream result uncertain, including
  when a status function might let a downstream job run. Inside expression
  delimiters the parser also recognizes null, decimal zero and the empty string.
  See [job dependencies](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idneeds)
  and [expression literals](https://docs.github.com/en/actions/reference/workflows-and-actions/expressions#literals).
- Assume the selected jobs and steps run successfully, the named artifact is
  still available at download time, and no unmodeled step moves, deletes or
  overwrites the file. Copyhop cannot verify artifact retention. Literal false
  conditions on traced actions stop the trace. General expressions are never
  evaluated. The engine does not model Windows, symlinks, collisions, permissions,
  container mounts, caches, shell scripts, `ADD`, target selection or final layers.
- Reusable workflows and custom actions are opaque. An unrelated download
  can make a local trace ambiguous. Isolate the relevant route in a small fixture.
  Remote runs, non-archive modes, SHA action references and dynamic paths may
  be unresolved. Keep pins intact. An artifact transfer across a job matrix
  is only traced if each involved matrix has exactly one literal scalar value
  per axis, no include/exclude rules, and no matrix expressions in the route
  inputs or conditions. A Docker platforms label alone does not affect the
  path model; platform-dependent COPY paths remain unresolved.
  Copyhop makes no network lookup and ignores version comments beside a pin.
  It models checkout cleanup for v2 through v6. An unrecognized checkout
  after a download that could affect its path leaves that step unresolved.
  An earlier unknown checkout cannot justify switching the build context.
  A direct COPY can still be resolved if it is independent of that action.
- Complex glob classes, escapes, quoted shell paths, heredocs and combinations
  such as `--parents` with path pivots may be unresolved. A build context of
  `-` requires external input. Ignore-file BOMs use Docker's first-line handling.
  Upload patterns support selected single-character bracket escapes such as
  `[[]` and `[1]`. Broader classes can be unresolved. Invalid YAML, anchors,
  aliases and merges are rejected. Copyhop does not validate the entire workflow.
- Inputs are limited to 262,144 UTF-16 code units per document, 1 MiB per file
  on CLI reads and browser file imports, and 1,024 UTF-16 code units per
  workspace path. Use UTF-8 without NUL bytes. Matching has additional
  complexity limits. Supply a smaller reproducer when needed.
- Eligible repairs are small edits to a block-style YAML mapping. A default Git
  context can switch to a checked-out workspace. A named download can change
  destination if an explicit COPY source uniquely identifies the missing prefix.
  Review the effect on all other files and any secrets. Line numbers in a repair
  refer to the unchanged input text. After each edit, run the entire trace again.

## Primary references

- [Upload root selection](https://github.com/actions/upload-artifact/blob/cf430e030ddbb5b0abf93d22962f4752f3646cd9/src/shared/search.ts#L125-L157)
  and [actions/glob search paths](https://github.com/actions/toolkit/blob/01538f29fbbf970ef8b044790b8c4f5139406db2/packages/glob/src/internal-pattern-helper.ts#L11-L74)
- [Download v4 extraction](https://github.com/actions/download-artifact/blob/d3f86a106a0bac45b974a628896c90dbdf5c8093/src/download-artifact.ts#L171-L181)
  and [newer extraction logic](https://github.com/actions/download-artifact/blob/634f93cb2916e3fdff6788551b99b062d0335ce0/src/download-artifact.ts#L171-L183)
- [Checkout cleanup](https://github.com/actions/checkout/blob/main/src/git-directory-helper.ts)
  and [Docker's Git context](https://github.com/docker/build-push-action#git-context)
- [Ignore files](https://docs.docker.com/build/concepts/context/#dockerignore-files)
  and [Dockerfile COPY](https://docs.docker.com/reference/dockerfile/#copy)
