import os from "node:os";
import path from "node:path";
import { type EditTarget, RepoPath, type RepoRoot } from "../domain/events.ts";

type OutsideRole = Extract<EditTarget, { kind: "outside" }>["role"];
const scratchDirs = ["/tmp", "/private/tmp", "/var/folders"];

export function isUnder(dir: string, file: string): boolean {
	const rel = path.relative(dir, file);
	return rel !== "" && rel.split(path.sep)[0] !== ".." && !path.isAbsolute(rel);
}

// Resolves the file an edit touched to a repo path, or to an outside path with
// its role. Every agent adapter uses this, so one edit seen by two harnesses
// gets the same target.
export function createTargetResolver(
	projectsDir = path.join(os.homedir(), ".claude", "projects"),
) {
	const plansDir = path.join(path.dirname(projectsDir), "plans");

	function roleOf(absPath: string): OutsideRole {
		const [, folder] = path.relative(projectsDir, absPath).split(path.sep);
		if (isUnder(projectsDir, absPath) && folder === "memory") return "memory";
		if (isUnder(plansDir, absPath)) return "plan";
		if (
			/(^|[-_.])plans?([-_.]|$)/i.test(path.basename(absPath, ".md")) &&
			absPath.endsWith(".md")
		)
			return "plan";
		if (scratchDirs.some((dir) => isUnder(dir, absPath))) return "scratch";
		return "other";
	}

	return (repo: RepoRoot, file: string): EditTarget | null => {
		if (!path.isAbsolute(file)) return null;
		const absPath = path.normalize(file);
		if (isUnder(repo, absPath)) {
			const repoPath = RepoPath.safeParse(path.relative(repo, absPath));
			if (repoPath.success) return { kind: "repo", path: repoPath.data };
		}
		return { kind: "outside", absPath, role: roleOf(absPath) };
	};
}
