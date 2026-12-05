import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { type EventOfKind, RepoRoot, Sha } from "../domain/events.ts";
import { createAdapter } from "./git.ts";

const tempDir = () =>
	RepoRoot.parse(fs.mkdtempSync(path.join(os.tmpdir(), "staithe-git-")));

function buildRepo() {
	const repo = tempDir();
	let clock = Date.parse("2026-11-20T10:00:00Z");
	const git = (...args: string[]) =>
		execFileSync("git", ["-C", repo, ...args], {
			encoding: "utf8",
			env: {
				...process.env,
				GIT_CONFIG_GLOBAL: "/dev/null",
				GIT_CONFIG_NOSYSTEM: "1",
				GIT_AUTHOR_NAME: "Ada Lovelace",
				GIT_AUTHOR_EMAIL: "ada@example.com",
				GIT_COMMITTER_NAME: "Ada Lovelace",
				GIT_COMMITTER_EMAIL: "ada@example.com",
				GIT_AUTHOR_DATE: new Date(clock).toISOString(),
				GIT_COMMITTER_DATE: new Date(clock).toISOString(),
			},
		}).trim();
	const commit = (file: string, subject: string) => {
		clock += 60_000;
		fs.writeFileSync(path.join(repo, file), subject);
		git("add", "--", file);
		git("commit", "-q", "-m", subject);
		return Sha.parse(git("rev-parse", "HEAD"));
	};

	git("init", "-q", "-b", "main");
	const root = commit("notes with space.md", "Add notes");
	git("checkout", "-q", "-b", "side");
	const side = commit("side.ts", "Add side");
	git("checkout", "-q", "main");
	const main = commit("main.ts", "Add main");
	clock += 60_000;
	git("merge", "-q", "--no-ff", "side", "-m", "Merge side");
	const merge = Sha.parse(git("rev-parse", "HEAD"));
	const checkpoint = Sha.parse(
		git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "t3 checkpoint"),
	);
	git("update-ref", "refs/t3/checkpoints/thread-1/turn/1", checkpoint);
	return { repo, root, side, main, merge, checkpoint };
}

test("reads every branch commit with parents, author, date, and paths, and leaves out refs/t3", async () => {
	const { repo, root, side, main, merge, checkpoint } = buildRepo();
	const result = await createAdapter().read({ repo, cursor: null });

	assert.equal(result.cursor, null);
	assert.equal(result.skipped, 0);
	const commits = new Map(
		result.events
			.filter((e): e is EventOfKind<"commit"> => e.kind === "commit")
			.map((e) => [e.sha, e]),
	);
	assert.equal(result.events.length, 4);
	assert.equal(commits.has(checkpoint), false);

	assert.deepEqual(commits.get(root), {
		kind: "commit",
		repo,
		at: "2026-11-20T10:01:00.000Z",
		sha: root,
		parents: [],
		author: "Ada Lovelace",
		subject: "Add notes",
		paths: ["notes with space.md"],
	});
	assert.deepEqual(commits.get(side)?.paths, ["side.ts"]);
	assert.deepEqual(commits.get(main)?.parents, [root]);
	assert.deepEqual(commits.get(merge)?.parents, [main, side]);
	assert.equal(commits.get(merge)?.subject, "Merge side");
	assert.deepEqual(commits.get(merge)?.paths, ["side.ts"]);
});

test("a directory that is not a git repo rejects with a clear error", async () => {
	const repo = tempDir();
	await assert.rejects(createAdapter().read({ repo, cursor: null }), {
		message: new RegExp(
			`^Cannot read git history in ${repo}: .*not a git repository`,
		),
	});
});
