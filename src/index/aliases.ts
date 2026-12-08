import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
	type EventOfKind,
	type Iso,
	type NativeRef,
	type RepoRoot,
	Source,
} from "../domain/events.ts";

// Harnesses record one conversation more than once: t3code drives Claude Code,
// and both log each edit under the same tool call id. Two edits in one repo
// with the same nativeId are one edit, and the sessions that hold them are one
// session. The index keeps every raw event and records, per repo, which
// session each duplicate is an alias of. Readers merge through that table.

// Lower names the merged session and wins a shared edit. t3code comes first:
// its thread carries the title and branch a person sees, and its diff is the
// harness's own.
const preference: Record<Source, number> = {
	t3: 0,
	claude: 1,
	codex: 2,
	git: 3,
	github: 4,
};

// A session's ref and start, or an edit's ref and time. `at` is null for a
// session the index has edits for but no session event.
type Ranked = { ref: NativeRef; at: string | null };

// By source preference, then earliest first, so a subagent thread that
// Claude Code logged inside its parent's session merges into the parent.
const byRank = (a: Ranked, b: Ranked): number =>
	preference[a.ref.source] - preference[b.ref.source] ||
	(a.at === b.at
		? 0
		: a.at === null
			? 1
			: b.at === null
				? -1
				: a.at.localeCompare(b.at)) ||
	byCodeUnits(a.ref.nativeId, b.ref.nativeId);

// localeCompare returns 0 for distinct ids that are canonically equivalent,
// such as "s\u00e9" and "se\u0301". A tie would let the shared-edit query's
// row order, which follows write order, pick the canonical session.
const byCodeUnits = (a: string, b: string): number =>
	a < b ? -1 : a > b ? 1 : 0;

const refKey = (ref: NativeRef): string => `${ref.source}:${ref.nativeId}`;

const SharedEdit = z.object({
	a_source: z.string(),
	a_session: z.string(),
	a_at: z.string().nullable(),
	b_source: z.string(),
	b_session: z.string(),
	b_at: z.string().nullable(),
});
const AliasRow = z.object({
	source: z.string(),
	native_id: z.string(),
	canonical_source: z.string(),
	canonical_native_id: z.string(),
});
const Ref = z.object({ source: Source, nativeId: z.string() });

export type CanonicalOf = (session: NativeRef) => NativeRef;

export type MergedSession = {
	ref: NativeRef;
	members: NativeRef[];
	at: Iso;
	title: string | null;
	branch: string | null;
	pullRequests: number[];
};

