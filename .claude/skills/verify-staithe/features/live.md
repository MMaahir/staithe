# Live refresh

While a page is open, `serve` watches git refs and agent transcripts, re-ingests what changed, and pushes a message on `/api/events`. The page refetches without a reload, so a new branch or session shows up while an agent works.

## Sub-features

- `live-git` shows a commit on a new branch in the open list.
- `live-session` shows a new Claude Code session in the open drilldown (from PR 11) or makes the page refetch (PR 14 alone).
- `live-no-reload` keeps the same page throughout.
- `live-latency` keeps each update within 2 s, the plan's budget for PR 14.

## How to get to it (user POV)

- Keep a repo's map or drilldown open while an agent commits or starts a session in that repo.

## Driving it with vs.mjs

Preconditions:

- A run launched at the checkout. This journey does not use the main server.

- **Sandbox.** The driver builds `<run>/state/sandbox/`: a `HOME` with a made-up git repo `livedemo` (`src/api/`, `src/web/`, `README.md`), one made-up Claude Code transcript in `.claude/projects/<slug>/`, and a three-component map. It starts a second `serve` with `HOME` set to the sandbox, on a free port with its own index.
- **Commit.** With `/?repo=livedemo&days=all` open, it runs `git checkout -b live-check` and commits a change to `src/api/server.ts`. A `.row` with `live-check` appears within 2 s. Hovering it lights only `API, Server`.
- **Session.** When the drilldown exists, it opens the `live-check` row, writes a new transcript with a prompt and an `Edit` of `src/web/app.tsx` on that branch, and waits for that `.prompt-text`. Without the drilldown, it waits for a refetch of `/api/repos/livedemo/change-sets`. Either way it takes under 2 s, and the API then shows `sessionCount` 1 for the branch.
- **No reload.** A `window` flag set before the first change is still there at the end.
- **Proof.** `evidence/live/1-before.png`, `2-branch-appears.png`, and `3-session-appears.png`, the sandbox server's log `evidence/server-sandbox.log`, and the latencies `branchShownMs` and `sessionShownMs`.

## Gotchas

- Do not drive this journey against real history. Creating a branch in the user's staithe repo or writing into `~/.claude` would change the user's data and wake every other verifier's watcher.
- The sandbox server's `HOME` points at the sandbox, so `gh` and git config are absent there. The repo has no remote, so the GitHub source skips it.
- The driver stops the sandbox server itself. `vs.mjs cleanup` stops it too if the driver crashed.
