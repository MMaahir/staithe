import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { RepoRoot } from "../domain/events.ts";
import { isUnder } from "./targets.ts";

export type Git = (args: string[]) => Promise<string>;
export type WorkspaceOptions = { home?: string; git?: Git | undefined };

// The folders an agent may work in for one repo: the repo itself, its live git
// worktrees, and t3code's worktrees under `<t3Worktrees>/<name>/`, which t3code
// removes after use, so a path there counts even when the folder is gone.
export type Workspaces = {
	roots: string[];
	t3Worktrees: string;
	// The path relative to the workspace it is in ("" for a workspace itself),
	// or null when it is in none.
	relativePath(absPath: string): string | null;
};

const runGit: Git = async (args) =>
	(await promisify(execFile)("git", args, { encoding: "utf8" })).stdout;

async function liveWorktrees(repo: RepoRoot, git: Git): Promise<string[]> {
	let output: string;
	try {
		output = await git(["-C", repo, "worktree", "list", "--porcelain"]);
	} catch {
		// Not a git repo, so the repo is its only workspace.
		return [];
	}
	return output
		.split("\n")
		.filter((line) => line.startsWith("worktree "))
		.map((line) => path.normalize(line.slice("worktree ".length)));
}

export async function readWorkspaces(
	repo: RepoRoot,
	{ home = os.homedir(), git = runGit }: WorkspaceOptions = {},
): Promise<Workspaces> {
	// Longest first, so a worktree nested in the repo wins over the repo.
	const roots = [...new Set([repo, ...(await liveWorktrees(repo, git))])].sort(
		(a, b) => b.length - a.length,
	);
	const t3Worktrees = path.join(home, ".t3", "worktrees", path.basename(repo));
	return {
		roots,
		t3Worktrees,
		relativePath(absPath) {
			const file = path.normalize(absPath);
			const root = roots.find((r) => r === file || isUnder(r, file));
			if (root !== undefined) return path.relative(root, file);
			if (!isUnder(t3Worktrees, file)) return null;
			const [, ...rest] = path.relative(t3Worktrees, file).split(path.sep);
			return rest.join(path.sep);
		},
	};
}
