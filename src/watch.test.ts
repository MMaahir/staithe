import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { copyClaudeFixture } from "../test/claude-fixture.ts";
import type { Adapter } from "./adapters/adapter.ts";
import { createAdapter, slugOf } from "./adapters/claude.ts";
import { RepoRoot } from "./domain/events.ts";
import { openStore } from "./index/store.ts";
import type { LiveMessage } from "./server/events.ts";
import type { Context } from "./server/routes.ts";
import { watchSources } from "./watch.ts";

const repo = RepoRoot.parse("/work/demo");
const debounceMs = 50;

const editLine = (id = "toolu_live") =>
	JSON.stringify({
		type: "assistant",
		uuid: `a-${id}`,
		timestamp: "2026-11-21T08:01:00.000Z",
		cwd: "/work/demo",
		sessionId: "session-two",
		message: {
			role: "assistant",
			content: [
				{
					type: "tool_use",
					id,
					name: "Edit",
					input: {
						file_path: "/work/demo/README.md",
						old_string: "old",
						new_string: "new",
					},
				},
			],
		},
	});

const transcriptIn = (projectsDir: string) =>
	path.join(projectsDir, "-work-demo", "session-two.jsonl");

// Watches the Claude Code fixture the way `serve` does. `wrap` can swap the
// claude adapter for one that misbehaves.
async function watching(
	wrap = (adapter: Adapter, _projectsDir: string): Adapter => adapter,
) {
	const { claudeDir, projectsDir } = copyClaudeFixture();
	const store = openStore({ file: ":memory:" });
	const messages: LiveMessage[] = [];
	const logged: string[] = [];
	const watcher = watchSources({
		context: { store, repos: [] },
		hub: { size: 0, publish: (m) => messages.push(m) },
		mapsDir: null,
		roots: [repo],
		dirs: {
			claudeProjects: projectsDir,
			codexHome: path.join(claudeDir, "no-codex"),
			t3Database: path.join(claudeDir, "no-t3", "statev2.sqlite"),
		},
		adapters: [wrap(createAdapter({ projectsDir }), projectsDir)],
		debounceMs,
		maxWaitMs: debounceMs * 4,
		log: (line) => logged.push(line),
	});
	await watcher.ready;
	// FSEvents can deliver the fixture copy's own writes after the watch starts.
	await sleep(debounceMs * 6);
	return { projectsDir, store, messages, logged, watcher };
}

const eventCount = (store: ReturnType<typeof openStore>) =>
	store.counts({ repo }).reduce((sum, c) => sum + c.count, 0);

const hasEdit = (store: ReturnType<typeof openStore>, id: string) =>
	store.events({ repo, kind: "edit" }).some((e) => e.ref.nativeId === id);

async function until(done: () => boolean, ms = 5000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!done()) {
		if (Date.now() > deadline) throw new Error(`Not done in ${ms} ms.`);
		await sleep(10);
	}
}

test("appending a line to a transcript adds one event and sends one message", async () => {
	const { projectsDir, store, messages, watcher } = await watching();
	assert.deepEqual(messages, []);
	const before = eventCount(store);

	fs.appendFileSync(transcriptIn(projectsDir), `${editLine()}\n`);
	await until(() => messages.length > 0);
	await sleep(debounceMs * 6);
	await watcher.close();

	assert.equal(eventCount(store), before + 1);
	assert.deepEqual(
		store
			.events({ repo, kind: "edit" })
			.filter((e) => e.ref.nativeId === "toolu_live")
			.map((e) => e.target),
		[{ kind: "repo", path: "README.md" }],
	);
	assert.deepEqual(messages, [{ type: "repo", id: "demo" }]);
});

test("a removed projects folder stops nothing else and sends nothing", async () => {
	const { projectsDir, store, messages, watcher } = await watching();
	const before = eventCount(store);
	fs.rmSync(projectsDir, { recursive: true });
	await sleep(debounceMs * 6);
	await watcher.close();
	assert.equal(eventCount(store), before);
	assert.deepEqual(messages, []);
});

test("close stops reading changes", async () => {
	const { projectsDir, store, messages, watcher } = await watching();
	await watcher.close();
	const before = eventCount(store);
	fs.appendFileSync(transcriptIn(projectsDir), `${editLine()}\n`);
	await sleep(debounceMs * 6);
	assert.equal(eventCount(store), before);
	assert.deepEqual(messages, []);
});

