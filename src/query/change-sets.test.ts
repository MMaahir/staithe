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
import {
	buildChangeSets,
	type ChangeSet,
	componentsOf,
	detail,
	inWindow,
	type RepoRefs,
	summarize,
} from "./change-sets.ts";

const repo = RepoRoot.parse("/work/demo");
const sha = (c: string) => Sha.parse(c.repeat(40));
const ref = (source: Source, nativeId: string) => ({ source, nativeId });

const map = parseMap(`
components:
  - { id: firewall, label: Firewall, layer: host, globs: ["ansible/roles/nftables/**"] }
  - { id: tests, label: Tests, layer: checks, globs: ["tests/**"] }
  - { id: docs, label: Docs, layer: docs, globs: ["docs/**"] }
edges: []
`);

const commit = (
	c: string,
	at: string,
	parents: string[],
	subject: string,
	paths: string[],
) => ({
	kind: "commit",
	repo,
	at,
	sha: sha(c),
	parents: parents.map(sha),
	author: "Dev",
	subject,
	paths,
});
const session = (
	source: Source,
	id: string,
	at: string,
	branch: string,
	extra: object = {},
) => ({
	kind: "session",
	repo,
	at,
	ref: ref(source, id),
	title: `Session ${id}`,
	branch,
	...extra,
});
const prompt = (
	source: Source,
	id: string,
	s: string,
	at: string,
	text: string,
) => ({
	kind: "prompt",
	repo,
	at,
	ref: ref(source, id),
	session: ref(source, s),
	text,
});
const edit = (
	source: Source,
	id: string,
	s: string,
	p: string,
	at: string,
	path: string,
) => ({
	kind: "edit",
	repo,
	at,
	ref: ref(source, id),
	session: ref(source, s),
	prompt: ref(source, p),
	target: { kind: "repo", path },
	diff: "@@\n+line",
});
const pullRequest = (
	number: number,
	headBranch: string,
	at: string,
	mergedAt: string | null,
	commits: string[],
	paths: string[],
	closes: number[] = [],
) => ({
	kind: "pull_request",
	repo,
	at,
	number,
	title: `PR ${number}`,
	state: mergedAt === null ? "open" : "merged",
	url: `https://github.com/example/demo/pull/${number}`,
	headBranch,
	baseBranch: "main",
	mergedAt,
	commits: commits.map(sha),
	paths,
	closes,
});

// main: a, then PR 51 squashed as s, then direct commits d and e.
// PR 51's own commit b stays on its branch.
const events = [
	commit("a", "2026-11-01T09:00:00Z", [], "Start", ["README.md"]),
	commit("b", "2026-11-20T09:30:00Z", ["a"], "Drop LAN traffic", [
		"ansible/roles/nftables/tasks/main.yml",
	]),
	commit("c", "2026-11-20T12:00:00Z", ["a"], "Add firewall rules (#51)", [
		"ansible/roles/nftables/tasks/main.yml",
		"tests/test_firewall.py",
		"scripts/run.sh",
	]),
	commit("d", "2026-11-21T10:30:00Z", ["c"], "Write the setup doc", [
		"docs/setup.md",
	]),
	commit("e", "2026-11-21T10:40:00Z", ["d"], "Fix a typo", ["docs/other.md"]),
	pullRequest(
		51,
		"firewall",
		"2026-11-20T09:40:00Z",
		"2026-11-20T12:00:00Z",
		["b"],
		[
			"ansible/roles/nftables/tasks/main.yml",
			"tests/test_firewall.py",
			"scripts/run.sh",
		],
		[43],
	),
	pullRequest(52, "keys", "2026-11-22T09:00:00Z", null, [], ["docs/keys.md"]),
	{
		kind: "issue",
		repo,
		at: "2026-11-19T12:00:00Z",
		number: 43,
		title: "Sandbox can reach the LAN",
		state: "closed",
		url: "https://github.com/example/demo/issues/43",
	},
	// On PR 51's head branch.
	session("claude", "on-branch", "2026-11-20T09:00:00Z", "firewall"),
	// Linked to PR 52 in t3code, though it ran on main.
	session("t3", "linked", "2026-11-22T08:00:00Z", "main", {
		pullRequests: [52],
	}),
	// On main, logged by both t3code and Claude Code, which share edit toolu_1.
	session("t3", "on-main", "2026-11-21T10:00:00Z", "main"),
	session("claude", "on-main-twin", "2026-11-21T10:00:01Z", "main"),
	prompt(
		"t3",
		"t-1",
		"on-main",
		"2026-11-21T10:05:00Z",
		"Write the setup doc.",
	),
	prompt("t3", "t-2", "on-main", "2026-11-21T10:06:00Z", "continue"),
	prompt("t3", "t-3", "on-main", "2026-11-21T10:07:00Z", "continue"),
	prompt(
		"claude",
		"c-1",
		"on-main-twin",
		"2026-11-21T10:05:01Z",
		"Write the setup doc.",
	),
	prompt("claude", "c-2", "on-main-twin", "2026-11-21T10:06:01Z", "continue"),
	edit(
		"t3",
		"toolu_1",
		"on-main",
		"t-1",
		"2026-11-21T10:10:00Z",
		"docs/setup.md",
	),
	edit(
		"claude",
		"toolu_1",
		"on-main-twin",
		"c-1",
		"2026-11-21T10:10:00Z",
		"docs/setup.md",
	),
	edit(
		"claude",
		"toolu_2",
		"on-main-twin",
		"c-1",
		"2026-11-21T10:11:00Z",
		"README.md",
	),
].map((e) => SourceEvent.parse(e));

