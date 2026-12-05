import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { RepoRoot, type SourceEvent } from "../domain/events.ts";
import { createAdapter, type RunGh } from "./github.ts";

const fixture = (name: string): string =>
	fs.readFileSync(
		new URL(`../../test/fixtures/github/${name}`, import.meta.url),
		"utf8",
	);
const prList = fixture("pr-list.json");
const issueList = fixture("issue-list.json");
const pr14Files = fixture("pr-14-files.json");

function makeRepo(origin: string | null): RepoRoot {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "staithe-github-"));
	execFileSync("git", ["init", "--quiet", dir]);
	if (origin !== null)
		execFileSync("git", ["-C", dir, "remote", "add", "origin", origin]);
	return RepoRoot.parse(dir);
}

type Responses = {
	pr?: string[];
	issue?: string[];
	api?: Record<string, string>;
};

function fakeGh({ pr = [prList], issue = [issueList], api = {} }: Responses) {
	const calls: string[][] = [];
	const pages = { pr: [...pr], issue: [...issue] };
	const runGh: RunGh = async (args) => {
		calls.push(args);
		const [command, sub] = args;
		if ((command === "pr" || command === "issue") && sub === "list")
			return pages[command].shift() ?? "[]";
		if (command === "api" && sub !== undefined && sub in api)
			return api[sub] ?? "";
		throw new Error(`unexpected gh call: ${args.join(" ")}`);
	};
	return { runGh, calls };
}

const searchOf = (call: string[] | undefined): string | undefined =>
	call?.[call.indexOf("--search") + 1];

const byNumber = (events: SourceEvent[], kind: string, number: number) =>
	events.find((e) => e.kind === kind && "number" in e && e.number === number);

test("a first read maps every PR and issue and returns the newest update time", async () => {
	const repo = makeRepo("https://github.com/example/demo.git");
	const gh = fakeGh({
		api: { "repos/example/demo/pulls/14/files?per_page=100": pr14Files },
	});
	const result = await createAdapter({ runGh: gh.runGh }).read({
		repo,
		cursor: null,
	});

	assert.deepEqual(byNumber(result.events, "pull_request", 12), {
		kind: "pull_request",
		repo,
		at: "2026-10-02T11:00:00.000Z",
		number: 12,
		title: "Add a firewall role",
		state: "merged",
		url: "https://github.com/example/demo/pull/12",
		headBranch: "firewall",
		baseBranch: "main",
		mergedAt: "2026-10-03T08:00:00.000Z",
		commits: ["1".repeat(40), "2".repeat(40)],
		paths: ["roles/firewall/tasks/main.yml", "tests/firewall_test.py"],
		closes: [10],
	});
	assert.deepEqual(
		result.events.map((e) => [
			e.kind,
			"number" in e && e.number,
			"state" in e && e.state,
		]),
		[
			["pull_request", 12, "merged"],
			["pull_request", 13, "closed"],
			["pull_request", 14, "open"],
			["issue", 10, "closed"],
			["issue", 15, "open"],
		],
	);
	assert.deepEqual(byNumber(result.events, "issue", 15), {
		kind: "issue",
		repo,
		at: "2026-10-05T08:00:00.000Z",
		number: 15,
		title: "Document the install steps",
		state: "open",
		url: "https://github.com/example/demo/issues/15",
	});
	assert.equal(result.cursor, "2026-10-07T09:00:00.000Z");
	assert.equal(result.skipped, 0);
	for (const call of gh.calls.filter((c) => c[1] === "list")) {
		assert.deepEqual(call.slice(2, 6), [
			"-R",
			"example/demo",
			"--state",
			"all",
		]);
		assert.equal(searchOf(call), "sort:updated-asc");
	}
});

