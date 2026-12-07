# Staithe v1 build plan

This plan builds the design in [`docs/design/architecture-sketch.md`](design/architecture-sketch.md). Staithe v1 is one local process that reads agent history from t3code, Claude Code, and Codex for many repos. It reads PRs and issues from GitHub and commits from git. The UI shows which PRs touched which parts of an agent-inferred system map, and opens a PR to show its sessions, prompts, and diffs. The web UI runs on localhost.

## Status

The plan's PRs are open on GitHub as one stack, each based on the one before. GitHub numbers differ from plan numbers because the design docs took #1, and PRs 3 to 8 landed in the order they finished.

| Plan PR                      | GitHub                                            | Branch                | State |
| ---------------------------- | ------------------------------------------------- | --------------------- | ----- |
| Design docs                  | [#1](https://github.com/MMaahir/staithe/pull/1)   | `design`              | open  |
| 1                            | [#2](https://github.com/MMaahir/staithe/pull/2)   | `pr-1-scaffold`       | open  |
| 2                            | [#3](https://github.com/MMaahir/staithe/pull/3)   | `pr-2-index`          | open  |
| 3                            | [#4](https://github.com/MMaahir/staithe/pull/4)   | `pr-3-git`            | open  |
| 4                            | [#5](https://github.com/MMaahir/staithe/pull/5)   | `pr-4-claude`         | open  |
| 7                            | [#6](https://github.com/MMaahir/staithe/pull/6)   | `pr-7-github`         | open  |
| 8                            | [#7](https://github.com/MMaahir/staithe/pull/7)   | `pr-8-map`            | open  |
| 6                            | [#8](https://github.com/MMaahir/staithe/pull/8)   | `pr-6-codex`          | open  |
| 5                            | [#9](https://github.com/MMaahir/staithe/pull/9)   | `pr-5-t3`             | open  |
| Worktree sessions (added)    | [#10](https://github.com/MMaahir/staithe/pull/10) | `pr-worktrees`        | open  |
| 9                            | [#11](https://github.com/MMaahir/staithe/pull/11) | `pr-9-server`         | open  |
| 10                           | [#12](https://github.com/MMaahir/staithe/pull/12) | `pr-10-ui-map`        | open  |
| 14                           | [#13](https://github.com/MMaahir/staithe/pull/13) | `pr-14-live`          | open  |
| t3code diff fix (added)      | [#14](https://github.com/MMaahir/staithe/pull/14) | `pr-fix-t3-diffs`     | open  |
| 11                           | [#15](https://github.com/MMaahir/staithe/pull/15) | `pr-11-ui-change-set` | open  |
| 12                           | [#16](https://github.com/MMaahir/staithe/pull/16) | `pr-12-ui-history`    | open  |
| 13                           | [#17](https://github.com/MMaahir/staithe/pull/17) | `pr-13-ui-repos`      | open  |
| Codex archives (added)       | [#18](https://github.com/MMaahir/staithe/pull/18) | `pr-codex-zst`        | open  |
| inferCommand cleanup (added) | [#19](https://github.com/MMaahir/staithe/pull/19) | `pr-ui-cleanup`       | open  |

Every plan PR is open. The UI PRs (#12, #15, #16, #17) wait for review before merge. To work on the stack, check out the top branch and run `pnpm install && pnpm check`. Stack each new branch on the previous one. Live checks pass `--index <temp file>` and `--maps <temp dir>` so nothing is written into user repos. Screenshots stay out of git because they show real prompts.

## PRs in landing order

| PR  | Change                                               | Depends on | Review gate |
| --- | ---------------------------------------------------- | ---------- | ----------- |
| 1   | Scaffold: TypeScript, tests, lint, CI                | none       | no          |
| 2   | Event types and the SQLite index                     | 1          | no          |
| 3   | git adapter                                          | 2          | no          |
| 4   | Claude Code adapter                                  | 2          | no          |
| 5   | t3code adapter and session merging                   | 2, 4       | no          |
| 6   | Codex adapter                                        | 2          | no          |
| 7   | GitHub adapter: PRs and issues                       | 2          | no          |
| 8   | System map: file format, resolver, inference command | 2          | no          |
| 9   | Repo discovery, change sets, server, and API         | 3 to 8     | no          |
| 10  | UI: map home screen with PRs                         | 9          | yes         |
| 11  | UI: PR drilldown                                     | 10         | yes         |
| 12  | UI: history tab                                      | 10         | yes         |
| 13  | All-repos screen                                     | 10         | yes         |
| 14  | Live refresh when sources change                     | 9          | no          |

PRs 3, 4, 6, 7, and 8 depend only on PR 2, so they can run in parallel, each in its own worktree. PR 5 waits for PR 4 because it merges t3code sessions with Claude Code sessions. PRs 11, 12, and 13 are independent of each other once PR 10 lands.

Each PR touches only the files listed in its section. The exceptions are `src/cli.ts` and `src/server/routes.ts`, which a PR extends by adding one entry.

## How verification works

Tests use the Node test runner (`node --test`) and small fixture files that copy the real record shapes from each source. The fixtures contain made-up content. Real transcripts stay out of the repo because they hold private prompts.

Live checks run against the real local history for `~/Developer/wardian`. The baseline numbers come from the prototype in `prototypes/overview/` and live in `scripts/baseline/wardian.json`. `pnpm parity <repo>` prints the index counts next to that baseline, so each adapter PR shows its numbers beside the prototype's.

The perf baseline was measured once, on wardian, with the prototype. A full ingest of t3code, Claude Code, Codex, and git took 1.3 s.

---

## PR 1: scaffold

- [ ] Depends on: nothing.
- [ ] Files: `package.json`, `pnpm-lock.yaml`, `tsconfig.json`, `biome.json`, `.github/workflows/ci.yml`, `.gitignore`, `src/cli.ts`, `src/cli.test.ts`.
- [ ] Change: a pnpm TypeScript project that Node 24 or later runs directly, with no build step. Strict types, Biome for lint and format, `node --test` for tests, and a CI job that runs all three.
- [ ] Result: `pnpm staithe --version` prints a version.
- [ ] Unit: `pnpm test` passes with a test that runs the CLI.
- [ ] Live: `pnpm check` (types, lint, tests) passes locally. CI runs when the repo gets a GitHub remote.
- [ ] Perf: none.

## PR 2: event types and the SQLite index

- [ ] Depends on: PR 1.
- [ ] Files: `src/domain/events.ts`, `src/domain/events.test.ts`, `src/index/store.ts`, `src/index/migrations.ts`, `src/index/transaction.ts`, `src/index/store.test.ts`, `src/index/migrations.test.ts`, `src/adapters/adapter.ts`, `test/examples.ts`, `scripts/parity.ts`, `scripts/baseline/wardian.json`.
- [ ] Change: one schema for every event an adapter emits: session, prompt, edit, commit, pull request, and issue. Each event carries its repo and a `(source, nativeId)` key. A `node:sqlite` store at `~/.staithe/index.sqlite` with numbered migrations and a per-source cursor. Rows read back from disk are parsed against the schema.
- [ ] Result: adapters have one place to write, and writing the same events twice changes nothing.
- [ ] Unit: writing a batch twice reports the second write as unchanged and leaves identical rows. A changed event, such as a PR going from open to merged, updates in place. A row with an unknown kind fails to read with a message that names the row. Reopening a store at the latest migration runs no migration.
- [ ] Live: `pnpm parity ~/Developer/wardian` runs against a fresh index and prints zero counts beside the baseline.
- [ ] Perf: writing 10,000 events takes under 1 s.

## PR 3: git adapter

- [ ] Depends on: PR 2.
- [ ] Files: `src/adapters/git.ts`, `src/adapters/git.test.ts`.
- [ ] Change: reads commits from branches, remotes, and tags, with their parents and changed paths. Leaves out `refs/t3/*`.
- [ ] Result: commits are in the index for any repo.
- [ ] Unit: a repo built in the test, with one commit under `refs/t3/`, gives the right commit count and leaves that commit out.
- [ ] Live: on wardian, `pnpm parity` reports at least the prototype's 95 commits and 74 changed paths. Any difference matches new commits in `git log --branches --remotes --tags`.
- [ ] Perf: under 500 ms on wardian. The prototype took 116 ms.

## PR 4: Claude Code adapter

- [ ] Depends on: PR 2.
- [ ] Files: `src/adapters/claude.ts`, `src/adapters/claude.test.ts`, `test/fixtures/claude/`.
- [ ] Change: reads `~/.claude/projects/<slug>/*.jsonl`. Emits sessions with their `gitBranch`, real user prompts (skipping command wrappers, meta lines, and tool results), and `Edit`, `Write`, `MultiEdit`, and `NotebookEdit` calls as edits. Edits outside the repo are classified as plan, memory, scratch, or other.
- [ ] Result: Claude Code history is in the index.
- [ ] Unit: the fixture gives the expected prompts, edits, branches, and outside-edit roles. A malformed line is skipped and counted, and does not stop the read.
- [ ] Live: on wardian, prompt and edit counts are no lower than the prototype's 443 prompts and 231 edits.
- [ ] Perf: under 1 s on wardian (103 MB). The prototype took 448 ms.

## PR 5: t3code adapter and session merging

- [ ] Depends on: PRs 2 and 4.
- [ ] Files: `src/adapters/t3.ts`, `src/adapters/t3.test.ts`, `test/fixtures/t3/`, `src/index/aliases.ts`, a new migration in `src/index/migrations.ts`.
- [ ] Change: reads `~/.t3/userdata/statev2.sqlite` read-only. Emits threads with their branch and linked PRs, prompts from message payload text, and `file_change` items. Maps worktree paths under `~/.t3/worktrees/` back to the repo. Merges a t3code thread with its Claude Code session when they share tool call ids. Fails with a clear message when the expected tables are missing, so the next t3code schema change is caught at once.
- [ ] Result: one session per real conversation.
- [ ] Unit: a fixture database plus a Claude fixture that share one tool id give one merged session and one edit.
- [ ] Live: on wardian, the session count falls below the prototype's 367. The 121 shared edits each appear once. Every t3code prompt has text.
- [ ] Perf: under 1 s on wardian. The prototype took 285 ms.

## PR 6: Codex adapter

- [ ] Depends on: PR 2.
- [ ] Files: `src/adapters/codex.ts`, `src/adapters/codex.test.ts`, `test/fixtures/codex/`.
- [ ] Change: reads `~/.codex/sessions/**/*.jsonl`, matched to a repo by `session_meta` `cwd`. Emits sessions and prompts, skipping injected `AGENTS.md` and environment messages. Emits edits from `apply_patch` file headers where they exist.
- [ ] Result: Codex history is in the index.
- [ ] Unit: fixtures for both a current session with `exec` and an older session with `apply_patch`.
- [ ] Live: on wardian, 24 sessions and 29 prompts or more. Report how many Codex edits the adapter finds across all repos. The prototype found 0 on wardian, so this check finds out whether older sessions have any.
- [ ] Perf: under 500 ms for all 47 local session files.

## PR 7: GitHub adapter

- [ ] Depends on: PR 2.
- [ ] Files: `src/adapters/github.ts`, `src/adapters/github.test.ts`, `test/fixtures/github/`.
- [ ] Change: reads PRs (number, title, state, head and base branch, commits, changed paths, and the issues each PR closes) and issues through the `gh` CLI, which handles login. Reads only what changed since the stored cursor.
- [ ] Result: PRs and issues are in the index, so later PRs can link sessions and commits to them.
- [ ] Unit: parsing recorded `gh` JSON output. Tests never call `gh`.
- [ ] Live: on wardian, every merged PR in `gh pr list --state merged` is in the index with its changed paths. A repo with no GitHub remote is skipped with one line of output.
- [ ] Perf: a second run with nothing new on GitHub takes under 2 s.

## PR 8: system map

- [ ] Depends on: PR 2.
- [ ] Files: `src/map/schema.ts`, `src/map/resolve.ts`, `src/map/resolve.test.ts`, `src/map/infer.ts`, `src/map/prompt.md`.
- [ ] Change: parses and validates `staithe.map.yaml`. Resolves a path to a component id when a view loads. Lists unmapped tracked files. `staithe map infer <repo>` runs `claude -p --no-session-persistence` with read-only tools and the previous map, if there is one, and writes the file.
- [ ] Result: every repo can get a map, and refreshing a map keeps the names you already know.
- [ ] Unit: glob cases (`**`, `*`, `{a,b}`), a path that two components claim is an error, and an edge that names an unknown component is an error.
- [ ] Live: infer maps for wardian, sow, alternative-tab, and one private repo. Each has 0 unmatched tracked files. A second run seeded with the first map keeps at least 90% of files on the same component id. Neither run adds a session to `~/.claude/projects`.
- [ ] Perf: inference under 60 s per repo. The test took 16 to 31 s.

## PR 9: repo discovery, change sets, server, and API

- [ ] Depends on: PRs 3 to 8.
- [ ] Files: `src/discover.ts`, `src/query/change-sets.ts`, `src/query/change-sets.test.ts`, `src/server/server.ts`, `src/server/routes.ts`.
- [ ] Change: finds repos from t3code projects, Claude Code project folders, and Codex `cwd` values, and keeps only git repos on disk. Builds change sets: a PR, a branch with no PR, or direct commits to the default branch. Each change set gets its components (from its paths and the map) and its sessions (from matching branch names and t3code's linked PRs). `pnpm staithe` ingests and serves JSON on localhost at `/api/repos`, `/api/repos/:id/change-sets?from&to`, and `/api/change-sets/:id`.
- [ ] Result: one command shows every repo, its PRs, the components each PR touched, and the sessions behind each PR.
- [ ] Unit: over fixtures, a PR's components come from its changed paths. A session on the PR's head branch links to that PR. A session on the default branch links to the direct commits made during it. Unmapped paths are listed on their own.
- [ ] Live: `curl localhost:<port>/api/repos` lists wardian, sow, alternative-tab, and one private repo. On wardian, the PR for issues 43 and 44 lists the network-isolation and test components and the t3code session titled "Implement Issues 43 and 44".
- [ ] Perf: cold start with a full ingest of every discovered repo is under 10 s. The change-set query is under 100 ms on wardian.

## PR 10: UI, map home screen

- [ ] Depends on: PR 9.
- [ ] Files: `ui/` (Vite and React), `ui/map/`, `src/server/static.ts`.
- [ ] Change: the repo's system map laid out by elkjs, beside a list of PRs, branches, and direct commits in the selected time window. Hover or select a PR to light up the components it changed. Select a component to filter the list to PRs that changed it.
- [ ] Result: you open Staithe and see which PRs hit which parts of the system.
- [ ] Unit: a component test that selecting a PR marks exactly its components.
- [ ] Live: headless Chrome screenshots of wardian and sow at 1440 × 900. Edges do not cross component labels. Wait for your review before merge.
- [ ] Perf: the first render after the API responds is under 300 ms for wardian.

## PR 11: UI, PR drilldown

- [ ] Depends on: PR 10.
- [ ] Files: `ui/change-set/`.
- [ ] Change: one PR's sessions and prompts in order, the files and components each prompt changed, the diffs, the linked issues, and the outside-repo edits (plans, memory) in their own list.
- [ ] Result: you see why a PR changed what it changed without reading transcripts.
- [ ] Unit: a prompt with no edits still shows.
- [ ] Live: a screenshot of the wardian PR for issues 43 and 44, showing one merged session with prompts and diffs. Wait for your review before merge.
- [ ] Perf: none.

## PR 12: UI, history tab

- [ ] Depends on: PR 10.
- [ ] Files: `ui/history/`.
- [ ] Change: one row per component, with a mark for each PR that touched it on a time axis.
- [ ] Result: you see when each part of the system changed, and through which PRs.
- [ ] Unit: mark positions for a fixed fixture window.
- [ ] Live: a screenshot on wardian with readable axis labels. A click on a mark opens that PR. Wait for your review before merge.
- [ ] Perf: renders 500 PRs in under 200 ms.

## PR 13: all-repos screen

- [ ] Depends on: PR 10.
- [ ] Files: `ui/repos/`.
- [ ] Change: a list of repos with their open PRs, the latest merged PR, and the count of unmapped paths. A click opens that repo's map.
- [ ] Result: one screen tells you where your agents have been working.
- [ ] Unit: repos sort by last activity.
- [ ] Live: a screenshot with every discovered repo. Wait for your review before merge.
- [ ] Perf: none.

## PR 14: live refresh

- [ ] Depends on: PR 9.
- [ ] Files: `src/watch.ts`, `src/watch.test.ts`.
- [ ] Change: watches the source files and the t3code database, ingests only what changed since each source's cursor, and pushes updates to open pages.
- [ ] Result: the map updates while an agent works.
- [ ] Unit: appending a line to a fixture transcript adds exactly one event.
- [ ] Live: start a Claude Code session in a test repo, edit one file, and see its branch's components light up without a reload.
- [ ] Perf: an update shows within 2 s of the edit.

## Not proven by this plan

- That elkjs gives readable layouts for maps larger than 14 components.
- How Codex records edits in sessions that use `exec` without `apply_patch`. PR 6 measures this but may find nothing to read.
- How long t3code's `statev2` schema stays stable. PR 5 fails loudly when it changes, but does not prevent the breakage.
- How well a session on the default branch maps to the commits it produced. PR 9 links them by time and path, which can misattribute work when two sessions overlap.
