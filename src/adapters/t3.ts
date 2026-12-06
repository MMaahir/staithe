import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
	type EventOfKind,
	Iso,
	type NativeRef,
	type SourceEvent,
} from "../domain/events.ts";
import type { Adapter } from "./adapter.ts";
import { createTargetResolver } from "./targets.ts";
import { readWorkspaces, type WorkspaceOptions } from "./worktrees.ts";

export class T3SchemaError extends Error {}

// The tables and columns this adapter reads. t3code's schema is internal and
// moves, so the adapter checks these first and names whatever is missing.
const required = {
	projection_projects: ["project_id", "workspace_root"],
	orchestration_v2_projection_threads: [
		"thread_id",
		"project_id",
		"title",
		"created_at",
		"deleted_at",
		"payload_json",
	],
	orchestration_v2_projection_messages: [
		"message_id",
		"thread_id",
		"run_id",
		"role",
		"created_at",
		"payload_json",
	],
	orchestration_v2_projection_turn_items: [
		"thread_id",
		"run_id",
		"type",
		"payload_json",
	],
} as const;

const json = <T extends z.ZodType>(schema: T) =>
	z
		.string()
		.transform((text, ctx) => {
			try {
				return JSON.parse(text) as unknown;
			} catch {
				ctx.addIssue({ code: "custom", message: "invalid JSON" });
				return z.NEVER;
			}
		})
		.pipe(schema);

const ThreadRow = z.object({
	thread_id: z.string(),
	title: z.string(),
	created_at: Iso,
	payload_json: json(
		z.object({
			branch: z.string().nullish(),
			pullRequests: z.array(z.object({ number: z.int().positive() })).nullish(),
		}),
	),
});
const MessageRow = z.object({
	message_id: z.string(),
	thread_id: z.string(),
	run_id: z.string().nullable(),
	created_at: Iso,
	payload_json: json(z.object({ text: z.string() })),
});
const FileChangeRow = z.object({
	thread_id: z.string(),
	run_id: z.string().nullable(),
	payload_json: json(
		z.object({
			id: z.string(),
			fileName: z.string(),
			diffStr: z.string().nullish(),
			startedAt: Iso,
			nativeItemRef: z.object({ nativeId: z.string().min(1) }).nullish(),
		}),
	),
});

const repoThreads = `
	FROM orchestration_v2_projection_threads t
	JOIN projection_projects p ON p.project_id = t.project_id
	WHERE p.workspace_root = ? AND t.deleted_at IS NULL`;

function checkSchema(db: DatabaseSync, file: string): void {
	const columnsOf = db.prepare("SELECT name FROM pragma_table_info(?)");
	for (const [table, columns] of Object.entries(required)) {
		const found = new Set(columnsOf.all(table).map((row) => row.name));
		if (found.size === 0)
			throw new T3SchemaError(
				`The t3code database ${file} has no table ${table}. t3code changed its schema, so src/adapters/t3.ts needs an update.`,
			);
		for (const column of columns)
			if (!found.has(column))
				throw new T3SchemaError(
					`The t3code table ${table} in ${file} has no column ${column}. t3code changed its schema, so src/adapters/t3.ts needs an update.`,
				);
	}
}

