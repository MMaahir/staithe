import type { Iso, RepoPath, Source } from "../domain/events.ts";
import {
	buildSessions,
	type ChangeSet,
	type Components,
	type RepoHistory,
} from "./change-sets.ts";

export const HARNESSES = ["t3", "claude", "codex"] as const;
export type Harness = (typeof HARNESSES)[number];
const isHarness = (source: Source): source is Harness =>
	(HARNESSES as readonly Source[]).includes(source);

/** A change set the all-repos screen links to. `id` is `<repo>/<kind>/<key>`. */
export type ChangeSetLink = { id: string; title: string; at: Iso };

export type RepoActivity = {
	/** Start of the window that `sessions` and `branches` cover. */
	since: Iso;
	/** When an agent last started a session, prompted, or edited here. Null when none ever did. */
	lastActivity: Iso | null;
	/** Open PRs, the most recently active first. */
	openPullRequests: {
		count: number;
		recent: (ChangeSetLink & { number: number })[];
	};
	/** `at` is when it merged. */
	lastMerged: (ChangeSetLink & { number: number }) | null;
	/** Branches with no PR that changed paths since `since`, the most recently active first. */
	branches: { count: number; recent: ChangeSetLink[] };
	/** Sessions active since `since`, by the harness that names the merged session. */
	sessions: Record<Harness, number>;
	/** Paths any change set touched that no component claims. Every path when there is no map. */
	unmappedPaths: number;
};

const RECENT = 3;

export function repoActivity({
	repoId,
	history,
	changeSets,
	components,
	since,
}: {
	repoId: string;
	history: RepoHistory;
	changeSets: readonly ChangeSet[];
	components: Components;
	since: Iso;
}): RepoActivity {
	const link = (cs: ChangeSet, title: string, at: Iso): ChangeSetLink => ({
		id: `${repoId}/${cs.id}`,
		title,
		at,
	});
	// Change sets come most recently active first.
	const open = changeSets.flatMap((cs) =>
		cs.kind === "pull_request" && cs.pullRequest.state === "open"
			? [
					{
						...link(cs, cs.pullRequest.title, cs.span.end),
						number: cs.pullRequest.number,
					},
				]
			: [],
	);
	let lastMerged: RepoActivity["lastMerged"] = null;
	for (const cs of changeSets) {
		if (cs.kind !== "pull_request") continue;
		const { mergedAt, title, number } = cs.pullRequest;
		if (mergedAt !== null && (lastMerged === null || mergedAt > lastMerged.at))
			lastMerged = { ...link(cs, title, mergedAt), number };
	}
	const branches = changeSets.flatMap((cs) =>
		cs.kind === "branch" && cs.paths.length > 0 && cs.span.end >= since
			? [link(cs, cs.branch, cs.span.end)]
			: [],
	);

	const sessions: Record<Harness, number> = { t3: 0, claude: 0, codex: 0 };
	let lastActivity: Iso | null = null;
	for (const s of buildSessions(history)) {
		const { source } = s.merged.ref;
		if (s.span.end >= since && isHarness(source)) sessions[source]++;
		if (lastActivity === null || s.span.end > lastActivity)
			lastActivity = s.span.end;
	}

	const unmapped = new Set<RepoPath>();
	for (const cs of changeSets)
		for (const p of cs.paths)
			if (components.resolve(p) === null) unmapped.add(p);

	return {
		since,
		lastActivity,
		openPullRequests: { count: open.length, recent: open.slice(0, RECENT) },
		lastMerged,
		branches: { count: branches.length, recent: branches.slice(0, RECENT) },
		sessions,
		unmappedPaths: unmapped.size,
	};
}