// Throws in place of the next `failures` reads.
const failing =
	(failures: { left: number }) =>
	(adapter: Adapter): Adapter => ({
		source: adapter.source,
		async read(input) {
			if (failures.left > 0) {
				failures.left--;
				throw new Error("database is locked");
			}
			return adapter.read(input);
		},
	});

test("a source whose live read throws is read again", async () => {
	const failures = { left: 0 };
	const { projectsDir, store, messages, logged, watcher } = await watching(
		failing(failures),
	);
	failures.left = 1;
	fs.appendFileSync(transcriptIn(projectsDir), `${editLine()}\n`);
	await until(() => messages.length > 0);
	await watcher.close();

	assert.equal(failures.left, 0);
	assert.ok(hasEdit(store, "toolu_live"));
	assert.deepEqual(messages, [{ type: "repo", id: "demo" }]);
	assert.equal(logged.length, 1);
});

test("a source that keeps failing is read less and less often", async () => {
	const failures = { left: Number.POSITIVE_INFINITY };
	let reads = 0;
	const { watcher } = await watching((adapter) => {
		const inner = failing(failures)(adapter);
		return {
			source: inner.source,
			read: (input) => {
				reads++;
				return inner.read(input);
			},
		};
	});
	// 30 debounces after the startup read: retries come 2, 6, 14, and 30
	// debounces after it, plus a read the fixture copy's fs events can start.
	// Retrying every debounce would make 30.
	await sleep(debounceMs * 24);
	await watcher.close();
	assert.ok(reads >= 3 && reads <= 7, `${reads} reads`);
});

test("a line written during the startup read is read when startup ends", async () => {
	let startup = true;
	const { store, messages, watcher } = await watching(
		(adapter, projectsDir) => ({
			source: adapter.source,
			async read(input) {
				const result = await adapter.read(input);
				// The agent appends after the startup read took the transcript.
				if (startup) {
					startup = false;
					fs.appendFileSync(
						transcriptIn(projectsDir),
						`${editLine("toolu_startup")}\n`,
					);
					// Holds the startup read open well past the write, so a watcher
					// that starts after this read cannot be handed the write late.
					await sleep(debounceMs * 10);
				}
				return result;
			},
		}),
	);
	try {
		await until(() => hasEdit(store, "toolu_startup"));
	} finally {
		await watcher.close();
	}
	assert.deepEqual(messages, [{ type: "repo", id: "demo" }]);
});

test("a folder that becomes a git repo after its first line is found", async () => {
	const base = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "staithe-new-")),
	);
	const projectsDir = path.join(base, "claude", "projects");
	const proj = path.join(base, "proj");
	const transcript = path.join(projectsDir, slugOf(proj), "session-new.jsonl");
	fs.mkdirSync(proj);
	fs.mkdirSync(path.dirname(transcript), { recursive: true });
	const context: Context = {
		store: openStore({ file: ":memory:" }),
		repos: [],
	};
	const messages: LiveMessage[] = [];
	const watcher = watchSources({
		context,
		hub: { size: 0, publish: (m) => messages.push(m) },
		mapsDir: null,
		roots: [],
		dirs: {
			claudeProjects: projectsDir,
			codexHome: path.join(base, "no-codex"),
			t3Database: path.join(base, "no-t3", "statev2.sqlite"),
		},
		home: base,
		adapters: [createAdapter({ projectsDir, home: base })],
		debounceMs,
		maxWaitMs: debounceMs * 4,
		log: () => {},
	});
	await watcher.ready;
	const line = (id: string) =>
		`${editLine(id).replaceAll("/work/demo", proj)}\n`;

	fs.appendFileSync(transcript, line("toolu_first"));
	await sleep(debounceMs * 6);
	assert.equal(context.repos.length, 0);
	const git = (...args: string[]) =>
		execFileSync("git", ["-C", proj, ...args], { stdio: "ignore" });
	git("init", "-q", "-b", "main");
	fs.writeFileSync(path.join(proj, "README.md"), "new\n");
	git("add", ".");
	git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
	fs.appendFileSync(transcript, line("toolu_after_init"));
	await until(() => messages.length > 0);
	await watcher.close();

	assert.deepEqual(
		context.repos.map((r) => r.root),
		[proj],
	);
	assert.deepEqual(messages, [{ type: "repos" }]);
});
