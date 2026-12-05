import type { DatabaseSync } from "node:sqlite";
import { transaction } from "./transaction.ts";

export const migrations: readonly string[] = [
	`CREATE TABLE events (
		repo TEXT NOT NULL,
		source TEXT NOT NULL,
		kind TEXT NOT NULL,
		native_id TEXT NOT NULL,
		at TEXT NOT NULL,
		body TEXT NOT NULL,
		PRIMARY KEY (repo, source, kind, native_id)
	) STRICT;
	CREATE INDEX events_by_repo_kind_at ON events (repo, kind, at);
	CREATE TABLE cursors (
		repo TEXT NOT NULL,
		source TEXT NOT NULL,
		value TEXT NOT NULL,
		PRIMARY KEY (repo, source)
	) STRICT, WITHOUT ROWID;`,
	`CREATE INDEX events_by_repo_kind_native_id ON events (repo, kind, native_id);
	CREATE TABLE session_aliases (
		repo TEXT NOT NULL,
		source TEXT NOT NULL,
		native_id TEXT NOT NULL,
		canonical_source TEXT NOT NULL,
		canonical_native_id TEXT NOT NULL,
		PRIMARY KEY (repo, source, native_id)
	) STRICT, WITHOUT ROWID;`,
];

export class IndexTooNewError extends Error {
	constructor(found: number) {
		super(
			`The index has schema version ${found}, but this Staithe knows only up to ${migrations.length}. ` +
				"Upgrade Staithe, or delete the index file to rebuild it from your history.",
		);
	}
}

function schemaVersion(db: DatabaseSync): number {
	const row = db.prepare("PRAGMA user_version").get();
	const version = row?.user_version;
	if (typeof version !== "number")
		throw new Error("PRAGMA user_version returned no number");
	return version;
}

export function migrate(db: DatabaseSync): { applied: number } {
	const current = schemaVersion(db);
	if (current > migrations.length) throw new IndexTooNewError(current);
	const pending = migrations.slice(current);
	pending.forEach((sql, i) => {
		transaction(db, () => {
			db.exec(sql);
			db.exec(`PRAGMA user_version = ${current + i + 1}`);
		});
	});
	return { applied: pending.length };
}