export function createAdapter({
	home = os.homedir(),
	git,
	databasePath = path.join(home, ".t3", "userdata", "statev2.sqlite"),
}: WorkspaceOptions & {
	databasePath?: string;
} = {}): Adapter {
	const targetOf = createTargetResolver(path.join(home, ".claude", "projects"));

	return {
		source: "t3",
		async read({ repo }) {
			if (!fs.existsSync(databasePath))
				return { events: [], cursor: null, skipped: 0 };
			// Agents in a t3code worktree write to its folder, not the repo's.
			const workspaces = await readWorkspaces(repo, { home, git });
			const db = new DatabaseSync(databasePath, { readOnly: true });
			try {
				checkSchema(db, databasePath);
				const events: SourceEvent[] = [];
				let skipped = 0;

				for (const raw of db
					.prepare(
						`SELECT t.thread_id, t.title, t.created_at, t.payload_json ${repoThreads} ORDER BY t.created_at, t.thread_id`,
					)
					.all(repo)) {
					const row = ThreadRow.safeParse(raw);
					if (!row.success) {
						skipped++;
						continue;
					}
					events.push({
						kind: "session",
						repo,
						at: row.data.created_at,
						ref: { source: "t3", nativeId: row.data.thread_id },
						title: row.data.title,
						branch: row.data.payload_json.branch ?? null,
						pullRequests: (row.data.payload_json.pullRequests ?? []).map(
							(pr) => pr.number,
						),
					});
				}

				// The prompts of each run, oldest first, so an edit links to the
				// latest prompt of its run that came before it.
				const promptsByRun = new Map<string, { at: Iso; ref: NativeRef }[]>();
				for (const raw of db
					.prepare(
						`SELECT m.message_id, m.thread_id, m.run_id, m.created_at, m.payload_json
						FROM orchestration_v2_projection_messages m
						WHERE m.role = 'user' AND m.thread_id IN (SELECT t.thread_id ${repoThreads})
						ORDER BY m.created_at, m.message_id`,
					)
					.all(repo)) {
					const row = MessageRow.safeParse(raw);
					if (!row.success) {
						skipped++;
						continue;
					}
					// t3code stores notices such as "Resumed thread" as user
					// messages with no text. They are not prompts.
					const text = row.data.payload_json.text.trim();
					if (text === "") continue;
					const ref = { source: "t3", nativeId: row.data.message_id } as const;
					events.push({
						kind: "prompt",
						repo,
						at: row.data.created_at,
						ref,
						session: { source: "t3", nativeId: row.data.thread_id },
						text,
					});
					if (row.data.run_id !== null) {
						const run = promptsByRun.get(row.data.run_id) ?? [];
						run.push({ at: row.data.created_at, ref });
						promptsByRun.set(row.data.run_id, run);
					}
				}

				// No ORDER BY: sorting by ordinal makes SQLite walk every turn item
				// of each thread, payloads included, instead of using the
				// (thread_id, type) index. On a cold cache that is 1.4 s, not 0.13 s.
				const edits: EventOfKind<"edit">[] = [];
				for (const raw of db
					.prepare(
						`SELECT i.thread_id, i.run_id, i.payload_json
						FROM orchestration_v2_projection_turn_items i
						WHERE i.type = 'file_change' AND i.thread_id IN (SELECT t.thread_id ${repoThreads})`,
					)
					.all(repo)) {
					const row = FileChangeRow.safeParse(raw);
					const change = row.success ? row.data.payload_json : null;
					const target =
						change === null ? null : targetOf(workspaces, change.fileName);
					if (!row.success || change === null || target === null) {
						skipped++;
						continue;
					}
					const runPrompts =
						row.data.run_id === null
							? []
							: (promptsByRun.get(row.data.run_id) ?? []);
					const prompt =
						runPrompts.findLast((p) => p.at <= change.startedAt)?.ref ?? null;
					edits.push({
						kind: "edit",
						repo,
						at: change.startedAt,
						// The harness's tool call id, so an edit Claude Code also
						// recorded has the same nativeId in both sources.
						ref: {
							source: "t3",
							nativeId: change.nativeItemRef?.nativeId ?? change.id,
						},
						session: { source: "t3", nativeId: row.data.thread_id },
						prompt,
						target,
						diff: unifiedDiffOrNull(change.diffStr),
					});
				}
				edits.sort(
					(a, b) =>
						a.at.localeCompare(b.at) ||
						a.ref.nativeId.localeCompare(b.ref.nativeId),
				);
				return { events: [...events, ...edits], cursor: null, skipped };
			} finally {
				db.close();
			}
		},
	};
}

// For Claude-driven threads, t3code stores the tool's reply ("The file ... has
// been updated") or its JSON input in diffStr, not a diff.
function unifiedDiffOrNull(text: string | null | undefined): string | null {
	if (!text) return null;
	return /^(@@ |--- |diff --git )/m.test(text) ? text : null;
}
