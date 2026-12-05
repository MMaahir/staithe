# Staithe architecture sketch

Status: decisions settled on 5 Dec 2026. The build plan is in [`docs/plan.md`](../plan.md). No production code exists yet.

Staithe gives you an overview of what coding agents did to a repo. It shows which parts of a simplified system map an agent changed, the prompts behind each change, and how that activity moves over time. It is not a kanban board with agent fields added.

The decisions below come from a throwaway prototype in [`prototypes/overview/`](../../prototypes/overview/). That prototype ran against real local history for one repo, `~/Developer/wardian`.

## What the prototype measured

`prototypes/overview/ingest.mjs` reads three agent harnesses and git, merges them, and maps edited files to components. To rerun it:

```sh
cd prototypes/overview
node ingest.mjs ~/Developer/wardian wardian.map.json data.json
{ printf 'window.DATA='; cat data.json; } > data.js
open index.html
```

| Source      | Where it lives                      | What it records for wardian                                                     |
| ----------- | ----------------------------------- | ------------------------------------------------------------------------------- |
| t3code      | `~/.t3/userdata/statev2.sqlite`     | 254 threads, 678 prompts, 297 `file_change` items with path and diff            |
| Claude Code | `~/.claude/projects/<slug>/*.jsonl` | 89 sessions, 443 prompts, 231 `Edit` or `Write` tool calls, 103 MB              |
| Codex       | `~/.codex/sessions/**/*.jsonl`      | 24 sessions, 29 prompts, 0 structured file edits                                |
| git         | the repo                            | 95 commits on branches, remotes, and tags, plus 880 `refs/t3/*` checkpoint refs |

These are the findings that shape the design:

1. **All the data is on the local disk.** A hosted web app cannot read it. A local process must run.
2. **Ingesting everything is fast.** One full pass over all four sources took 1.3 s (measured once, on one repo). A push pipeline is not needed for freshness. Rescanning on file change is enough.
3. **The sources overlap.** t3code drives Claude Code, so 121 of 177 in-repo edits appear in both. The tool call id (`toolu_…`) is the same in both records. Each event needs a stable key of the form `(source, nativeId)`, and sessions need an alias table to merge them.
4. **Agent records miss changes.** Git changed 74 paths. Agent edit records cover 50 of them. The other 24 came from shell commands (464 `Bash` calls look like writes), from Codex, or from a person. Git is the source of truth for _what_ changed. Agent records explain _why_.
5. **Agents also write outside the repo.** 230 edits went to plans (`~/.beginner-mode/…`), memory (`~/.claude/projects/…/memory`), and scratch folders. That is context you want to see, so Staithe keeps it as a separate kind of edit and does not drop it.
6. **A declared map beats a directory map.** A hand-written map of 11 components covered 63 of 67 tracked files and has edges. Grouping by directory gave 20 buckets with no edges, including roles that no longer exist.
7. **t3code's schema is internal and moves.** `state.sqlite` (`projection_turns`) stopped updating on 16 Oct. The current store is `statev2.sqlite` (`orchestration_v2_*`), with different tables. Each adapter must stay small and isolated so that one schema change breaks one file.

## UI directions to choose from

All three use the same data. Run the prototype, open `prototypes/overview/index.html`, and switch with the buttons at the top. Screenshots are not committed because they show real prompts.

|              | A. Map first                                                                  | B. Session feed                                                      | C. Component lanes                                     |
| ------------ | ----------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------ |
| Home screen  | The system map, coloured by edit count in a time window, with a day histogram | Sessions newest first, each with a map thumbnail lit where it edited | One row per component, one dot per edit on a time axis |
| Answers best | "What part of the system is moving?"                                          | "What did my agents do today?"                                       | "When did each part change, and in which bursts?"      |
| Weak at      | Order of events                                                               | The system as a whole                                                | Seeing the system's structure                          |

My recommendation is A as the home screen, with C as its history tab and B as the drilldown when you open a session. A matches the stated goal (an overview first, detail on demand). C answers the "changes over time" part better than A's histogram.

The prototype showed two problems that any direction must fix:

