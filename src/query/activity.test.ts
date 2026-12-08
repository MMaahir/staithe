import assert from "node:assert/strict";
import { test } from "node:test";
import {
	Iso,
	RepoRoot,
	Sha,
	type Source,
	SourceEvent,
} from "../domain/events.ts";
import { openStore } from "../index/store.ts";
import { parseMap } from "../map/schema.ts";
import { readHistory } from "../server/repos.ts";
import { repoActivity } from "./activity.ts";
import { buildChangeSets, componentsOf, type RepoRefs } from "./change-sets.ts";

const repo = RepoRoot.parse("/work/demo");
const sha = (c: string) => Sha.parse(c.repeat(40));
const ref = (source: Source, nativeId: string) => ({ source, nativeId });
const since = Iso.parse("2026-11-24T00:00:00Z");

const map = parseMap(`
components:
  - { id: src, label: Source, layer: app, globs: ["src/**"] }
edges: []
`);

const commit = (c: string, at: string, parents: string[], paths: string[]) => ({
	kind: "commit",
	repo,
	at,
	sha: sha(c),
	parents: parents.map(sha),
	author: "Dev",
	subject: `Commit ${c}`,
	paths,
});
const session = (
	source: Source,
	id: string,
	at: string,
	branch: string | null,
) => ({
	kind: "session",
	repo,
	at,
	ref: ref(source, id),
	title: `Session ${id}`,
	branch,
});
const prompt = (source: Source, id: string, s: string, at: string) => ({
	kind: "prompt",
	repo,
	at,
	ref: ref(source, id),
	session: ref(source, s),
	text: `Prompt ${id}`,
});
const edit = (
	source: Source,
	id: string,
	s: string,
	at: string,
	path: string,
) => ({
	kind: "edit",
	repo,
	at,
	ref: ref(source, id),
	session: ref(source, s),
	prompt: null,
	target: { kind: "repo", path },
	diff: null,
});
const pullRequest = (
	number: number,
	at: string,
	state: "open" | "closed" | "merged",
	mergedAt: string | null,
	path: string,
) => ({
	kind: "pull_request",
	repo,
	at,
	number,
	title: `PR ${number}`,
	state,
	url: `https://github.com/example/demo/pull/${number}`,
	headBranch: `pr-${number}`,
	baseBranch: "main",
	mergedAt,
	commits: [],
	paths: [path],
	closes: [],
});

const events = [
	commit("a", "2026-11-01T09:00:00Z", [], ["README.md"]),
	// A branch last touched before the window.
	commit("b", "2026-11-10T09:00:00Z", ["a"], ["src/old.ts"]),
	pullRequest(60, "2026-11-25T09:00:00Z", "open", null, "src/api.ts"),
	pullRequest(61, "2026-11-26T09:00:00Z", "open", null, "docs/a.md"),
	pullRequest(62, "2026-11-27T09:00:00Z", "open", null, "docs/b.md"),
	pullRequest(63, "2026-11-20T09:00:00Z", "open", null, "docs/a.md"),
	pullRequest(
		50,
		"2026-11-12T09:00:00Z",
		"merged",
		"2026-11-15T09:00:00Z",
		"docs/c.md",
	),
	pullRequest(
		51,
		"2026-11-11T09:00:00Z",
		"merged",
		"2026-11-21T09:00:00Z",
		"src/x.ts",
	),
	pullRequest(52, "2026-11-28T09:00:00Z", "closed", null, "docs/d.md"),
	// Before the window, on main.
	session("claude", "s0", "2026-11-02T09:00:00Z", "main"),
	// Edits a branch with no PR and no commits.
	session("t3", "s1", "2026-11-28T09:00:00Z", "spike"),
	edit("t3", "e1", "s1", "2026-11-28T10:00:00Z", "src/new.ts"),
	// Prompts on a branch but edits nothing.
	session("claude", "s2", "2026-11-29T09:00:00Z", "chat"),
	prompt("claude", "p2", "s2", "2026-11-29T09:05:00Z"),
	// Knows no branch. Its last prompt is the repo's latest activity.
	session("codex", "s3", "2026-11-30T08:00:00Z", null),
	prompt("codex", "p3", "s3", "2026-11-30T08:10:00Z"),
].map((e) => SourceEvent.parse(e));

const refs: RepoRefs = {
	defaultBranch: "main",
	tips: [
		{ branch: "main", sha: sha("a") },
		{ branch: "old-spike", sha: sha("b") },
	],
};

function activity(events: SourceEvent[], withMap: boolean) {
	using store = openStore({ file: ":memory:" });
	store.write(events);
	const history = readHistory(store, repo);
	return repoActivity({
		repoId: "demo",
		history,
		changeSets: buildChangeSets(history, refs),
		components: componentsOf(withMap ? map : null),
		since,
	});
}

test("a repo's activity names its open and merged PRs, live branches, and sessions per harness", () => {
	assert.deepEqual(activity(events, true), {
		since,
		lastActivity: "2026-11-30T08:10:00.000Z",
		openPullRequests: {
			count: 4,
			recent: [
				{
					id: "demo/pr/62",
					number: 62,
					title: "PR 62",
					at: "2026-11-27T09:00:00.000Z",
				},
				{
					id: "demo/pr/61",
					number: 61,
					title: "PR 61",
					at: "2026-11-26T09:00:00.000Z",
				},
				{
					id: "demo/pr/60",
					number: 60,
					title: "PR 60",
					at: "2026-11-25T09:00:00.000Z",
				},
			],
		},
		lastMerged: {
			id: "demo/pr/51",
			number: 51,
			title: "PR 51",
			at: "2026-11-21T09:00:00.000Z",
		},
		branches: {
			count: 1,
			recent: [
				{
					id: "demo/branch/spike",
					title: "spike",
					at: "2026-11-28T10:00:00.000Z",
				},
			],
		},
		sessions: { t3: 1, claude: 1, codex: 1 },
		// README.md and docs/a.md through docs/d.md.
		unmappedPaths: 5,
	});
});

test("with no map, every path a change set touched is unmapped", () => {
	assert.equal(activity(events, false).unmappedPaths, 9);
});

test("a repo no agent worked in has no last activity", () => {
	const quiet = activity(
		events.filter((e) => !["session", "prompt", "edit"].includes(e.kind)),
		true,
	);
	assert.equal(quiet.lastActivity, null);
	assert.deepEqual(quiet.sessions, { t3: 0, claude: 0, codex: 0 });
	assert.equal(quiet.branches.count, 0);
});