test("a PR whose file list gh cut short gets every path from the REST API", async () => {
	const repo = makeRepo("https://github.com/example/demo.git");
	const gh = fakeGh({
		api: { "repos/example/demo/pulls/14/files?per_page=100": pr14Files },
	});
	const { events } = await createAdapter({ runGh: gh.runGh }).read({
		repo,
		cursor: null,
	});
	const pr = byNumber(events, "pull_request", 14);
	assert.ok(pr?.kind === "pull_request");
	assert.deepEqual(pr.paths, [
		"docs/guide/install.md",
		"docs/guide/usage.md",
		"mkdocs.yml",
	]);
});

test("a PR at gh's 100-commit limit gets every commit from the REST API", async () => {
	const repo = makeRepo("https://github.com/example/demo.git");
	const [template] = JSON.parse(prList);
	const oid = (i: number) => i.toString(16).padStart(40, "0");
	const big = {
		...template,
		number: 20,
		commits: Array.from({ length: 100 }, (_, i) => ({
			...template.commits[0],
			oid: oid(i),
		})),
	};
	const rest = [
		Array.from({ length: 100 }, (_, i) => ({ sha: oid(i) })),
		Array.from({ length: 30 }, (_, i) => ({ sha: oid(100 + i) })),
	];
	const gh = fakeGh({
		pr: [JSON.stringify([big])],
		issue: ["[]"],
		api: {
			"repos/example/demo/pulls/20/commits?per_page=100": JSON.stringify(rest),
		},
	});
	const { events } = await createAdapter({ runGh: gh.runGh }).read({
		repo,
		cursor: null,
	});
	const pr = byNumber(events, "pull_request", 20);
	assert.ok(pr?.kind === "pull_request");
	assert.equal(pr.commits.length, 130);
	assert.equal(pr.commits.at(-1), oid(129));
});

test("a later read asks only for what changed since the cursor", async () => {
	const repo = makeRepo("git@github.com:example/demo.git");
	const gh = fakeGh({ pr: ["[]"], issue: ["[]"] });
	const cursor = "2026-10-07T09:00:00.000Z";
	const result = await createAdapter({ runGh: gh.runGh }).read({
		repo,
		cursor,
	});
	assert.deepEqual(result, { events: [], cursor, skipped: 0 });
	assert.deepEqual(gh.calls.map(searchOf), [
		"sort:updated-asc updated:>=2026-10-07T09:00:00.000Z",
		"sort:updated-asc updated:>=2026-10-07T09:00:00.000Z",
	]);
});

test("a full page continues from its last update time and keeps one copy of each PR", async () => {
	const repo = makeRepo("ssh://git@github.com/example/demo");
	const [template] = JSON.parse(prList);
	const at = (minute: number) =>
		new Date(Date.UTC(2026, 9, 10, 0, minute)).toISOString();
	const pr = (number: number) => ({
		...template,
		number,
		url: `https://github.com/example/demo/pull/${number}`,
		updatedAt: at(number),
	});
	const first = Array.from({ length: 48 }, (_, i) => pr(i + 1));
	const second = [pr(48), pr(49)];
	const gh = fakeGh({
		pr: [JSON.stringify(first), JSON.stringify(second)],
		issue: ["[]"],
	});
	const result = await createAdapter({ runGh: gh.runGh }).read({
		repo,
		cursor: null,
	});
	assert.equal(result.events.length, 49);
	assert.equal(result.cursor, at(49));
	const prSearches = gh.calls.filter((c) => c[0] === "pr").map(searchOf);
	assert.deepEqual(prSearches, [
		"sort:updated-asc",
		`sort:updated-asc updated:>=${at(48)}`,
	]);
});

test("a repo without a GitHub origin returns nothing and never calls gh", async () => {
	for (const origin of [null, "https://gitlab.com/example/demo.git"]) {
		const gh = fakeGh({});
		const result = await createAdapter({ runGh: gh.runGh }).read({
			repo: makeRepo(origin),
			cursor: null,
		});
		assert.deepEqual(result, { events: [], cursor: null, skipped: 0 });
		assert.deepEqual(gh.calls, []);
	}
});
