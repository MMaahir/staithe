-- A made-up t3code statev2 database. The tables copy t3code's real columns.
-- `__T3__` stands for the folder that holds `userdata/` and `worktrees/`; the
-- test replaces it before it runs this script.

CREATE TABLE projection_projects (
	project_id TEXT PRIMARY KEY,
	title TEXT NOT NULL,
	workspace_root TEXT NOT NULL,
	scripts_json TEXT NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	deleted_at TEXT,
	default_model_selection_json TEXT,
	default_thread_env_mode TEXT,
	favicon_path TEXT,
	auto_pull INTEGER NOT NULL DEFAULT 0,
	project_icon_json TEXT,
	pinned_at TEXT,
	archived_at TEXT,
	has_custom_title INTEGER NOT NULL DEFAULT 0,
	tracked_folders_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE orchestration_v2_projection_threads (
	thread_id TEXT PRIMARY KEY,
	project_id TEXT NOT NULL,
	title TEXT NOT NULL,
	default_provider TEXT NOT NULL,
	runtime_mode TEXT NOT NULL,
	interaction_mode TEXT NOT NULL,
	active_provider_thread_id TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	archived_at TEXT,
	deleted_at TEXT,
	payload_json TEXT NOT NULL,
	provider_instance_id TEXT,
	fork_run_ids_json TEXT
);

CREATE TABLE orchestration_v2_projection_messages (
	message_id TEXT PRIMARY KEY,
	thread_id TEXT NOT NULL,
	run_id TEXT,
	node_id TEXT,
	role TEXT NOT NULL,
	streaming INTEGER NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	payload_json TEXT NOT NULL,
	search_text TEXT
);

CREATE TABLE orchestration_v2_projection_turn_items (
	turn_item_id TEXT PRIMARY KEY,
	thread_id TEXT NOT NULL,
	run_id TEXT,
	node_id TEXT,
	provider_thread_id TEXT,
	provider_turn_id TEXT,
	parent_item_id TEXT,
	ordinal INTEGER NOT NULL,
	type TEXT NOT NULL,
	status TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	payload_json TEXT NOT NULL,
	inline_work_output INTEGER NOT NULL DEFAULT 0
);

INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at) VALUES
	('project-demo', 'demo', '/work/demo', '[]', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', NULL),
	('project-demo-old', 'demo', '/work/demo', '[]', '2026-10-01T00:00:00.000Z', '2026-10-02T00:00:00.000Z', '2026-10-02T00:00:00.000Z'),
	('project-other', 'other', '/work/other', '[]', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', NULL);

INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, deleted_at, payload_json) VALUES
	('thread-firewall', 'project-demo', 'Lock down the sandbox network', 'claudeAgent', 'full-access', 'default', '2026-11-20T08:59:00.000Z', '2026-11-20T10:00:00.000Z', NULL,
		'{"id":"thread-firewall","title":"Lock down the sandbox network","branch":"firewall","worktreePath":null,"pullRequests":[{"repository":"example/demo","number":51,"url":"https://github.com/example/demo/pull/51"}]}'),
	('thread-keys', 'project-demo-old', 'Rotate the API keys', 'codex', 'full-access', 'default', '2026-10-01T12:00:00.000Z', '2026-10-01T13:00:00.000Z', NULL,
		'{"id":"thread-keys","title":"Rotate the API keys","branch":"t3/rotate-keys","worktreePath":"__T3__/worktrees/demo/t3-rotate","pullRequests":[]}'),
	('thread-deleted', 'project-demo', 'Deleted thread', 'claudeAgent', 'full-access', 'default', '2026-11-19T00:00:00.000Z', '2026-11-19T00:00:00.000Z', '2026-11-19T01:00:00.000Z',
		'{"id":"thread-deleted","title":"Deleted thread","branch":null,"worktreePath":null,"pullRequests":[]}'),
	('thread-other', 'project-other', 'Work in another repo', 'claudeAgent', 'full-access', 'default', '2026-11-20T00:00:00.000Z', '2026-11-20T00:00:00.000Z', NULL,
		'{"id":"thread-other","title":"Work in another repo","branch":"main","worktreePath":null,"pullRequests":[]}');

INSERT INTO orchestration_v2_projection_messages (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json, search_text) VALUES
	('msg-block', 'thread-firewall', 'run-1', 'user', 0, '2026-11-20T09:02:00.000Z', '2026-11-20T09:02:00.000Z',
		'{"id":"msg-block","createdBy":"user","role":"user","text":"Block traffic from the sandbox to the LAN.","attachments":[]}', NULL),
	('msg-reply', 'thread-firewall', 'run-1', 'assistant', 0, '2026-11-20T09:03:00.000Z', '2026-11-20T09:03:00.000Z',
		'{"id":"msg-reply","role":"assistant","text":"Adding a drop rule."}', NULL),
	('msg-resumed', 'thread-firewall', 'run-2', 'user', 0, '2026-11-20T09:10:00.000Z', '2026-11-20T09:10:00.000Z',
		'{"id":"msg-resumed","notification":{"source":{"kind":"system"},"summary":"Resumed thread"},"createdBy":"user","role":"user","text":"","attachments":[]}', NULL),
	('msg-log', 'thread-firewall', 'run-2', 'user', 0, '2026-11-20T09:15:00.000Z', '2026-11-20T09:15:00.000Z',
		'{"id":"msg-log","createdBy":"user","role":"user","text":"Also log dropped packets.","attachments":[]}', NULL),
	('msg-broken', 'thread-firewall', 'run-2', 'user', 0, '2026-11-20T09:16:00.000Z', '2026-11-20T09:16:00.000Z',
		'{"id":"msg-broken","role":"user"}', NULL),
	('msg-rotate', 'thread-keys', 'run-3', 'user', 0, '2026-10-01T12:01:00.000Z', '2026-10-01T12:01:00.000Z',
		'{"id":"msg-rotate","createdBy":"user","role":"user","text":"Rotate the staging keys.","attachments":[]}', NULL),
	('msg-deleted', 'thread-deleted', 'run-4', 'user', 0, '2026-11-19T00:01:00.000Z', '2026-11-19T00:01:00.000Z',
		'{"id":"msg-deleted","role":"user","text":"Gone."}', NULL),
	('msg-other', 'thread-other', 'run-5', 'user', 0, '2026-11-20T00:01:00.000Z', '2026-11-20T00:01:00.000Z',
		'{"id":"msg-other","role":"user","text":"Not this repo."}', NULL);

INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json) VALUES
	('item-edit', 'thread-firewall', 'run-1', 1, 'file_change', 'completed', '2026-11-20T09:04:00.000Z',
		'{"id":"item-edit","runId":"run-1","nativeItemRef":{"driver":"claudeAgent","nativeId":"toolu_edit","strength":"strong"},"type":"file_change","startedAt":"2026-11-20T09:04:00.000Z","fileName":"/work/demo/ansible/roles/nftables/tasks/main.yml","diffStr":"--- a/ansible/roles/nftables/tasks/main.yml\n+++ b/ansible/roles/nftables/tasks/main.yml\n@@ -1,2 +1,2 @@\n-- name: allow all\n-  accept: true\n+- name: drop lan\n+  drop: 10.0.0.0/8\n"}'),
	('item-shell', 'thread-firewall', 'run-1', 2, 'command_execution', 'completed', '2026-11-20T09:05:00.000Z',
		'{"id":"item-shell","runId":"run-1","type":"command_execution","command":"nft list ruleset"}'),
	('item-probe', 'thread-firewall', 'run-2', 3, 'file_change', 'completed', '2026-11-20T09:17:00.000Z',
		'{"id":"item-probe","runId":"run-2","nativeItemRef":{"driver":"claudeAgent","nativeId":"toolu_t3_probe","strength":"strong"},"type":"file_change","startedAt":"2026-11-20T09:17:00.000Z","fileName":"/tmp/probe.sh","diffStr":"+nft list ruleset\n"}'),
	('item-broken', 'thread-firewall', 'run-2', 4, 'file_change', 'completed', '2026-11-20T09:18:00.000Z',
		'{"id":"item-broken","runId":"run-2","type":"file_change","startedAt":"2026-11-20T09:18:00.000Z"}'),
	('item-worktree', 'thread-keys', 'run-3', 5, 'file_change', 'failed', '2026-10-01T12:02:00.000Z',
		'{"id":"item-worktree","runId":"run-3","nativeItemRef":{"driver":"codex","nativeId":"call_rotate","strength":"strong"},"type":"file_change","startedAt":"2026-10-01T12:02:00.000Z","fileName":"__T3__/worktrees/demo/t3-rotate/config/keys.yml","diffStr":null}'),
	('item-no-native', 'thread-keys', 'run-3', 6, 'file_change', 'completed', '2026-10-01T12:03:00.000Z',
		'{"id":"item-no-native","runId":"run-3","nativeItemRef":null,"type":"file_change","startedAt":"2026-10-01T12:03:00.000Z","fileName":"__T3__/worktrees/other/t3-x/README.md"}'),
	('item-other', 'thread-other', 'run-5', 7, 'file_change', 'completed', '2026-11-20T00:02:00.000Z',
		'{"id":"item-other","runId":"run-5","nativeItemRef":{"driver":"claudeAgent","nativeId":"toolu_other_repo","strength":"strong"},"type":"file_change","startedAt":"2026-11-20T00:02:00.000Z","fileName":"/work/other/README.md","diffStr":"+hi\n"}');