const refs: RepoRefs = {
	defaultBranch: "main",
	tips: [
		{ branch: "main", sha: sha("e") },
		{ branch: "firewall", sha: sha("b") },
	],
};

function setup() {
	using store = openStore({ file: ":memory:" });
	store.write(events);
	const history = readHistory(store, repo);
	const changeSets = buildChangeSets(history, refs);
	const byId = (id: string): ChangeSet => {
		const found = changeSets.find((cs) => cs.id === id);
		assert.ok(found, `no change set ${id} in ${changeSets.map((cs) => cs.id)}`);
		return found;
	};
	return { history, changeSets, byId };
}

const sessionIds = (cs: ChangeSet) =>
	cs.sessions.map((s) => `${s.merged.ref.source}:${s.merged.ref.nativeId}`);

test("a PR's components come from its changed paths, in map order", () => {
	const { history, byId } = setup();
	const summary = summarize(byId("pr/51"), componentsOf(map), history);
	assert.equal(summary.kind, "pull_request");
	assert.deepEqual(summary.components, ["firewall", "tests"]);
});

test("paths no component claims are listed as unmapped, and with no map every path is", () => {
	const { history, byId } = setup();
	assert.deepEqual(
		summarize(byId("pr/51"), componentsOf(map), history).unmapped,
		["scripts/run.sh"],
	);
	const unmapped = summarize(byId("pr/51"), componentsOf(null), history);
	assert.deepEqual(unmapped.components, []);
	assert.deepEqual(unmapped.unmapped, [
		"ansible/roles/nftables/tasks/main.yml",
		"scripts/run.sh",
		"tests/test_firewall.py",
	]);
});

test("a session on a PR's head branch links to that PR", () => {
	const { byId } = setup();
	assert.deepEqual(sessionIds(byId("pr/51")), ["claude:on-branch"]);
});

test("a PR linked in t3code links its session even on another branch", () => {
	const { byId } = setup();
	assert.deepEqual(sessionIds(byId("pr/52")), ["t3:linked"]);
});

test("a PR's squash commit on the default branch belongs to the PR, not to direct commits", () => {
	const { byId } = setup();
	assert.deepEqual(byId("pr/51").commits.toSorted(), [sha("b"), sha("c")]);
});

test("a default-branch session links to the direct commits made during it that touch paths it edited", () => {
	const { changeSets } = setup();
	const direct = changeSets.filter((cs) => cs.kind === "direct");
	assert.deepEqual(
		direct.map((cs) => [cs.commits, sessionIds(cs)]),
		[
			// e lands inside the session's time but touches no path it edited.
			[[sha("e")], []],
			[[sha("d")], ["t3:on-main"]],
			// The first commit on main is direct work too, with no session.
			[[sha("a")], []],
		],
	);
});

test("a prompt sent through t3code and logged by Claude Code shows once, a repeated prompt shows each time", () => {
	const { history, byId } = setup();
	const [session] = detail(
		byId(`direct/${sha("d")}`),
		componentsOf(map),
		history,
	).sessions;
	assert.deepEqual(
		session?.prompts.map((p) => [p.id, p.text, p.edits.map((e) => e.id)]),
		[
			["t3:t-1", "Write the setup doc.", ["t3:toolu_1", "claude:toolu_2"]],
			["t3:t-2", "continue", []],
			["t3:t-3", "continue", []],
		],
	);
});

test("a PR's detail lists the issues it closes and resolves each edited file", () => {
	const { history, byId } = setup();
	const pr = detail(byId("pr/51"), componentsOf(map), history);
	assert.deepEqual(pr.issues, [
		{
			number: 43,
			title: "Sandbox can reach the LAN",
			state: "closed",
			url: "https://github.com/example/demo/issues/43",
		},
	]);
	assert.deepEqual(pr.files, [
		{ path: "ansible/roles/nftables/tasks/main.yml", component: "firewall" },
		{ path: "scripts/run.sh", component: null },
		{ path: "tests/test_firewall.py", component: "tests" },
	]);
});

test("a time window keeps the change sets active at any time inside it", () => {
	const { changeSets } = setup();
	const ids = (from: string | null, to: string | null) =>
		inWindow(changeSets, {
			from: from === null ? null : Iso.parse(from),
			to: to === null ? null : Iso.parse(to),
		}).map((cs) => cs.id);
	assert.deepEqual(ids("2026-11-22T00:00:00Z", null), ["pr/52"]);
	assert.deepEqual(ids(null, "2026-11-01T12:00:00Z"), [`direct/${sha("a")}`]);
	assert.equal(ids(null, null).length, changeSets.length);
});

test("two branches at the same unmerged commit give it to one branch, and the other shows only if it has sessions", () => {
	using store = openStore({ file: ":memory:" });
	store.write(events);
	store.write(
		[
			commit("f", "2026-11-22T09:00:00Z", ["e"], "Try a new rule", [
				"ansible/roles/nftables/files/lan.nft",
			]),
			session("claude", "on-twin-c", "2026-11-22T10:00:00Z", "twin-c"),
		].map((e) => SourceEvent.parse(e)),
	);
	const twins = ["twin-a", "twin-b", "twin-c"].map((branch) => ({
		branch,
		sha: sha("f"),
	}));
	const changeSets = buildChangeSets(readHistory(store, repo), {
		...refs,
		tips: [...refs.tips, ...twins],
	});
	const branches = changeSets
		.filter((cs) => cs.kind === "branch")
		.sort((a, b) => a.id.localeCompare(b.id));
	assert.deepEqual(
		branches.map((cs) => [cs.id, cs.commits.length, sessionIds(cs)]),
		[
			["branch/twin-a", 1, []],
			["branch/twin-c", 0, ["claude:on-twin-c"]],
		],
	);
});
