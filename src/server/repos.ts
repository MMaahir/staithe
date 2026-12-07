import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { type RepoRoot, Sha } from "../domain/events.ts";
import type { Store } from "../index/store.ts";
import { MAP_FILE, parseMap, type SystemMap } from "../map/schema.ts";
import type { RepoHistory, RepoRefs } from "../query/change-sets.ts";

const run = promisify(execFile);

export type Repo = {
	/** The repo's folder name, with a suffix when two repos share one. */
	id: string;
	root: RepoRoot;
	refs: RepoRefs;
	mapFile: string;
};

export type MapState =
	| { status: "ok"; map: SystemMap }
	| { status: "missing"; map: null }
	| { status: "invalid"; map: null; error: string };

async function git(repo: RepoRoot, args: string[]): Promise<string | null> {
	try {
		return (
			await run("git", ["-C", repo, ...args], { maxBuffer: 64 << 20 })
		).stdout.trim();
	} catch {
		return null;
	}
}

// Branch tips from local and remote-tracking branches, named without the
// remote, and the default branch: origin's HEAD, else main or master, else
// whatever is checked out.
export async function readRefs(repo: RepoRoot): Promise<RepoRefs> {
	const [originHead, refList, current] = await Promise.all([
		git(repo, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]),
		git(repo, [
			"for-each-ref",
			"--format=%(refname)%00%(objectname)",
			"refs/heads",
			"refs/remotes",
		]),
		git(repo, ["symbolic-ref", "--short", "HEAD"]),
	]);
	const tips = (refList ?? "").split("\n").flatMap((line) => {
		const [ref = "", object = ""] = line.split("\0");
		const sha = Sha.safeParse(object);
		const branch = ref.startsWith("refs/heads/")
			? ref.slice("refs/heads/".length)
			: ref.split("/").slice(3).join("/");
		return sha.success && branch !== "" && branch !== "HEAD"
			? [{ branch, sha: sha.data }]
			: [];
	});
	const names = new Set(tips.map((t) => t.branch));
	const defaultBranch =
		originHead?.replace(/^origin\//, "") ||
		["main", "master"].find((b) => names.has(b)) ||
		current ||
		"main";
	return { defaultBranch, tips };
}

// `mapsDir` holds `<repo folder name>.yaml` files that stand in for each
// repo's own map file, so a check never writes into the repo.
export async function loadRepos(
	roots: readonly RepoRoot[],
	mapsDir: string | null,
): Promise<Repo[]> {
	const seen = new Map<string, number>();
	return Promise.all(
		roots.map(async (root) => {
			const name = path.basename(root);
			const n = (seen.get(name) ?? 0) + 1;
			seen.set(name, n);
			return {
				id: n === 1 ? name : `${name}-${n}`,
				root,
				refs: await readRefs(root),
				mapFile:
					mapsDir === null
						? path.join(root, MAP_FILE)
						: path.join(mapsDir, `${name}.yaml`),
			};
		}),
	);
}

export function loadMap(file: string): MapState {
	let text: string;
	try {
		text = fs.readFileSync(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT")
			return { status: "missing", map: null };
		throw error;
	}
	try {
		return { status: "ok", map: parseMap(text) };
	} catch (error) {
		return {
			status: "invalid",
			map: null,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

export function readHistory(store: Store, repo: RepoRoot): RepoHistory {
	return {
		commits: store.events({ repo, kind: "commit" }),
		pullRequests: store.events({ repo, kind: "pull_request" }),
		issues: store.events({ repo, kind: "issue" }),
		sessions: store.mergedSessions({ repo }),
		prompts: store.events({ repo, kind: "prompt" }),
		edits: store.uniqueEdits({ repo }),
	};
}
