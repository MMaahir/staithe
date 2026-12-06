import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { copyClaudeFixture } from "../test/claude-fixture.ts";
import { createAdapter } from "./adapters/claude.ts";
import { RepoRoot } from "./domain/events.ts";
import { openStore } from "./index/store.ts";
import { ingest } from "./ingest.ts";
import type { LiveMessage } from "./server/events.ts";
import { loadRepos } from "./server/repos.ts";
import { watchSources } from "./watch.ts";

const repo = RepoRoot.parse("/work/demo");
const debounceMs = 50;

const editLine = JSON.stringify({
	type: "assistant",
	uuid: "a-live",
	timestamp: "2026-11-21T08:01:00.000Z",
	cwd: "/work/demo",
	sessionId: "session-two",
	message: {
		role: "assistant",
		content: [
			{
				type: "tool_use",
				id: "toolu_live",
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

async function watching() {
	const { claudeDir, projectsDir } = copyClaudeFixture();
	const adapter = createAdapter({ projectsDir });
	const store = openStore({ file: ":memory:" });
	await ingest(store, [repo], [adapter]);
	const messages: LiveMessage[] = [];
	const logged: string[] = [];
	const watcher = watchSources({
		context: { store, repos: await loadRepos([repo], null) },
		hub: { size: 0, publish: (m) => messages.push(m) },
		mapsDir: null,
		dirs: {
			claudeProjects: projectsDir,
			codexHome: path.join(claudeDir, "no-codex"),
			t3Database: path.join(claudeDir, "no-t3", "statev2.sqlite"),
		},
		adapters: [adapter],
		debounceMs,
		maxWaitMs: debounceMs * 4,
		log: (line) => logged.push(line),
	});
	// FSEvents can deliver the fixture copy's own writes after the watch starts.
	await sleep(debounceMs * 6);
	return { projectsDir, store, messages, logged, watcher };
}

const eventCount = (store: ReturnType<typeof openStore>) =>
	store.counts({ repo }).reduce((sum, c) => sum + c.count, 0);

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

	fs.appendFileSync(
		path.join(projectsDir, "-work-demo", "session-two.jsonl"),
		`${editLine}\n`,
	);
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
	fs.appendFileSync(
		path.join(projectsDir, "-work-demo", "session-two.jsonl"),
		`${editLine}\n`,
	);
	await sleep(debounceMs * 6);
	assert.equal(eventCount(store), before);
	assert.deepEqual(messages, []);
});
