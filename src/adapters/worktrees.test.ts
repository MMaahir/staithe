import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { RepoRoot } from "../domain/events.ts";
import { readWorkspaces } from "./worktrees.ts";

const repo = RepoRoot.parse("/work/demo");
const home = "/home/dev";
const porcelain = [
	"worktree /work/demo",
	"HEAD 1111111111111111111111111111111111111111",
	"branch refs/heads/main",
	"",
	"worktree /work/demo-feature",
	"HEAD 2222222222222222222222222222222222222222",
	"branch refs/heads/feature/routes",
	"",
	"worktree /work/demo/.claude/worktrees/agent-a1",
	"HEAD 3333333333333333333333333333333333333333",
	"detached",
	"",
].join("\n");

test("finds a worktree that git added", async () => {
	const dir = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "staithe-worktrees-")),
	);
	const main = path.join(dir, "demo");
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: main, stdio: "ignore" });
	fs.mkdirSync(main);
	git("init", "--quiet");
	git(
		"-c",
		"user.name=Demo",
		"-c",
		"user.email=demo@example.com",
		"commit",
		"--quiet",
		"--allow-empty",
		"--message=init",
	);
	git("worktree", "add", "--quiet", path.join(dir, "demo-feature"));

	const { relativePath } = await readWorkspaces(RepoRoot.parse(main), {
		home,
	});
	assert.equal(relativePath(path.join(dir, "demo-feature", "a.ts")), "a.ts");
	assert.equal(relativePath(path.join(dir, "demo-old", "a.ts")), null);
});

test("maps a path in the repo or a live worktree to its repo path", async () => {
	const { relativePath } = await readWorkspaces(repo, {
		home,
		git: async () => porcelain,
	});
	assert.equal(relativePath("/work/demo/src/app.ts"), "src/app.ts");
	assert.equal(relativePath("/work/demo-feature/src/app.ts"), "src/app.ts");
	// A worktree inside the repo maps to the worktree, not the repo.
	assert.equal(
		relativePath("/work/demo/.claude/worktrees/agent-a1/src/app.ts"),
		"src/app.ts",
	);
	assert.equal(relativePath("/work/demo-feature"), "");
});

test("maps a path in a t3code worktree even after t3code removed it", async () => {
	const { relativePath } = await readWorkspaces(repo, {
		home,
		git: async () => porcelain,
	});
	assert.equal(
		relativePath("/home/dev/.t3/worktrees/demo/t3-gone/ansible/site.yml"),
		"ansible/site.yml",
	);
	assert.equal(relativePath("/home/dev/.t3/worktrees/demo/t3-gone"), "");
});

test("a path outside every workspace maps to null", async () => {
	const { relativePath } = await readWorkspaces(repo, {
		home,
		git: async () => porcelain,
	});
	for (const outside of [
		"/work/demo-old/src/app.ts",
		"/home/dev/.t3/worktrees/demo-web/t3-x/index.html",
		"/home/dev/.t3/worktrees/demo",
		"/tmp/probe.sh",
	])
		assert.equal(relativePath(outside), null, outside);
});

test("a folder git does not know is its own only workspace", async () => {
	const workspaces = await readWorkspaces(repo, {
		home,
		git: async () => {
			throw new Error("fatal: not a git repository");
		},
	});
	assert.deepEqual(workspaces.roots, ["/work/demo"]);
	assert.equal(workspaces.relativePath("/work/demo-feature/x.ts"), null);
	assert.equal(
		workspaces.relativePath("/home/dev/.t3/worktrees/demo/t3-a/x.ts"),
		"x.ts",
	);
});
