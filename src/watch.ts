import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Adapter } from "./adapters/adapter.ts";
import { slugOf } from "./adapters/claude.ts";
import {
	claudeCwd,
	codexCwd,
	defaultHistoryDirs,
	type HistoryDirs,
	mainRepoRoot,
	t3Workspaces,
} from "./discover.ts";
import type { RepoRoot, Source } from "./domain/events.ts";
import {
	defaultAdapters,
	formatReport,
	type IngestReport,
	ingest,
} from "./ingest.ts";
import type { EventHub } from "./server/events.ts";
import { loadRepos, readRefs } from "./server/repos.ts";
import type { Context } from "./server/routes.ts";

export type WatchOptions = {
	/** The server's state. `context.repos` is filled once `roots` are read. */
	context: Context;
	hub: Pick<EventHub, "size" | "publish">;
	/** Where new repos' map files live, as `loadRepos` takes it. */
	mapsDir: string | null;
	/** The repos to read in full at startup. */
	roots: readonly RepoRoot[];
	dirs?: HistoryDirs;
	home?: string;
	adapters?: readonly Adapter[];
	/** Quiet time that ends a burst of writes. */
	debounceMs?: number;
	/** The longest a steady stream of writes waits before it is read. */
	maxWaitMs?: number;
	/** How often GitHub is read while a page is open. */
	githubEveryMs?: number;
	log?: (line: string) => void;
};

// Changes seen since the last read: transcript files by harness, sources to
// read for every repo, and repos whose git refs moved.
type Changes = {
	claude: Set<string>;
	codex: Set<string>;
	all: Set<Source>;
	git: Set<RepoRoot>;
};

const noChanges = (): Changes => ({
	claude: new Set(),
	codex: new Set(),
	all: new Set(),
	git: new Set(),
});

const isEmpty = (c: Changes): boolean =>
	c.claude.size + c.codex.size + c.all.size + c.git.size === 0;

function addAll(to: Changes, from: Changes): void {
	for (const file of from.claude) to.claude.add(file);
	for (const file of from.codex) to.codex.add(file);
	for (const source of from.all) to.all.add(source);
	for (const root of from.git) to.git.add(root);
}

// The changes that read again each source these reports failed on. GitHub
// is left to its poll.
function unread(reports: readonly IngestReport[]): Changes {
	const again = noChanges();
	for (const report of reports)
		if (report.ok || report.source === "github") continue;
		else if (report.source === "git") again.git.add(report.repo);
		else again.all.add(report.source);
	return again;
}

// The longest a failed source waits before it is read again.
const maxRetryMs = 60_000;

