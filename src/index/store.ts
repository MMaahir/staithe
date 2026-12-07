import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
	type EventKind,
	type EventOfKind,
	keyOf,
	type RepoRoot,
	Source,
	SourceEvent,
} from "../domain/events.ts";
import { createAliases, dedupeEdits, mergeSessions } from "./aliases.ts";
import { migrate } from "./migrations.ts";
import { transaction } from "./transaction.ts";

export const defaultIndexPath = (): string =>
	path.join(os.homedir(), ".staithe", "index.sqlite");

export type WriteResult = {
	inserted: number;
	updated: number;
	unchanged: number;
};
export type Cursor = { repo: RepoRoot; source: Source; value: string };
export type KindCount = { source: Source; kind: string; count: number };

export class IndexReadError extends Error {}

const BodyRow = z.object({ body: z.string() });
const EventRow = z.object({
	source: z.string(),
	kind: z.string(),
	native_id: z.string(),
	body: z.string(),
});
const CountRow = z.object({
	source: Source,
	kind: z.string(),
	count: z.number(),
});
const CursorRow = z.object({ value: z.string() });

const isKind = <K extends EventKind>(
	event: SourceEvent,
	kind: K,
): event is EventOfKind<K> => event.kind === kind;

export function openStore({
	file = defaultIndexPath(),
}: {
	file?: string;
} = {}) {
	if (file !== ":memory:")
		fs.mkdirSync(path.dirname(file), { recursive: true });
	const db = new DatabaseSync(file);
	db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
	const { applied } = migrate(db);
	const aliases = createAliases(db);

	const selectBody = db.prepare(
		"SELECT body FROM events WHERE repo = ? AND source = ? AND kind = ? AND native_id = ?",
	);
	const upsertEvent = db.prepare(
		`INSERT INTO events (repo, source, kind, native_id, at, body) VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT (repo, source, kind, native_id) DO UPDATE SET at = excluded.at, body = excluded.body`,
	);
	const upsertCursor = db.prepare(
		`INSERT INTO cursors (repo, source, value) VALUES (?, ?, ?)
		ON CONFLICT (repo, source) DO UPDATE SET value = excluded.value`,
	);
	const selectEvents = db.prepare(
		"SELECT source, kind, native_id, body FROM events WHERE repo = ? AND kind = ? ORDER BY at, source, native_id",
	);
	const selectCounts = db.prepare(
		"SELECT source, kind, count(*) AS count FROM events WHERE repo = ? GROUP BY source, kind ORDER BY source, kind",
	);
	const selectCursor = db.prepare(
		"SELECT value FROM cursors WHERE repo = ? AND source = ?",
	);

	function parseRow(repo: RepoRoot, raw: unknown): SourceEvent {
		const row = EventRow.parse(raw);
		try {
			return SourceEvent.parse(JSON.parse(row.body));
		} catch (error) {
			throw new IndexReadError(
				`Cannot read event (${repo}, ${row.source}, ${row.kind}, ${row.native_id}) from the index. ` +
					"Delete the index file to rebuild it from your history.",
				{ cause: error },
			);
		}
	}

	function readEvents<K extends EventKind>({
		repo,
		kind,
	}: {
		repo: RepoRoot;
		kind: K;
	}): EventOfKind<K>[] {
		return selectEvents.all(repo, kind).map((raw) => {
			const event = parseRow(repo, raw);
			if (!isKind(event, kind)) {
				throw new IndexReadError(
					`Row stored as kind '${kind}' parsed as kind '${event.kind}'.`,
				);
			}
			return event;
		});
	}

	const close = (): void => {
		if (db.isOpen) db.close();
	};

	return {
		appliedMigrations: applied,

		write(
			events: readonly SourceEvent[],
			{ cursor }: { cursor?: Cursor } = {},
		): WriteResult {
			return transaction(db, () => {
				const result: WriteResult = { inserted: 0, updated: 0, unchanged: 0 };
				const changedRepos = new Set<RepoRoot>();
				for (const event of events) {
					const { source, nativeId } = keyOf(event);
					const body = JSON.stringify(event);
					const existing = selectBody.get(
						event.repo,
						source,
						event.kind,
						nativeId,
					);
					if (existing !== undefined && BodyRow.parse(existing).body === body) {
						result.unchanged++;
						continue;
					}
					upsertEvent.run(
						event.repo,
						source,
						event.kind,
						nativeId,
						event.at,
						body,
					);
					if (existing === undefined) result.inserted++;
					else result.updated++;
					if (event.kind === "edit" || event.kind === "session")
						changedRepos.add(event.repo);
				}
				for (const repo of changedRepos) aliases.refresh(repo);
				if (cursor) upsertCursor.run(cursor.repo, cursor.source, cursor.value);
				return result;
			});
		},

		events: readEvents,

		mergedSessions({ repo }: { repo: RepoRoot }) {
			return mergeSessions(
				readEvents({ repo, kind: "session" }),
				aliases.canonicalOf(repo),
			);
		},

		uniqueEdits({ repo }: { repo: RepoRoot }) {
			return dedupeEdits(
				readEvents({ repo, kind: "edit" }),
				aliases.canonicalOf(repo),
			);
		},

		cursor({
			repo,
			source,
		}: {
			repo: RepoRoot;
			source: Source;
		}): string | null {
			const row = selectCursor.get(repo, source);
			return row === undefined ? null : CursorRow.parse(row).value;
		},

		counts({ repo }: { repo: RepoRoot }): KindCount[] {
			return selectCounts.all(repo).map((row) => CountRow.parse(row));
		},

		close,
		[Symbol.dispose]: close,
	};
}

export type Store = ReturnType<typeof openStore>;
