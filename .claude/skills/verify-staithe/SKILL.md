---

name: verify-staithe
description: Launch Staithe (the local app that indexes agent sessions and maps PRs onto a repo's system map) in isolation and prove its CLI, JSON API, and web UI work the way a user drives them, at any commit in the plan stack. Use to verify a Staithe PR, re-run a verdict at a PR head you did not write, or check that a change works in the real app.
---

# Verify Staithe

This skill drives the real app from a temp run dir and saves evidence outside git. One script does everything: `bin/vs.mjs`. Below, `VS` means the absolute path to `bin/vs.mjs` in this folder, and `APP` means the checkout under test.

Staithe has three things a user touches.

- The CLI: `node src/cli.ts ...` and `pnpm parity`.
- The JSON API that `staithe serve` puts on localhost.
- The web UI on the same server: the map, the change-set drilldown, the history tab, the all-repos screen, and live refresh over Server-Sent Events.

## 1. Get the checkout and this skill

Verify each PR at its own head, in a detached worktree outside the user's repos:

```sh
git worktree add --detach "$SCRATCH/pr-3" pr-3-git
```

Use `--detach`. A new branch writes a ref into the user's repo. A second branch at the same tip as another also trips a known app bug (see Known issues).

This skill exists only at the top of the stack. When `APP` lacks `.claude/skills/verify-staithe/`, extract it from the ref that has it (`wip-verify-staithe` until it merges into the stack) and pass `--app`:

```sh
mkdir "$SCRATCH/skill" && git -C "$APP" archive wip-verify-staithe .claude/skills/verify-staithe | tar -x -C "$SCRATCH/skill"
VS="$SCRATCH/skill/.claude/skills/verify-staithe/bin/vs.mjs"
```

Every command takes `--app <dir>`. It defaults to the git checkout that holds the current directory.

## 2. Pick the journeys that apply

```sh
$VS journeys --app "$APP"
```

Each journey has gate paths, listed in [features/README.md](features/README.md). A journey applies only when every gate exists in `APP`. At `pr-3-git` that leaves `cli` and `parity`. Everything else skips with the missing path. `drive all` follows the same table, so a verifier never has to choose by hand. Edit the table to add a journey or move a gate.

## 3. Launch

```sh
$VS launch --app "$APP"
```

Launch prints `RUN=<dir>`. Keep that path, because every later command takes `--run <dir>`. Launch does the following:

- It creates `<run>/state/` and `<run>/evidence/` under the system temp dir, outside every repo.
- It runs `pnpm install --frozen-lockfile` if `APP` has a `package.json` but no `node_modules`, and `pnpm ui:build` if `APP` has `ui/`. The build writes `APP/ui/dist`, which git ignores.
- It copies [staithe.map.yaml](staithe.map.yaml) to `<run>/state/maps/staithe.yaml`. No journey writes `staithe.map.yaml` into a repo or runs `map infer`, which calls a paid model.
- When `APP` has `src/server/routes.ts`, it starts `node src/cli.ts serve --port 0 --index <run>/state/index.sqlite --maps <run>/state/maps` in its own process group. Then it waits for `Serving N repos at <url>` in `<run>/evidence/server-main.log` and calls `/api/repos`.

Ready means `/api/repos` answers 200. Launch prints `URL=<url>` and exits 0. It exits 1 with `NOT USABLE: ...` when the server is up but `/api/repos` fails. The run stays up, because the CLI journeys and the sandboxed `live` journey can still run. A cold start ingests every discovered repo and takes about 5 to 8 s. Most of that is GitHub calls through `gh`.

## 4. Doctor

```sh
$VS doctor --run "$RUN"
```

The doctor is read-only. It checks that the checkout is still at the launched commit, that the index and maps are in the run dir, that the server is the process this run started, that the port is held by that process, that `/api/repos` answers 200 with staithe on the run's map, and that the UI is served. Run it first, and again whenever a journey fails in a way you did not expect.

## 5. Drive

```sh
$VS drive all --run "$RUN"            # every journey that applies
$VS drive map change-set --run "$RUN" # named journeys
```

Each journey is `drivers/<journey>.mjs` and has a feature file in `features/`. That file names the user path, the selectors, and the end state it proves. The CLI drivers run the commands a user types. The API driver calls the server. The UI drivers drive headless Chrome through `playwright-core` 1.65.0. On first use it installs once into `~/.cache/verify-staithe/`, never into `APP`. Set `VS_CHROME` to use a Chrome other than `/Applications/Google Chrome.app`. A driver prints `PASS` or `FAIL` per check and exits 1 if any check fails.

## 6. Evidence and the proof standard

Evidence lands in `<run>/evidence/`:

- `<journey>/result.json` holds every check, its detail, and the metrics (counts and timings).
- `<journey>/*.txt` holds the CLI transcripts: command, cwd, exit code, timing, stdout, and stderr.
- `<journey>/*.json` holds the API response bodies.
- `<journey>/*.png` and `*.aria.txt` hold screenshots and ARIA snapshots, taken after the action they prove.
- `server-*.log` holds the server output, including each source's ingest timing.

A journey proves a claim only if it does all of these:

- It goes through the user's path: CLI commands, HTTP requests, and clicks. It never calls internal functions or test-only routes.
- It records the action and the state that results, and it cross-checks what the UI shows against the API. For example, the lit nodes must equal the PR's components.
- It checks side effects. A second ingest writes nothing, the index is the run's temp file, and the page never reloaded.

A skipped journey counts as skipped. It is never verified through another journey. If a precondition is missing, the journey fails with the reason. Never weaken a check to get a pass.

### Privacy rules

The repo is public, and the data is the user's real history. One discovered repo is private.

- Evidence stays in the run dir. Never commit it, and never upload screenshots, ARIA snapshots, transcripts, API bodies, or server logs. They contain prompt text and the names and paths of every repo on the machine.
- A verdict posted to GitHub holds only journey names, check names, pass or fail, counts, timings, the commit, and the local evidence path. `$VS report --run "$RUN"` prints exactly that and nothing else. Post its output as it is. Do not add prompt text, PR titles from other repos, or any repo name other than staithe.
- When you add a check, keep data out of its name and put it in the detail. Details never reach the report.

## 7. Cleanup

```sh
$VS cleanup --run "$RUN"
```

Cleanup stops each process recorded in `<run>/state/run.json`. It checks first that the pid's command line still holds that run's index path, so it never kills by name or kills another verifier's server. Then it deletes `<run>/state/` and prints the path and file count of `<run>/evidence/`, which it keeps. Run cleanup after every run, failed ones included. Remove your worktree with `git worktree remove "$SCRATCH/pr-3"`.

## Isolation

Each run has its own free port (`--port 0`), index, maps dir, browser, and sandbox, so verifiers can run in parallel. The only writes into `APP` are the git-ignored `node_modules/` and `ui/dist/`. Nothing writes to `~/.staithe`, to any other repo's files or refs, or to `~/.claude`, `~/.t3`, or `~/.codex`. The `live` journey must change history to prove live refresh, so it starts its own `serve` with `HOME` pointing at a sandbox in the run dir. See [features/live.md](features/live.md).

## Known issues

- Up to `pr-verify-skills` (`dd84b1d`), `/api/repos` and `/api/repos/staithe/change-sets` answer 500 (`a change set needs at least one timestamp`) whenever two local branches in the staithe repo have the same commits that are in no PR. This happens, for example, when someone runs `git switch -c` at a WIP branch's tip. In `src/query/change-sets.ts`, the branch that loses the tie keeps an empty commit set, and with no sessions it has no timestamp. The failure depends on the user's refs at the moment, not on the commit under test, so it can come and go between runs. While it holds, the doctor fails `/api/repos answers 200`, and the `api`, `map`, `change-set`, `history`, and `repos` journeys fail at every head from `pr-9-server` up. Those failures are correct. Report the bug, and list the branches that share a tip (`git for-each-ref --format='%(objectname:short) %(refname:short)' refs/heads`). Do not delete or move the user's branches to get a pass.

## Helpers

| Command                                   | What it does                                                                                        |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `$VS journeys [--app <dir>]`              | Lists each journey as `run` or `skip` with the missing gate                                         |
| `$VS launch [--app <dir>]`                | Creates a run, installs deps, builds the UI, and starts `serve`. Prints `RUN=`, `HEAD=`, and `URL=` |
| `$VS doctor --run <dir>`                  | Read-only health check. Exits 1 if any check fails                                                  |
| `$VS drive <journey...\|all> --run <dir>` | Drives journeys and writes evidence                                                                 |
| `$VS report --run <dir>`                  | Prints the verdict to post (Markdown table, metrics, and the evidence path)                         |
| `$VS cleanup --run <dir>`                 | Stops this run's processes and deletes its state. Evidence stays                                    |

To keep the map honest as the app changes, run `/pstack:maintain-verification-skill`.