export function createAliases(db: DatabaseSync) {
	const selectShared = db.prepare(
		`SELECT a.source AS a_source, a.body ->> '$.session.nativeId' AS a_session, sa.at AS a_at,
			b.source AS b_source, b.body ->> '$.session.nativeId' AS b_session, sb.at AS b_at
		FROM events a
		JOIN events b ON b.repo = a.repo AND b.kind = 'edit' AND b.native_id = a.native_id AND b.source > a.source
		LEFT JOIN events sa ON sa.repo = a.repo AND sa.source = a.source AND sa.kind = 'session'
			AND sa.native_id = a.body ->> '$.session.nativeId'
		LEFT JOIN events sb ON sb.repo = b.repo AND sb.source = b.source AND sb.kind = 'session'
			AND sb.native_id = b.body ->> '$.session.nativeId'
		WHERE a.repo = ? AND a.kind = 'edit'`,
	);
	const clear = db.prepare("DELETE FROM session_aliases WHERE repo = ?");
	const insert = db.prepare(
		"INSERT INTO session_aliases (repo, source, native_id, canonical_source, canonical_native_id) VALUES (?, ?, ?, ?, ?)",
	);
	const select = db.prepare(
		"SELECT source, native_id, canonical_source, canonical_native_id FROM session_aliases WHERE repo = ?",
	);

	return {
		// Rebuilds one repo's aliases from its edits. Call it inside the write
		// transaction that changed them.
		refresh(repo: RepoRoot): void {
			const sessions = new Map<string, Ranked>();
			const links = new Map<string, string[]>();
			const link = (from: Ranked, to: Ranked) => {
				const key = refKey(from.ref);
				sessions.set(key, from);
				links.set(key, [...(links.get(key) ?? []), refKey(to.ref)]);
			};
			for (const raw of selectShared.all(repo)) {
				const row = SharedEdit.parse(raw);
				const a = {
					ref: Ref.parse({ source: row.a_source, nativeId: row.a_session }),
					at: row.a_at,
				};
				const b = {
					ref: Ref.parse({ source: row.b_source, nativeId: row.b_session }),
					at: row.b_at,
				};
				link(a, b);
				link(b, a);
			}

			clear.run(repo);
			const seen = new Set<string>();
			for (const start of sessions.keys()) {
				if (seen.has(start)) continue;
				const group: Ranked[] = [];
				const queue = [start];
				seen.add(start);
				for (let key = queue.pop(); key !== undefined; key = queue.pop()) {
					const session = sessions.get(key);
					if (session !== undefined) group.push(session);
					for (const next of links.get(key) ?? [])
						if (!seen.has(next)) {
							seen.add(next);
							queue.push(next);
						}
				}
				const [canonical, ...aliases] = group.sort(byRank);
				if (canonical === undefined) continue;
				for (const { ref } of aliases)
					insert.run(
						repo,
						ref.source,
						ref.nativeId,
						canonical.ref.source,
						canonical.ref.nativeId,
					);
			}
		},

		canonicalOf(repo: RepoRoot): CanonicalOf {
			const canonical = new Map<string, NativeRef>();
			for (const raw of select.all(repo)) {
				const row = AliasRow.parse(raw);
				canonical.set(
					refKey(Ref.parse({ source: row.source, nativeId: row.native_id })),
					Ref.parse({
						source: row.canonical_source,
						nativeId: row.canonical_native_id,
					}),
				);
			}
			return (session) => canonical.get(refKey(session)) ?? session;
		},
	};
}

// One session per conversation. Title and branch come from the first member,
// by source preference, that has one. Linked PRs come from every member.
export function mergeSessions(
	sessions: readonly EventOfKind<"session">[],
	canonicalOf: CanonicalOf,
): MergedSession[] {
	const groups = new Map<string, EventOfKind<"session">[]>();
	for (const session of sessions) {
		const key = refKey(canonicalOf(session.ref));
		groups.set(key, [...(groups.get(key) ?? []), session]);
	}
	return [...groups.values()].flatMap((group) => {
		const members = group.sort(byRank);
		const [first] = members;
		if (first === undefined) return [];
		return [
			{
				ref: canonicalOf(first.ref),
				members: members.map((s) => s.ref),
				at: members.map((s) => s.at).sort()[0] ?? first.at,
				title: members.find((s) => s.title !== null)?.title ?? null,
				branch: members.find((s) => s.branch !== null)?.branch ?? null,
				pullRequests: [
					...new Set(members.flatMap((s) => s.pullRequests ?? [])),
				].sort((a, b) => a - b),
			},
		];
	});
}

// One edit per tool call, from the preferred source, filed under its merged
// session.
export function dedupeEdits(
	edits: readonly EventOfKind<"edit">[],
	canonicalOf: CanonicalOf,
): EventOfKind<"edit">[] {
	const best = new Map<string, EventOfKind<"edit">>();
	const diffs = new Map<string, string>();
	for (const edit of edits) {
		const current = best.get(edit.ref.nativeId);
		if (current === undefined || byRank(edit, current) < 0)
			best.set(edit.ref.nativeId, edit);
		if (edit.diff !== null && !diffs.has(edit.ref.nativeId))
			diffs.set(edit.ref.nativeId, edit.diff);
	}
	return edits
		.filter((edit) => best.get(edit.ref.nativeId) === edit)
		.map((edit) => ({
			...edit,
			session: canonicalOf(edit.session),
			diff: edit.diff ?? diffs.get(edit.ref.nativeId) ?? null,
		}));
}
