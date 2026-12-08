# Staithe verification map

This folder is the maintained source for verifying what a Staithe user can see and do. Read this index first, then use the feature file for each journey you drive.

## Journeys and their gates

A journey applies at a commit only when every gate path exists in that checkout. A gate ending in `/` means "any file under this folder". `vs.mjs journeys` and `vs.mjs drive all` read the table below, so a new gate or a new journey goes here and nowhere else. Each journey's driver is `drivers/<journey>.mjs`.

| Journey      | Surface | Gate                              | Feature file                     | What it proves                                                                             |
| ------------ | ------- | --------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------ |
| `cli`        | CLI     | `src/cli.ts`                      | [cli.md](./cli.md)               | `--version`, `--help`, and the unknown-command exit code                                   |
| `parity`     | CLI     | `scripts/parity.ts`               | [parity.md](./parity.md)         | Every adapter at the commit ingests into a fresh index, and a second ingest writes nothing |
| `map-check`  | CLI     | `src/map/resolve.ts`              | [map-check.md](./map-check.md)   | `map check` passes the skill's map and catches gaps and bad edges                          |
| `ingest`     | CLI     | `src/ingest.ts`                   | [ingest.md](./ingest.md)         | `staithe ingest` reads every source for one repo, and a second run writes nothing          |
| `api`        | API     | `src/server/routes.ts`            | [api.md](./api.md)               | Repos, change sets, detail, map, event stream, and the 400, 404, and 405 answers           |
| `map`        | UI      | `ui/map/`                         | [map.md](./map.md)               | The map home screen lights a PR's components and filters by component                      |
| `change-set` | UI      | `ui/change-set/ChangeSetView.tsx` | [change-set.md](./change-set.md) | A PR's drilldown matches the API, survives a reload, and leaves with Escape                |
| `history`    | UI      | `ui/history/`                     | [history.md](./history.md)       | One row per component, one mark per change set, and a mark opens its drilldown             |
| `repos`      | UI      | `ui/repos/`                       | [repos.md](./repos.md)           | The all-repos screen lists every repo and opens a repo's map                               |
| `live`       | UI      | `src/watch.ts`, `ui/live.ts`      | [live.md](./live.md)             | A commit and a new agent session reach an open page within 2 s, without a reload           |

Where each gate first lands in the stack, in landing order:

| Branch head                                                                       | New journeys                                                                            |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `pr-1-scaffold`                                                                   | `cli`                                                                                   |
| `pr-2-index`                                                                      | `parity` (no adapters yet, so it checks zero counts)                                    |
| `pr-3-git`, `pr-4-claude`, `pr-7-github`, `pr-6-codex`, `pr-5-t3`, `pr-worktrees` | none new. `parity` adds `--ingest <source>` for each `src/adapters/<source>.ts` present |
| `pr-8-map`                                                                        | `map-check`                                                                             |
| `pr-9-server`                                                                     | `ingest`, `api` (`/` answers "not built" because there is no `ui/` yet)                 |
| `pr-10-ui-map`                                                                    | `map`                                                                                   |
| `pr-14-live`                                                                      | `live` (without a drilldown, it checks that the page refetches)                         |
| `pr-fix-t3-diffs`                                                                 | none new                                                                                |
| `pr-11-ui-change-set`                                                             | `change-set`. `live` now checks the open drilldown                                      |
| `pr-12-ui-history`                                                                | `history`                                                                               |
| `pr-13-ui-repos`                                                                  | `repos`                                                                                 |
| `pr-codex-zst`, `pr-ui-cleanup`, `pr-verify-skills`                               | none new                                                                                |

## Baseline preconditions

- Node 24 or later, pnpm, git, and `gh` signed in. The `github` source reads PRs through `gh`.
- Google Chrome at `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`, or `VS_CHROME` set to another Chrome binary.
- Real agent history in `~/.claude`, `~/.t3`, and `~/.codex` that includes work in the staithe repo, so discovery finds it. Every journey targets staithe. The `live` journey uses its own sandbox and needs none of this.
- One run per verifier: `vs.mjs launch` makes a temp run dir with its own index, its own maps dir, and a server on a free port.

## Driving conventions

- Drive with `bin/vs.mjs drive <journey> --run <run>`. Each driver goes through the real user path: CLI commands as a user types them, HTTP requests to the running server, and clicks in headless Chrome.
- Prefer stable handles: route query strings (`?repo=`, `cs=`, `view=history`, `days=all`), ARIA labels (`System map`, `Change sets`, `History`, node labels `<label>, <layer>`), and the class names listed in each feature file.
- UI journeys use `days=all` so the page and the API cover the same window.
- Every check name is a fixed sentence. Data goes in the check's detail, which stays in local evidence.

## Proof and skip reporting

- A journey passes when every check passes. `vs.mjs report` prints the verdict to post.
- A skipped journey is reported as skipped with its missing gate. It is never reported as verified through another journey.
- When a precondition is missing (for example, no staithe PR with a linked session), the journey fails with that reason. Do not weaken the check to make it pass. Record the reason in the feature's Gotchas if it will recur.

## Feature entry contract

Each feature file starts with an H1 and one paragraph on what the user sees, then four H2s in this order: `Sub-features`, `How to get to it (user POV)`, `Driving it with vs.mjs`, and `Gotchas`.
