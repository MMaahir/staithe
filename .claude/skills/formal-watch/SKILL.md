---

name: formal-watch
description: Model-check Staithe's live refresh with TLA+ so a change cannot make `staithe serve` lose an agent's change. Use when a change touches src/watch.ts, src/ingest.ts, store.write or store.cursor in src/index/store.ts, the order an adapter stamps and reads its source (src/adapters/claude.ts, codex.ts, t3.ts, git.ts), src/server/events.ts, ui/live.ts, or the startup order of `serve` in src/cli.ts, or when asked whether live refresh can miss a write.
---

# Live refresh formal check

**Property.** Once agents stop writing, the index and the server's refs hold every transcript line, commit, ref move, and t3code write, and every open page has had a message that makes it refetch.

**Harm when it breaks.** The map and change sets miss an agent's latest work and show no sign of it, until some later write to the same source.

## Run it

```sh
node .claude/skills/formal-watch/check.ts
```

It takes about 25 seconds. It needs Java 11 or later. It looks for `$JAVA`, `$JAVA_HOME/bin/java`, Homebrew's keg-only `openjdk`, then `java` on `PATH`. On macOS, install one with `brew install openjdk`. The script downloads tla2tools.jar 1.7.4 to `~/.cache/staithe-formal/` on first use and refuses a jar whose sha256 differs from the pin in `check.ts`.

To check another commit, run the script from a checkout that has this skill and point it at a checkout of that commit:

```sh
node <checkout with this skill>/.claude/skills/formal-watch/check.ts --repo <checkout at the commit>
```

At a commit without `src/watch.ts`, the script prints `Not applicable` and exits 0. Live refresh arrives with c0641e3 `feat(watch)` (PR 14). PRs 1 to 13 have no covered code.

Exit codes: 0 verified, 1 not verified, 2 no Java.

## Read the output

The script prints two blocks.

