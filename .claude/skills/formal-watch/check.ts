// Model-checks Staithe's live refresh with TLC. See SKILL.md.
//   node .claude/skills/formal-watch/check.ts [--repo <checkout>]
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const TLA_VERSION = "1.7.4";
const TLA_URL = `https://github.com/tlaplus/tlaplus/releases/download/v${TLA_VERSION}/tla2tools.jar`;
const TLA_SHA256 =
	"936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
// The commit whose covered code the model was last confirmed against.
const SYNC_COMMIT = "eff9c811632aba156657146261e84ca33db8393f";

// Each config, and what TLC must report for it: "pass" or the property that
// breaks. A finding is a break in the current code; a mutant is a broken
// variant that proves the check can fail.
const runs = [
	{ cfg: "live.cfg", expect: "pass", why: "live refresh after serve starts" },
	{ cfg: "live-two-repos.cfg", expect: "pass", why: "two known repos" },
	{ cfg: "startup.cfg", expect: "pass", why: "writes while serve starts" },
	{ cfg: "new-repo.cfg", expect: "pass", why: "git init after a first line" },
	{ cfg: "read-fails.cfg", expect: "pass", why: "one adapter read throws" },
	{
		cfg: "mutant-no-reschedule.cfg",
		expect: "ChangesScheduled",
		why: "mutant: no schedule() in track's .finally",
	},
	{
		cfg: "mutant-stamp-after-read.cfg",
		expect: "CursorNeverAhead",
		why: "mutant: stamp after readTranscript",
	},
	{
		cfg: "mutant-watch-after-start.cfg",
		expect: "LiveRefresh",
		why: "mutant: watchers after the startup read",
	},
	{
		cfg: "mutant-cache-null.cfg",
		expect: "LiveRefresh",
		why: "mutant: cache a folder outside any repo",
	},
	{
		cfg: "mutant-no-retry.cfg",
		expect: "LiveRefresh",
		why: "mutant: drop what a read failed on",
	},
] as const;