// Watches every source the adapters read, then reads `roots` in full; `ready`
// gives that read's reports. After each later burst of writes, it reads only
// the sources that changed, for only the repos they belong to, from each
// source's stored cursor. Each repo whose index or refs changed gets one
// `repo` message. A repo seen for the first time is ingested in full and
// announced with a `repos` message.
export function watchSources({
	context,
	hub,
	mapsDir,
	roots,
	dirs = defaultHistoryDirs(),
	home = os.homedir(),
	adapters = defaultAdapters(),
	debounceMs = 200,
	maxWaitMs = 1000,
	githubEveryMs = 5 * 60_000,
	log = (line) => process.stderr.write(`${line}\n`),
}: WatchOptions): { ready: Promise<IngestReport[]>; close(): Promise<void> } {
	const watchers = new Map<string, fs.FSWatcher>();
	let changes = noChanges();
	let timer: NodeJS.Timeout | null = null;
	let burstStart = 0;
	let running: Promise<void> | null = null;
	let closed = false;
	let githubAt = Date.now();
	// Sources whose read threw, waiting for retryTimer.
	let retry = noChanges();
	let retryTimer: NodeJS.Timeout | null = null;
	let retries = 0;

	// The repo each Claude Code project folder, Codex session file, and t3code
	// workspace leads to. A folder outside any repo is not kept, because an
	// agent can run `git init` in it, so its next change looks it up again.
	const claudeRoots = new Map<string, RepoRoot>();
	const codexRoots = new Map<string, RepoRoot>();
	const t3Roots = new Map<string, RepoRoot>();

	async function rootOf(
		cache: Map<string, RepoRoot>,
		key: string,
		dirOf: () => string | null,
	): Promise<RepoRoot | null> {
		const cached = cache.get(key);
		if (cached !== undefined) return cached;
		const dir = dirOf();
		const root = dir === null ? null : await mainRepoRoot(dir);
		if (root !== null) cache.set(key, root);
		return root;
	}

	function watch(
		dir: string,
		recursive: boolean,
		onChange: (file: string | null) => void,
	): void {
		if (closed || watchers.has(dir)) return;
		let watcher: fs.FSWatcher;
		try {
			watcher = fs.watch(dir, { recursive }, (_, file) => {
				onChange(file === null ? null : path.join(dir, file));
				schedule();
			});
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== "ENOENT" && code !== "ENOTDIR")
				log(`Cannot watch ${dir}: ${(error as Error).message}`);
			return;
		}
		watcher.on("error", (error) => {
			log(`Stopped watching ${dir}: ${error.message}`);
			watcher.close();
			watchers.delete(dir);
		});
		watchers.set(dir, watcher);
	}

	function watchRepo(root: RepoRoot): void {
		const gitDir = path.join(root, ".git");
		watch(gitDir, false, (file) => {
			const name = file === null ? null : path.basename(file);
			if (name === null || name === "HEAD" || name === "packed-refs")
				changes.git.add(root);
		});
		watch(path.join(gitDir, "refs"), true, () => changes.git.add(root));
	}

	function schedule(): void {
		if (closed || isEmpty(changes)) return;
		const now = Date.now();
		if (timer === null) burstStart = now;
		else clearTimeout(timer);
		const wait = Math.min(
			debounceMs,
			Math.max(0, burstStart + maxWaitMs - now),
		);
		timer = setTimeout(flush, wait);
	}

	function flush(): void {
		timer = null;
		if (running !== null || closed) return;
		const batch = changes;
		changes = noChanges();
		track(
			read(batch).catch((error: unknown) => {
				log(
					`Live refresh failed: ${error instanceof Error ? error.message : String(error)}`,
				);
				return batch;
			}),
		);
	}

	// Runs `work` as the one read in progress. When it ends, the sources it
	// could not read wait for a retry, and changes that came in meanwhile are
	// read next.
	function track(work: Promise<Changes>): void {
		running = work.then(retryLater).finally(() => {
			running = null;
			schedule();
		});
	}

	// Each retry in a row waits twice as long as the last, so a source that
	// keeps failing is not read in a loop, and new writes are not held up.
	function retryLater(failed: Changes): void {
		if (isEmpty(failed)) {
			if (retryTimer === null) retries = 0;
			return;
		}
		addAll(retry, failed);
		if (retryTimer !== null || closed) return;
		retries++;
		retryTimer = setTimeout(
			() => {
				retryTimer = null;
				addAll(changes, retry);
				retry = noChanges();
				schedule();
			},
			Math.min(debounceMs * 2 ** retries, maxRetryMs),
		);
	}

	const isKnown = (root: RepoRoot) =>
		context.repos.some((repo) => repo.root === root);

	async function claudeFolderRoots(file: string): Promise<RepoRoot[]> {
		const [folder] = path.relative(dirs.claudeProjects, file).split(path.sep);
		if (folder === undefined || folder === "" || folder === "..") return [];
		const root = await rootOf(claudeRoots, folder, () => claudeCwd(file));
		if (root !== null) return [root];
		// The folder it ran in is gone, as a removed t3code worktree's is. Its
		// name still starts with the repo's or the t3code worktree folder's.
		return context.repos
			.filter(({ root }) =>
				[root, path.join(home, ".t3", "worktrees", path.basename(root))].some(
					(dir) =>
						folder === slugOf(dir) || folder.startsWith(`${slugOf(dir)}-`),
				),
			)
			.map((repo) => repo.root);
	}

	// The repos of t3code's workspaces, or null when they cannot be listed.
	async function t3NewRoots(): Promise<RepoRoot[] | null> {
		let workspaces: string[];
		try {
			workspaces = t3Workspaces(dirs.t3Database);
		} catch (error) {
			log(`Cannot list t3code projects: ${(error as Error).message}`);
			return null;
		}
		const roots: RepoRoot[] = [];
		for (const ws of workspaces) {
			const root = await rootOf(t3Roots, ws, () => ws);
			if (root !== null) roots.push(root);
		}
		return roots;
	}

	// Reads `batch` and returns the changes it could not read.
	async function read(batch: Changes): Promise<Changes> {
		const failed: IngestReport[] = [];
		let t3Unlisted = false;
		const work = new Map<RepoRoot, Set<Source>>();
		const found = new Set<RepoRoot>();
		const add = (root: RepoRoot, source: Source) => {
			if (!isKnown(root)) found.add(root);
			else work.set(root, (work.get(root) ?? new Set()).add(source));
		};
		for (const source of batch.all)
			for (const { root } of context.repos) add(root, source);
		for (const file of batch.claude)
			for (const root of await claudeFolderRoots(file)) add(root, "claude");
		for (const file of batch.codex) {
			const root = await rootOf(codexRoots, file, () => codexCwd(file));
			if (root !== null) add(root, "codex");
		}
		if (batch.all.has("t3")) {
			const t3 = await t3NewRoots();
			t3Unlisted = t3 === null;
			for (const root of t3 ?? []) add(root, "t3");
		}
		for (const root of batch.git) add(root, "git");

		if (found.size > 0) {
			const known = context.repos.map((repo) => repo.root);
			// New repos go last, so the ids of the repos a page shows stay put.
			context.repos = await loadRepos([...known, ...found], mapsDir);
			for (const root of found) {
				work.set(root, new Set(adapters.map((a) => a.source)));
				watchRepo(root);
			}
		}

		const changed = await Promise.all(
			[...work].map(async ([root, sources]) => {
				const reports = await ingest(
					context.store,
					[root],
					adapters.filter((a) => sources.has(a.source)),
				);
				for (const report of reports)
					if (!report.ok) {
						log(formatReport(report));
						failed.push(report);
					}
				let refsMoved = false;
				if (sources.has("git")) {
					const refs = await readRefs(root);
					const repo = context.repos.find((r) => r.root === root);
					refsMoved = JSON.stringify(repo?.refs) !== JSON.stringify(refs);
					if (refsMoved)
						context.repos = context.repos.map((r) =>
							r.root === root ? { ...r, refs } : r,
						);
				}
				const wrote = reports.some(
					(r) => r.ok && r.written.inserted + r.written.updated > 0,
				);
				return wrote || refsMoved ? [root] : [];
			}),
		);
		const again = unread(failed);
		if (t3Unlisted) again.all.add("t3");
		if (closed) return again;
		if (found.size > 0) hub.publish({ type: "repos" });
		for (const root of changed.flat()) {
			const repo = context.repos.find((r) => r.root === root);
			if (repo !== undefined && !found.has(root))
				hub.publish({ type: "repo", id: repo.id });
		}
		return again;
	}

	watch(dirs.claudeProjects, true, (file) => {
		if (file === null) changes.all.add("claude");
		else if (file.endsWith(".jsonl")) changes.claude.add(file);
	});
	for (const sub of ["sessions", "archived_sessions"])
		watch(path.join(dirs.codexHome, sub), true, (file) => {
			if (file === null) changes.all.add("codex");
			else if (file.endsWith(".jsonl")) changes.codex.add(file);
		});
	// Codex keeps session titles here.
	watch(dirs.codexHome, false, (file) => {
		if (file === null || path.basename(file) === "session_index.jsonl")
			changes.all.add("codex");
	});
	const t3Files = new Set(
		["", "-wal"].map((s) => `${path.basename(dirs.t3Database)}${s}`),
	);
	watch(path.dirname(dirs.t3Database), false, (file) => {
		if (file === null || t3Files.has(path.basename(file)))
			changes.all.add("t3");
	});
	for (const root of roots) watchRepo(root);

	// The startup read starts after every watcher, so a write it misses still
	// raises an event. Live reads wait for it as they wait for each other.
	const ready = ingest(context.store, roots, adapters).then(async (reports) => {
		context.repos = await loadRepos(roots, mapsDir);
		return reports;
	});
	// A startup that throws reaches the caller through `ready`.
	track(ready.then(unread, noChanges));

	// GitHub has no local file to watch, so it is read on a timer, and only
	// while a page is open to show what it finds.
	const poll = setInterval(
		() => {
			if (hub.size === 0 || Date.now() - githubAt < githubEveryMs) return;
			githubAt = Date.now();
			changes.all.add("github");
			schedule();
		},
		Math.min(githubEveryMs, 30_000),
	);
	poll.unref();

	return {
		ready,
		async close() {
			closed = true;
			clearInterval(poll);
			if (timer !== null) clearTimeout(timer);
			if (retryTimer !== null) clearTimeout(retryTimer);
			for (const watcher of watchers.values()) watcher.close();
			watchers.clear();
			await running;
		},
	};
}
