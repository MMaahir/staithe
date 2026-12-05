import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { repo } from "../../test/examples.ts";
import {
	type EventKind,
	type EventOfKind,
	RepoRoot,
	SourceEvent,
} from "../domain/events.ts";
import { createAdapter } from "./codex.ts";

const demo = RepoRoot.parse(repo);
const fixtures = fileURLToPath(
	new URL("../../test/fixtures/codex", import.meta.url),
);
const CURRENT = "0190c0de-0000-7000-8000-000000000001";
const OLD = "0190c0de-0000-7000-8000-000000000002";
const SUB = "0190c0de-0000-7000-8000-000000000003";

function copyFixtures(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "staithe-codex-"));
	fs.cpSync(fixtures, dir, { recursive: true });
	return dir;
}

const readAll = (sessionsDir = path.join(fixtures, "sessions")) =>
	createAdapter({ sessionsDir }).read({ repo: demo, cursor: null });

const ofKind = <K extends EventKind>(
	events: SourceEvent[],
	kind: K,
): EventOfKind<K>[] =>
	events.filter((e): e is EventOfKind<K> => e.kind === kind);

test("reads sessions whose cwd is the repo or inside it", async () => {
	const { events } = await readAll();
	assert.deepEqual(
		ofKind(events, "session").map(({ ref, at, title, branch }) => ({
			id: ref.nativeId,
			at,
			title,
			branch,
		})),
		[
			{ id: OLD, at: "2025-08-14T09:00:00.000Z", title: null, branch: "main" },
			{
				id: CURRENT,
				at: "2026-11-30T10:00:00.000Z",
				title: "Block LAN traffic",
				branch: "firewall",
			},
			{ id: SUB, at: "2026-12-01T08:00:00.000Z", title: null, branch: null },
		],
	);
});

test("emits each real user prompt once and skips injected context", async () => {
	const { events } = await readAll();
	assert.deepEqual(
		ofKind(events, "prompt").map((p) => [
			p.session.nativeId,
			p.ref.nativeId,
			p.text,
		]),
		[
			[OLD, `${OLD}:4`, "Rename the deploy script."],
			[CURRENT, "msg_c1", "Block traffic to the LAN from the agent container."],
			[CURRENT, "msg_c2", "Also drop the old iptables role."],
			[SUB, "msg_s1", "Add a health check route."],
		],
	);
});

test("emits edits from apply_patch in exec code, custom tools, and shell calls", async () => {
	const { events } = await readAll();
	assert.deepEqual(
		ofKind(events, "edit").map((e) => [
			e.ref.nativeId,
			e.target,
			e.prompt?.nativeId ?? null,
		]),
		[
			[
				"call_o1:/work/demo/scripts/deploy.sh",
				{ kind: "repo", path: "scripts/deploy.sh" },
				`${OLD}:4`,
			],
			[
				"call_o2:/work/demo/docs/release.md",
				{ kind: "repo", path: "docs/release.md" },
				`${OLD}:4`,
			],
			[
				"call_c1:/work/demo/ansible/roles/nftables/tasks/main.yml",
				{ kind: "repo", path: "ansible/roles/nftables/tasks/main.yml" },
				"msg_c1",
			],
			[
				"call_c1:/work/demo/ansible/roles/nftables/files/lan.nft",
				{ kind: "repo", path: "ansible/roles/nftables/files/lan.nft" },
				"msg_c1",
			],
			[
				"call_c1:/tmp/scratch/notes.md",
				{ kind: "outside", absPath: "/tmp/scratch/notes.md", role: "other" },
				"msg_c1",
			],
			[
				"call_c2:/work/demo/ansible/roles/iptables/tasks/main.yml",
				{ kind: "repo", path: "ansible/roles/iptables/tasks/main.yml" },
				"msg_c2",
			],
			[
				"call_c3:/work/demo/ansible/site.yml",
				{ kind: "repo", path: "ansible/site.yml" },
				"msg_c2",
			],
			[
				"call_s1:/work/demo/packages/api/src/health.ts",
				{ kind: "repo", path: "packages/api/src/health.ts" },
				"msg_s1",
			],
		],
	);
});

test("an edit carries its file's hunk with JavaScript escapes resolved", async () => {
	const { events } = await readAll();
	const diffOf = (nativeId: string) =>
		ofKind(events, "edit").find((e) => e.ref.nativeId === nativeId)?.diff;
	assert.equal(
		diffOf("call_c1:/work/demo/ansible/roles/nftables/files/lan.nft"),
		[
			"*** Add File: /work/demo/ansible/roles/nftables/files/lan.nft",
			"+table inet lan {",
			`+  chain output { ip daddr \${LAN} drop }`,
			"+}",
		].join("\n"),
	);
	assert.equal(
		diffOf("call_c2:/work/demo/ansible/roles/iptables/tasks/main.yml"),
		"*** Delete File: ansible/roles/iptables/tasks/main.yml",
	);
	assert.equal(
		diffOf("call_o1:/work/demo/scripts/deploy.sh"),
		[
			"*** Update File: scripts/deploy.sh",
			"*** Move to: scripts/release.sh",
			"@@",
			"-echo deploy",
			"+echo release",
		].join("\n"),
	);
});

test("every event matches the schema and malformed lines are counted", async () => {
	const { events, skipped } = await readAll();
	for (const event of events) assert.deepEqual(SourceEvent.parse(event), event);
	assert.equal(skipped, 1);
});

test("a second read with the cursor skips unchanged files", async () => {
	const dir = copyFixtures();
	const adapter = createAdapter({ sessionsDir: path.join(dir, "sessions") });
	const first = await adapter.read({ repo: demo, cursor: null });
	const second = await adapter.read({ repo: demo, cursor: first.cursor });
	assert.deepEqual(second.events, []);

	const sub = path.join(
		dir,
		`sessions/2026/12/01/rollout-2026-12-01T08-00-00-${SUB}.jsonl`,
	);
	fs.appendFileSync(
		sub,
		`${JSON.stringify({
			timestamp: "2026-12-01T08:05:00.000Z",
			type: "response_item",
			payload: {
				type: "message",
				id: "msg_s2",
				role: "user",
				content: [{ type: "input_text", text: "Now add a test." }],
			},
		})}\n`,
	);
	const third = await adapter.read({ repo: demo, cursor: second.cursor });
	assert.deepEqual(
		third.events.map((e) => [e.kind, "ref" in e ? e.ref.nativeId : null]),
		[
			["session", SUB],
			["prompt", "msg_s1"],
			["prompt", "msg_s2"],
			["edit", "call_s1:/work/demo/packages/api/src/health.ts"],
		],
	);
});

test("a renamed thread rereads every session to update its title", async () => {
	const dir = copyFixtures();
	const adapter = createAdapter({ sessionsDir: path.join(dir, "sessions") });
	const first = await adapter.read({ repo: demo, cursor: null });
	fs.appendFileSync(
		path.join(dir, "session_index.jsonl"),
		`${JSON.stringify({ id: SUB, thread_name: "Health check", updated_at: "2026-12-01T09:00:00Z" })}\n`,
	);
	const second = await adapter.read({ repo: demo, cursor: first.cursor });
	assert.deepEqual(
		ofKind(second.events, "session").map((s) => [s.ref.nativeId, s.title]),
		[
			[OLD, null],
			[CURRENT, "Block LAN traffic"],
			[SUB, "Health check"],
		],
	);
});

test("a missing sessions folder reads as empty", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "staithe-codex-"));
	const result = await readAll(path.join(dir, "sessions"));
	assert.deepEqual(result.events, []);
	assert.equal(result.skipped, 0);
});