- A hand-placed grid made edges cross labels. Use an automatic layered layout such as [ELK](https://github.com/kieler/elkjs) and do not store positions in the map.
- Raw counts let one busy component (Spikes, 55 edits) wash out the rest. The prototype uses a log scale.

## Two shapes considered

### Shape 1: Staithe derives an index from what harnesses already write

Staithe reads the harness stores and git read-only. It writes events into its own SQLite index and builds views from them. No agent needs to know Staithe exists.

### Shape 2: agents report to Staithe

Agents call a Staithe MCP tool or hook after each change. Agents can also write a short "what I changed and why" summary. The data is richer, but each harness needs its own integration. Shape 2 also misses all past history and anything that an agent forgets to report.

### Choice: Shape 1, plus an agent-maintained map file

Shape 1 gives each piece of state one owner. The harnesses own raw history. Git owns file changes. Staithe owns only a derived index that it can delete and rebuild. The single piece of Shape 2 worth keeping is the map file: an agent keeps `staithe.map.yaml` in the repo up to date, and Staithe lists unmapped paths so the gap is visible.

## Proposed shape

```text
staithe (one local process, started in a repo)
├─ adapters/    t3.ts  claude.ts  codex.ts  git.ts   read-only, one file per source format
├─ index/       SQLite: events keyed (source, nativeId), session aliases, views
├─ map/         parse staithe.map.yaml, resolve path → component at read time, list unmapped paths, run inference
├─ tickets/     GitHub issues and PRs through `gh`, linked to sessions
├─ server/      HTTP JSON API + static UI on localhost
└─ ui/          the direction you pick
```

The core types, with external data parsed once at the adapter boundary:

```ts
type Source = "t3" | "claude" | "codex" | "git";
type NativeRef = { source: Source; nativeId: string };
type RepoPath = string & { readonly __brand: "RepoPath" }; // relative to the repo root
type Iso = string & { readonly __brand: "Iso" };

// The only thing an adapter emits. (source, nativeId) makes re-ingest idempotent.
type SourceEvent =
	| {
			kind: "session";
			ref: NativeRef;
			aliases: NativeRef[];
			title: string | null;
			startedAt: Iso;
	  }
	| {
			kind: "prompt";
			ref: NativeRef;
			session: NativeRef;
			at: Iso;
			text: string;
	  }
	| {
			kind: "edit";
			ref: NativeRef;
			session: NativeRef;
			prompt: NativeRef | null;
			at: Iso;
			target: EditTarget;
			diff: string | null;
	  }
	| {
			kind: "commit";
			sha: string;
			at: Iso;
			subject: string;
			paths: RepoPath[];
	  };

type EditTarget =
	| { kind: "repo"; path: RepoPath }
	| {
			kind: "outside";
			absPath: string;
			role: "plan" | "memory" | "scratch" | "other";
	  };

interface Adapter {
	source: Source;
	read(repoRoot: string, since: Cursor | null): AsyncIterable<SourceEvent>;
}

interface SystemMap {
	components: {
		id: ComponentId;
		label: string;
		layer: string;
		globs: string[];
	}[];
	edges: { from: ComponentId; to: ComponentId; label?: string }[];
}
```

The UI needs one main query: the change sets (PRs, branches with no PR, and direct commits) in a time window, each with the components it touched. A second query returns one change set's sessions, prompts, and diffs.

## Stack

Use TypeScript on Node 22 or later, with the built-in `node:sqlite` module that the prototype already uses. One CLI command serves the UI on localhost, the same way t3code does.

Do not commit to a desktop shell yet. A web UI served by a local process can be wrapped in Electron later without code changes. Tauri needs a Rust toolchain, which this machine does not have, and Tauri would also need a Node sidecar for `node:sqlite`. A hosted web app is ruled out by finding 1.

## Decisions

1. **The pull request is the unit you see.** The home screen for a repo is the system map. It shows which PRs touched which components, not how many edits each component got. Select a PR to light up the components it changed. Open it to see its sessions, prompts, and diffs. Local work on a branch with no PR yet appears the same way, under the branch name. Work committed straight to the default branch appears as direct commits.
2. **Screens.** The map with its PR list is the home screen (direction A). A history tab shows each component as a row with its PRs on a time axis (direction C). Opening a PR shows its sessions in order (direction B).
3. **System map.** An agent infers the map once, and Staithe saves it as `staithe.map.yaml` in the repo. Later runs get the previous map as input and change only what the code contradicts. Staithe stores changes by path and resolves each path to a component when a view loads. Because of that, renaming or regrouping a component changes old history too, and history never points at a component that no longer exists.
4. **Source of truth.** Git and GitHub record what changed and which PR it belongs to. Agent records add the sessions and prompts. A session links to a PR through its git branch, which both Claude Code (`gitBranch`) and t3code (`branch`, `pullRequests`) record.
5. **Scope of v1.** Many repos, one user, and GitHub issues and PRs as the only tickets. The index lives in `~/.staithe/index.sqlite`. Staithe finds repos from t3code projects, Claude Code project folders, and Codex session `cwd` values.

## Map inference test

[`prototypes/map-inference/`](../../prototypes/map-inference/) runs `claude -p` (Opus, high effort, read-only tools) with [`prompt.md`](../../prototypes/map-inference/prompt.md). Then `evaluate.mjs` checks each map against `git ls-files`. To rerun it, run `./run.sh <repo> <name> [previous-map.json]` and then `node evaluate.mjs`.

| Repo            | Language            | Files | Components | Files left unmatched | Time | Cost  |
| --------------- | ------------------- | ----- | ---------- | -------------------- | ---- | ----- |
| wardian         | Python, Ansible     | 67    | 12         | 0                    | 22 s | $0.47 |
| sow             | Go                  | 79    | 12         | 0                    | 25 s | $0.47 |
| alternative-tab | Swift               | 55    | 11         | 0                    | 16 s | $0.42 |
| a private repo  | TypeScript, Next.js | 235   | 9          | 0                    | 31 s | $0.52 |

Stability, measured on wardian:

- Two fresh runs gave 91% of files the same component id, and shared 11 of 12 ids. The one mismatch was a rename: `github-terraform` in one run and `github-settings` in the other.
- A run seeded with the hand-written map kept all 11 ids and gave 94% of files the same id. It also placed the 4 files that the hand-written map missed.
- The hand-written map and a fresh inferred map grouped files almost the same way, but shared only 4 of 12 ids. Seeding with the previous map is what keeps the ids stable.

Staithe must call the agent CLI with `--no-session-persistence`. Without that flag, each inference run is saved as an agent session in the history that Staithe displays.

## Not yet proven

- Codex file edits. The wardian sessions contain no structured edits. Codex may still record `apply_patch` in older sessions, and I did not test that.
- Session merging between t3code and Claude Code. The shared tool ids suggest merging is possible, but the prototype does not merge sessions. It counts 367 sessions where far fewer really exist.
- Linking commits to sessions through `refs/t3/*` checkpoints.
- Speed on a repo bigger than wardian.
- ELK layout quality for maps with more than 11 components.