// Code the model describes. Each pattern list must match in order, each part
// within `window` characters of the one before it. A miss means the code no
// longer has the shape the named model steps assume.
const facts: {
	file: string;
	model: string;
	claim: string;
	parts: RegExp[];
	window?: number;
}[] = [
	{
		file: "src/watch.ts",
		model: "Deliver",
		claim: "a watch callback adds to `changes`, then calls schedule()",
		parts: [
			/fs\.watch\(dir, \{ recursive \}, \(_, file\) => \{/,
			/onChange\(file === null \? null : path\.join\(dir, file\)\);/,
			/schedule\(\);/,
		],
	},
	{
		file: "src/watch.ts",
		model: "Schedule",
		claim: "schedule() arms the timer only while `changes` is not empty",
		parts: [
			/function schedule\(\): void \{/,
			/if \(closed \|\| isEmpty\(changes\)\) return;/,
			/timer = setTimeout\(flush, wait\);/,
		],
	},
	{
		file: "src/watch.ts",
		model: "Flush, Publish",
		claim:
			"flush returns while a read runs, swaps `changes` before read(batch), and track's .finally calls schedule() after retryLater",
		parts: [
			/function flush\(\): void \{/,
			/timer = null;/,
			/if \(running !== null \|\| closed\) return;/,
			/const batch = changes;/,
			/changes = noChanges\(\);/,
			/track\(/,
			/read\(batch\)\.catch\(/,
			/return batch;/,
			/function track\(work: Promise<Changes>\): void \{/,
			/running = work\.then\(retryLater\)\.finally\(\(\) => \{/,
			/running = null;/,
			/schedule\(\);/,
		],
	},
	{
		file: "src/watch.ts",
		model: "Publish, StartLoad, Retry",
		claim:
			"retryLater keeps what a read failed on, and its timer adds it to `changes`, then calls schedule()",
		parts: [
			/function retryLater\(failed: Changes\): void \{/,
			/addAll\(retry, failed\);/,
			/retryTimer = setTimeout\(/,
			/retryTimer = null;/,
			/addAll\(changes, retry\);/,
			/retry = noChanges\(\);/,
			/schedule\(\);/,
		],
	},
	{
		file: "src/watch.ts",
		model: "AdapterRead (Again)",
		claim:
			"unread reads a failed git source again for its repo and any other source for every known repo, and read() returns it",
		parts: [
			/function unread\(reports: readonly IngestReport\[\]\): Changes \{/,
			/if \(report\.ok \|\| report\.source === "github"\) continue;/,
			/else if \(report\.source === "git"\) again\.git\.add\(report\.repo\);/,
			/else again\.all\.add\(report\.source\);/,
		],
	},
	{
		file: "src/watch.ts",
		model: "AdapterRead, Publish",
		claim: "read() collects each failed report and returns unread() of them",
		parts: [
			/if \(!report\.ok\) \{/,
			/failed\.push\(report\);/,
			/const again = unread\(failed\);/,
			/return again;/,
		],
		window: 1500,
	},
	{
		file: "src/watch.ts",
		model: "Route",
		claim:
			"rootOf caches mainRepoRoot only when it finds a root, so a folder outside any repo is looked up again",
		parts: [
			/async function rootOf\(/,
			/const cached = cache\.get\(key\);/,
			/if \(cached !== undefined\) return cached;/,
			/const root = dir === null \? null : await mainRepoRoot\(dir\);/,
			/if \(root !== null\) cache\.set\(key, root\);/,
		],
	},
	{
		file: "src/watch.ts",
		model: "Route",
		claim:
			"claudeFolderRoots takes a project folder's root from rootOf, then falls back to known repos",
		parts: [
			/async function claudeFolderRoots\(/,
			/const root = await rootOf\(claudeRoots, folder, \(\) => claudeCwd\(file\)\);/,
			/if \(root !== null\) return \[root\];/,
			/return context\.repos/,
		],
	},
	{
		file: "src/watch.ts",
		model: "Load",
		claim:
			"found repos: loadRepos, then every source and watchRepo, before the ingest starts",
		parts: [
			/if \(found\.size > 0\) \{/,
			/context\.repos = await loadRepos\(\[\.\.\.known, \.\.\.found\], mapsDir\);/,
			/work\.set\(root, new Set\(adapters\.map\(\(a\) => a\.source\)\)\);/,
			/watchRepo\(root\);/,
			/await ingest\(/,
		],
		window: 800,
	},
	{
		file: "src/watch.ts",
		model: "RefsRead, RefsUpdate, StoreWrite",
		claim:
			"read() calls readRefs after a git ingest and marks a repo changed when events were written or refs moved",
		parts: [
			/if \(sources\.has\("git"\)\) \{/,
			/const refs = await readRefs\(root\);/,
			/refsMoved = JSON\.stringify\(repo\?\.refs\) !== JSON\.stringify\(refs\);/,
			/r\.ok && r\.written\.inserted \+ r\.written\.updated > 0/,
		],
		window: 800,
	},
	{
		file: "src/watch.ts",
		model: "Publish",
		claim:
			"read() ends with a `repos` message for found repos and a `repo` message per changed repo",
		parts: [
			/if \(found\.size > 0\) hub\.publish\(\{ type: "repos" \}\);/,
			/hub\.publish\(\{ type: "repo", id: repo\.id \}\);/,
		],
	},
	{
		file: "src/watch.ts",
		model: "AppendLine, WriteT3, Commit, MoveRef",
		claim:
			"watchers cover the Claude Code projects folder, the t3code database folder, and each known repo's .git",
		parts: [
			/watch\(dirs\.claudeProjects, true,/,
			/watch\(path\.dirname\(dirs\.t3Database\), false,/,
			/for \(const root of roots\) watchRepo\(root\);/,
		],
		window: 1200,
	},
	{
		file: "src/watch.ts",
		model: "Init (StartAtServe), StartLoad",
		claim:
			"after its watchers, watchSources reads every root, then loadRepos, as the running read through track()",
		parts: [
			/for \(const root of roots\) watchRepo\(root\);/,
			/const ready = ingest\(context\.store, roots, adapters\)/,
			/context\.repos = await loadRepos\(roots, mapsDir\);/,
			/track\(ready\.then\(unread, noChanges\)\);/,
		],
	},
	{
		file: "src/ingest.ts",
		model: "AdapterRead, StoreWrite",
		claim:
			"ingest reads the cursor, awaits adapter.read, then store.write with the new cursor; a throw skips the write",
		parts: [
			/const result = await adapter\.read\(\{/,
			/cursor: store\.cursor\(\{ repo, source \}\),/,
			/const written = store\.write\(/,
			/\{ cursor: \{ repo, source, value: result\.cursor \} \}/,
			/\} catch \(error\) \{/,
		],
	},
	{
		file: "src/index/store.ts",
		model: "StoreWrite",
		claim: "store.write upserts events and the cursor in one transaction",
		parts: [
			/return transaction\(db, \(\) => \{/,
			/upsertEvent\.run\(/,
			/if \(cursor\) upsertCursor\.run\(cursor\.repo, cursor\.source, cursor\.value\);/,
		],
		window: 1500,
	},
	{
		file: "src/index/transaction.ts",
		model: "StoreWrite",
		claim: "transaction() commits all of its work or rolls all of it back",
		parts: [
			/db\.exec\("BEGIN IMMEDIATE"\);/,
			/const result = work\(\);/,
			/db\.exec\("COMMIT"\);/,
			/db\.exec\("ROLLBACK"\);/,
		],
	},
	{
		file: "src/server/repos.ts",
		model: "Load, StartLoad",
		claim: "loadRepos reads every repo's refs with readRefs",
		parts: [
			/export async function loadRepos\(/,
			/refs: await readRefs\(root\),/,
		],
		window: 600,
	},
	{
		file: "src/adapters/claude.ts",
		model: "ClaudeStat, ClaudeRead, ClaudeWrite",
		claim:
			"the claude adapter stats a transcript, skips it on an equal stamp, then reads it",
		parts: [
			/const \{ size, mtimeMs \} = fs\.statSync\(path\.join\(projectsDir, file\)\);/,
			/next\[file\] = \{ size, mtimeMs \};/,
			/if \(prev\?\.size === size && prev\.mtimeMs === mtimeMs\) continue;/,
			/readTranscript\(repo, workspaces, transcript\)/,
		],
	},
	{
		file: "src/adapters/codex.ts",
		model: "ClaudeStat, ClaudeRead, ClaudeWrite",
		claim:
			"the codex adapter stamps session_index.jsonl and each session file before it reads them, and skips a file on an equal stamp",
		parts: [
			/const indexStamp = await stampOf\(indexFile\);/,
			/await readTitles\(indexFile\)/,
			/const stamp = await stampOf\(file\);/,
			/next\[file\] = stamp;/,
			/sameStamp\(previous\[file\], stamp\)\) continue;/,
			/readSessionText\(file\)|fs\.readFile\(file, "utf8"\)/,
		],
		window: 800,
	},
	{
		file: "src/adapters/t3.ts",
		model: "T3Read, T3Write",
		claim: "the t3 adapter reads the database whole and keeps no cursor",
		parts: [
			/return \{ events: \[\.\.\.events, \.\.\.edits\], cursor: null, skipped \};/,
		],
	},
	{
		file: "src/adapters/git.ts",
		model: "GitLog, GitWrite",
		claim: "the git adapter reads the whole log and keeps no cursor",
		parts: [/return \{ \.\.\.parseLog\(repo, output\), cursor: null \};/],
	},
	{
		file: "src/server/events.ts",
		model: "Publish",
		claim: "publish writes the message to every open /api/events stream",
		parts: [
			/publish\(message: LiveMessage\): void \{/,
			/for \(const res of clients\) res\.write\(frame\);/,
		],
	},
	{
		file: "ui/live.ts",
		model: "Publish (stale)",
		claim: "a page refetches on `repos` and on a `repo` message for its repo",
		parts: [
			/message\.type === "repos" \|\| repoId === null \|\| message\.id === repoId/,
			/onChange\(\);/,
		],
	},
	{
		file: "src/cli.ts",
		model: "Init (StartAtServe), StartLoad",
		claim:
			"serve starts watchSources, waits for its startup read, then starts the server",
		parts: [
			/watchSources\(\{ context, hub: events, mapsDir, roots \}\)/,
			/await report\(watcher\.ready/,
			/await startServer\(context, events, port\)/,
		],
	},
];

function inOrder(text: string, parts: RegExp[], window: number): boolean {
	let at = -1;
	for (const part of parts) {
		const re = new RegExp(part.source, "g");
		re.lastIndex = Math.max(at, 0);
		const match = re.exec(text);
		if (match === null || (at >= 0 && match.index - at > window)) return false;
		at = match.index + match[0].length;
	}
	return true;
}

function git(repo: string, args: string[]): string | null {
	const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
	return r.status === 0 ? r.stdout.trim() : null;
}

function findJava(): { java: string; version: string } | null {
	const candidates = [
		process.env.JAVA,
		process.env.JAVA_HOME && path.join(process.env.JAVA_HOME, "bin", "java"),
		"/opt/homebrew/opt/openjdk/bin/java",
		"/usr/local/opt/openjdk/bin/java",
		"java",
	];
	for (const java of candidates) {
		if (!java) continue;
		const r = spawnSync(java, ["-version"], { encoding: "utf8" });
		if (r.status === 0)
			return { java, version: r.stderr.split("\n")[0] ?? "unknown" };
	}
	return null;
}

const sha256 = (file: string) =>
	createHash("sha256").update(fs.readFileSync(file)).digest("hex");

async function pinnedJar(): Promise<string> {
	const dir = path.join(
		process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache"),
		"staithe-formal",
	);
	const jar = path.join(dir, `tla2tools-${TLA_VERSION}.jar`);
	if (!fs.existsSync(jar)) {
		console.log(`Downloading tla2tools.jar ${TLA_VERSION} to ${jar}`);
		const res = await fetch(TLA_URL);
		if (!res.ok) throw new Error(`Cannot download ${TLA_URL}: ${res.status}`);
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(`${jar}.part`, Buffer.from(await res.arrayBuffer()));
		fs.renameSync(`${jar}.part`, jar);
	}
	if (sha256(jar) !== TLA_SHA256)
		throw new Error(
			`${jar} does not match the pinned sha256 ${TLA_SHA256}. Delete it to download it again.`,
		);
	return jar;
}

function verdictOf(output: string): string {
	if (/Model checking completed\. No error has been found\./.test(output))
		return "pass";
	const invariant = /Error: Invariant (\w+) is violated/.exec(output);
	if (invariant?.[1] !== undefined) return invariant[1];
	if (/Error: Temporal properties were violated/.test(output))
		return "LiveRefresh";
	return "error";
}

const { values } = parseArgs({ options: { repo: { type: "string" } } });
const skillDir = import.meta.dirname;
const repo = path.resolve(
	values.repo ??
		git(skillDir, ["rev-parse", "--show-toplevel"]) ??
		path.join(skillDir, "..", "..", ".."),
);
const head = git(repo, ["rev-parse", "--short", "HEAD"]) ?? "unknown";
console.log(`formal-watch: ${repo} at ${head}`);

if (!fs.existsSync(path.join(repo, "src", "watch.ts"))) {
	console.log(
		"Not applicable: src/watch.ts does not exist here. Live refresh arrives with c0641e3 feat(watch) (PR 14).",
	);
	process.exit(0);
}

let ok = true;
console.log("\nCode the model describes:");
for (const fact of facts) {
	const file = path.join(repo, fact.file);
	const holds =
		fs.existsSync(file) &&
		inOrder(fs.readFileSync(file, "utf8"), fact.parts, fact.window ?? 400);
	if (!holds) ok = false;
	console.log(
		`  ${holds ? "ok   " : "DRIFT"} ${fact.file}: ${fact.claim} [${fact.model}]`,
	);
}
const covered = [...new Set(facts.map((f) => f.file))];
const differ = git(repo, [
	"diff",
	"--name-only",
	SYNC_COMMIT,
	"--",
	...covered,
]);
console.log(
	differ === null
		? `\nSync commit ${SYNC_COMMIT} is not in this checkout.`
		: `\nCovered files that differ from sync commit ${SYNC_COMMIT}: ${differ.split("\n").filter(Boolean).join(", ") || "none"}`,
);

const java = findJava();
if (java === null) {
	console.log(
		"\nNo Java runtime. Install one (macOS: brew install openjdk) or set JAVA to a java binary.",
	);
	process.exit(2);
}
const jar = await pinnedJar();
const work = fs.mkdtempSync(path.join(os.tmpdir(), "formal-watch-"));
for (const name of fs.readdirSync(skillDir))
	if (/\.(tla|cfg)$/.test(name))
		fs.copyFileSync(path.join(skillDir, name), path.join(work, name));

console.log(`\nTLC ${TLA_VERSION} on ${java.version}. Output in ${work}`);
for (const run of runs) {
	const spec = run.cfg.startsWith("mutant-")
		? "Mutants.tla"
		: "LiveRefresh.tla";
	const started = performance.now();
	const r = spawnSync(
		java.java,
		[
			"-XX:+UseParallelGC",
			"-cp",
			jar,
			"tlc2.TLC",
			"-workers",
			"auto",
			"-config",
			run.cfg,
			"-metadir",
			path.join(work, `states-${run.cfg}`),
			spec,
		],
		{ cwd: work, encoding: "utf8", maxBuffer: 1 << 28 },
	);
	const output = `${r.stdout}${r.stderr}`;
	fs.writeFileSync(path.join(work, `${run.cfg}.out`), output);
	const verdict = verdictOf(output);
	// TLC prints progress lines too; the last count is the final one.
	const found = [...output.matchAll(/([\d,]+) distinct states found/g)].at(
		-1,
	)?.[1];
	const states =
		found === undefined
			? "?"
			: Number(found.replaceAll(",", "")).toLocaleString("en-US");
	const seconds = ((performance.now() - started) / 1000).toFixed(1);
	const matches = verdict === run.expect;
	if (!matches) ok = false;
	const shown = verdict === "pass" ? "pass" : `breaks ${verdict}`;
	console.log(
		`  ${matches ? "ok   " : "WRONG"} ${run.cfg.padEnd(28)} ${shown.padEnd(24)} ${states} states, ${seconds} s (${run.why})`,
	);
	if (!matches)
		console.log(
			`        expected ${run.expect === "pass" ? "a pass" : `a break of ${run.expect}`}. TLC output: ${path.join(work, `${run.cfg}.out`)}. Read it with /statechart on ${spec} and ${run.cfg}.`,
		);
}

console.log(
	ok
		? "\nResult: the model describes this code, live refresh holds in it, and the findings and mutants fail as recorded."
		: "\nResult: NOT VERIFIED. See DRIFT and WRONG lines, then SKILL.md.",
);
process.exit(ok ? 0 : 1);