1. **Code the model describes.** Each line is a shape of the code that a model step assumes, with the step names in brackets. `DRIFT` means the code no longer has that shape, so a TLC pass says nothing about it until you follow [Change covered code](#change-covered-code).
2. **TLC runs.** Each config must give its recorded result:

| Config                         | Expected                  | Meaning                                                                                                  |
| ------------------------------ | ------------------------- | -------------------------------------------------------------------------------------------------------- |
| `live.cfg`                     | pass                      | Live refresh after `serve` starts: one known repo, one repo an agent starts later, up to 4 agent writes. |
| `live-two-repos.cfg`           | pass                      | Two known repos read side by side, up to 3 agent writes.                                                 |
| `startup.cfg`                  | pass                      | Agents write while `serve` starts, up to 4 writes.                                                       |
| `new-repo.cfg`                 | pass                      | An agent writes its first line in a folder, then runs `git init` there, up to 3 writes.                  |
| `read-fails.cfg`               | pass                      | One adapter read throws, in the startup read or a live one, up to 3 writes.                              |
| `mutant-no-reschedule.cfg`     | breaks `ChangesScheduled` | `track()`'s `.finally` without `schedule()`. Proves the check can fail.                                  |
| `mutant-stamp-after-read.cfg`  | breaks `CursorNeverAhead` | The claude adapter stamps a transcript after reading it. Proves the check can fail.                      |
| `mutant-watch-after-start.cfg` | breaks `LiveRefresh`      | The watchers start after the startup read. Proves the check can fail.                                    |
| `mutant-cache-null.cfg`        | breaks `LiveRefresh`      | `rootOf` caches a folder outside any repo. Proves the check can fail.                                    |
| `mutant-no-retry.cfg`          | breaks `LiveRefresh`      | What a read failed on is dropped instead of retried. Proves the check can fail.                          |

Read each TLC result with the pstack `/statechart` skill, run on the spec and config that the line names. It shows a break as its shortest path in plain steps. For a `WRONG` line, replay each step of that path against the code. If every step can happen in the code, the code is wrong. If a step cannot happen, the model is wrong.

## The model

`LiveRefresh.tla` is the model. `Mutants.tla` holds the broken variants. Each `.cfg` sets the bounds for one run. Agents are other processes, so their writes can land between any two steps. Each step is one stretch of code without an `await`, or one instant at which a read sees a file, a database, or git.

| Step                                                    | Code                                                                                                                                                                                                                           |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AppendLine`, `Commit`, `MoveRef`, `WriteT3`, `GitInit` | Agent writes. Each queues an fs event when a watcher covers it.                                                                                                                                                                |
| `Deliver`                                               | The `fs.watch` callback in `watch()`: `onChange`, then `schedule()`.                                                                                                                                                           |
| `Flush`                                                 | `flush()`.                                                                                                                                                                                                                     |
| `Route`                                                 | `read()` up to `if (found.size > 0)`, with `claudeFolderRoots` and `rootOf`.                                                                                                                                                   |
| `Load`                                                  | The `if (found.size > 0)` block: `loadRepos`, then `watchRepo` for each new repo.                                                                                                                                              |
| `GitLog`, `GitWrite`                                    | `ingest()` with the git adapter, then `store.write`.                                                                                                                                                                           |
| `T3Read`, `T3Write`                                     | `ingest()` with the t3 adapter, then `store.write`.                                                                                                                                                                            |
| `ClaudeStat`, `ClaudeRead`, `ClaudeWrite`               | `ingest()` with the claude adapter: `fs.statSync`, the stamp check, `readTranscript`, then `store.write` with the cursor. The codex adapter has the same shape.                                                                |
| `RefsRead`, `RefsUpdate`                                | `readRefs(root)` and the `refsMoved` block in `read()`.                                                                                                                                                                        |
| `Publish`                                               | The end of `read()`, `hub.publish` in src/server/events.ts, and the `.finally` in `track()`. A page clears its staleness on a `repos` message or a `repo` message for its id, as ui/live.ts filters them.                      |
| `StartLoad`                                             | The startup read in `watchSources`, which `serve` waits for before `startServer`: `loadRepos`, then the `.finally` in `track()` that clears `running` and calls `schedule()`. The watchers are registered before its `ingest`. |
| `Retry`                                                 | `retryTimer` in `retryLater`: the sources a read failed on join `changes`, then `schedule()`. `Publish` and `StartLoad` hand them to `retryLater` through `track()`.                                                           |

The properties:

- `LiveRefresh` is the property above, as `<>[]Converged`.
- `CursorNeverAhead`: the stored claude stamp never claims a line that the index lacks.
- `ChangesScheduled`: a change waiting in `changes` always has a flush coming.

TLC checks every interleaving within the bounds in each config. Agents can stop at any time. The Staithe process keeps taking steps while it has one to take. Time is not modeled. An armed timer can fire at any later step, which covers every `debounceMs`, `maxWaitMs`, and retry wait.

The model assumes the following:

- Every write after a watcher is registered yields an fs event that arrives later. Events can merge but never vanish.
- A write is visible to a reader by the time its event arrives.
- A transcript only grows, and each append changes its `size` and `mtimeMs`.
- One transcript per repo stands for all of them.
- A git or t3 read sees one instant. `readRefs` runs three git commands and the t3 adapter runs three queries. A mixed read is corrected by the read that follows the last write.
- Each transcript line carries `cwd`. A folder with no `cwd` line yet stays out of the cache, so the next line retries it.

The model leaves out these parts:

- GitHub, which has no local event and is polled every `githubEveryMs` while a page is open. A failed GitHub read waits for that poll, not for `retryLater`.
- A history folder that is missing when `watchSources` starts, and a watcher that errors. `watch()` never retries either.
- The `codexRoots` and `t3Roots` caches. They share `rootOf` with `claudeRoots`, so they keep no entry for a folder outside any repo. Also t3 rows for repos that live refresh does not know yet.
- A t3code commit that is not yet visible when its `-wal` write fires the event.
- `readRefs`, which turns a git error into empty tips.
- `close()` and the `closed` flag.
- `read()` throwing outside an adapter. flush hands the whole batch to `retryLater`.
- t3code workspaces that cannot be listed. `read()` returns `"t3"` to read again, like a failed t3 read.
- Two Staithe processes that write one index.
- What a page does after `onChange`.

## Change covered code

1. Run `check.ts` before you edit, and note the result.
2. Run it again after your edit.
3. For each `DRIFT` line, open the code. If the bracketed steps still describe it, update that fact's pattern in `check.ts`. Otherwise, change those steps in `LiveRefresh.tla` to describe the new code. Keep one stretch without an `await` as one step, and keep each read of a file, database, or git as its own step.
4. For a `WRONG` live config, read and replay the counterexample as [Read the output](#read-the-output) says. Fix the code when every step can happen.
5. When a finding config passes, find out why. If your change fixed the finding, make sure the model describes the fix. Then set that run's `expect` to `"pass"`, raise its `MaxWrites` to the value in `live.cfg` if TLC still finishes in under a minute (`new-repo.cfg` and `read-fails.cfg` stay at 3, because 4 takes four minutes and 45 seconds), and move the finding out of this file.
6. When a mutant passes, the model has lost the step that the mutant breaks. Fix the model. Do not delete the mutant.
7. When you add a guard that the property relies on, add a mutant to `Mutants.tla` that removes the guard, plus its config and its row in `runs`.

For drift across many commits that skipped this check, use the pstack `/maintain-formal-verification-skill` skill.

## Coverage record

Covered code:

- src/watch.ts: `watchSources`, `watch`, `watchRepo`, `schedule`, `flush`, `claudeFolderRoots`, and `read`.
- src/ingest.ts: `ingest`.
- src/index/store.ts: `write` and `cursor`. src/index/transaction.ts: `transaction`.
- src/adapters/claude.ts and src/adapters/codex.ts: the stamp and read loop in `read`.
- src/adapters/t3.ts and src/adapters/git.ts: `read`, which keeps no cursor.
- src/server/repos.ts: `readRefs` and `loadRepos`.
- src/server/events.ts: `publish`.
- ui/live.ts: `useLive`'s message filter.
- src/cli.ts: `serve` waits for the watcher's startup read before it starts the server.

Sync commit: eff9c811632aba156657146261e84ca33db8393f. Since the previous sync commit, abd010b, covered code changed in the three `fix(watch)` commits that fixed findings F1 to F3 (src/watch.ts and src/cli.ts), which the model now describes, and in `slugOf` in claude.ts, which only changes how a project folder's name matches a repo. The facts describe the fixed code, so they drift at commits before cfe8f9e. To check one of those, run the skill from that commit's own copy. Move `SYNC_COMMIT` in `check.ts` and this record only after the facts and runs pass at the new commit and you have read every change to covered code since the old one.
