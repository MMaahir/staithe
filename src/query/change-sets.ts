import type {
	EditTarget,
	EventOfKind,
	Iso,
	NativeRef,
	RepoPath,
	Sha,
} from "../domain/events.ts";
import type { MergedSession } from "../index/aliases.ts";
import { compileMap } from "../map/resolve.ts";
import type { ComponentId, SystemMap } from "../map/schema.ts";

type Commit = EventOfKind<"commit">;
type PullRequest = EventOfKind<"pull_request">;
type Prompt = EventOfKind<"prompt">;
type Edit = EventOfKind<"edit">;

/** Everything the index holds for one repo, with sessions merged and edits deduplicated. */
export type RepoHistory = {
	commits: readonly Commit[];
	pullRequests: readonly PullRequest[];
	issues: readonly EventOfKind<"issue">[];
	sessions: readonly MergedSession[];
	prompts: readonly Prompt[];
	edits: readonly Edit[];
};

/** The repo's branch tips as git reports them. A name can have a local and a remote tip. */
export type RepoRefs = {
	defaultBranch: string;
	tips: readonly { branch: string; sha: Sha }[];
};

export type Span = { start: Iso; end: Iso };

// One merged session as a change set sees it: its prompts with exact
// duplicates across sources removed, its edits, and the time it was active.
export type Session = {
	merged: MergedSession;
	prompts: Prompt[];
	edits: Edit[];
	span: Span;
};

type Common = {
	/** Unique within the repo: `pr/<n>`, `branch/<name>`, or `direct/<oldest sha>`. */
	id: string;
	paths: RepoPath[];
	commits: Sha[];
	sessions: Session[];
	span: Span;
};

export type ChangeSet = Common &
	(
		| { kind: "pull_request"; pullRequest: PullRequest }
		| { kind: "branch"; branch: string }
		| { kind: "direct" }
	);

// A commit on the default branch counts as made during a session when it
// lands at most this long after the session's last prompt or edit. Agents
// often commit as the last step, after a test run with no edits.
const COMMIT_GRACE_MS = 60 * 60 * 1000;

const refKey = (ref: NativeRef): string => `${ref.source}:${ref.nativeId}`;
const minIso = (values: Iso[]): Iso | undefined =>
	values.reduce<Iso | undefined>(
		(m, v) => (m === undefined || v < m ? v : m),
		undefined,
	);
const maxIso = (values: Iso[]): Iso | undefined =>
	values.reduce<Iso | undefined>(
		(m, v) => (m === undefined || v > m ? v : m),
		undefined,
	);
const repoPathOf = (target: EditTarget): RepoPath | null =>
	target.kind === "repo" ? target.path : null;

function groupBy<T>(
	items: readonly T[],
	key: (item: T) => string,
): Map<string, T[]> {
	const groups = new Map<string, T[]>();
	for (const item of items) {
		const k = key(item);
		const group = groups.get(k);
		if (group === undefined) groups.set(k, [item]);
		else group.push(item);
	}
	return groups;
}

// t3code drives Claude Code, so one typed prompt can appear in both. Each
// t3code prompt absorbs at most one Claude Code prompt with the same text,
// so a prompt a person really sent twice still shows twice. Edits filed
// under an absorbed prompt move to the one kept.
function dedupePrompts(prompts: Prompt[]): {
	prompts: Prompt[];
	keptAs: Map<string, NativeRef>;
} {
	const t3ByText = groupBy(
		prompts.filter((p) => p.ref.source === "t3"),
		(p) => p.text,
	);
	const keptAs = new Map<string, NativeRef>();
	const kept = prompts.filter((p) => {
		if (p.ref.source !== "claude") return true;
		const twin = t3ByText.get(p.text)?.shift();
		if (twin === undefined) return true;
		keptAs.set(refKey(p.ref), twin.ref);
		return false;
	});
	return { prompts: kept, keptAs };
}

export function buildSessions(history: RepoHistory): Session[] {
	const canonical = new Map<string, string>();
	for (const s of history.sessions)
		for (const member of s.members)
			canonical.set(refKey(member), refKey(s.ref));
	const promptsBySession = groupBy(
		history.prompts,
		(p) => canonical.get(refKey(p.session)) ?? refKey(p.session),
	);
	const editsBySession = groupBy(history.edits, (e) => refKey(e.session));
	return history.sessions.map((merged) => {
		const key = refKey(merged.ref);
		const deduped = dedupePrompts(promptsBySession.get(key) ?? []);
		const edits = (editsBySession.get(key) ?? []).map((e) => {
			const moved =
				e.prompt === null ? undefined : deduped.keptAs.get(refKey(e.prompt));
			return moved === undefined ? e : { ...e, prompt: moved };
		});
		const times = [
			merged.at,
			...deduped.prompts.map((p) => p.at),
			...edits.map((e) => e.at),
		];
		return {
			merged,
			prompts: deduped.prompts,
			edits,
			span: {
				start: minIso(times) ?? merged.at,
				end: maxIso(times) ?? merged.at,
			},
		};
	});
}

// The PR a mainline commit landed: the PR's own commit (fast-forward or
// rebase with the same sha), a merge commit whose other parent is the PR's,
// or a squash or merge commit whose subject names the PR.
function landedPr(
	commit: Commit,
	prBySha: Map<string, PullRequest>,
	prByNumber: Map<number, PullRequest>,
): PullRequest | undefined {
	const direct = prBySha.get(commit.sha);
	if (direct !== undefined) return direct;
	for (const parent of commit.parents.slice(1)) {
		const merged = prBySha.get(parent);
		if (merged !== undefined) return merged;
	}
	const named =
		/\(#(\d+)\)\s*$/.exec(commit.subject)?.[1] ??
		/^Merge pull request #(\d+)/.exec(commit.subject)?.[1];
	return named === undefined ? undefined : prByNumber.get(Number(named));
}

// The PR a session on `branch` worked on, when PRs reuse a head branch: the
// earliest one still unmerged when the session started, else the newest.
function prForBranch(
	prs: readonly PullRequest[],
	session: Session,
): PullRequest | undefined {
	return (
		prs.find(
			(pr) => pr.mergedAt === null || pr.mergedAt >= session.span.start,
		) ?? prs.at(-1)
	);
}

export function buildChangeSets(
	history: RepoHistory,
	refs: RepoRefs,
): ChangeSet[] {
	const commitBySha = new Map(history.commits.map((c) => [c.sha, c]));
	const prs = [...history.pullRequests].sort((a, b) =>
		a.at.localeCompare(b.at),
	);
	const prByNumber = new Map(prs.map((pr) => [pr.number, pr]));
	const prBySha = new Map<Sha, PullRequest>();
	for (const pr of prs) for (const sha of pr.commits) prBySha.set(sha, pr);
	const prsByHead = groupBy(
		prs.filter((pr) => pr.headBranch !== refs.defaultBranch),
		(pr) => pr.headBranch,
	);

	// Ancestors of `tips`, stopping at `stop`. With `firstParent`, only the
	// first-parent chain: the commits that landed on that branch in order.
	function walk(
		tips: readonly Sha[],
		stop: Set<Sha>,
		firstParent: boolean,
	): Set<Sha> {
		const seen = new Set<Sha>();
		const queue = tips.filter((t) => commitBySha.has(t) && !stop.has(t));
		for (let sha = queue.pop(); sha !== undefined; sha = queue.pop()) {
			if (seen.has(sha)) continue;
			seen.add(sha);
			const parents = commitBySha.get(sha)?.parents ?? [];
			for (const p of firstParent ? parents.slice(0, 1) : parents)
				if (commitBySha.has(p) && !stop.has(p) && !seen.has(p)) queue.push(p);
		}
		return seen;
	}

	const tipsByBranch = new Map<string, Sha[]>();
	for (const { branch, sha } of refs.tips)
		tipsByBranch.set(branch, [...(tipsByBranch.get(branch) ?? []), sha]);
	const defaultTips = tipsByBranch.get(refs.defaultBranch) ?? [];
	const onDefault = walk(defaultTips, new Set(), false);
	const mainline = walk(defaultTips, new Set(), true);

	const prCommits = new Map<number, Set<Sha>>(
		prs.map((pr) => [pr.number, new Set(pr.commits)]),
	);
	const directCommits: Commit[] = [];
	for (const sha of mainline) {
		const commit = commitBySha.get(sha);
		if (commit === undefined) continue;
		const pr = landedPr(commit, prBySha, prByNumber);
		if (pr === undefined) directCommits.push(commit);
		else prCommits.get(pr.number)?.add(sha);
	}

	// Each commit off the default branch, and in no PR, belongs to one branch:
	// the one with the fewest such commits that contains it, so a stack of
	// branches gives each commit to the branch that added it.
	const branchCommits = new Map<string, Set<Sha>>();
	for (const [branch, tips] of tipsByBranch) {
		if (branch === refs.defaultBranch || prsByHead.has(branch)) continue;
		const own = [...walk(tips, onDefault, false)].filter(
			(sha) => !prBySha.has(sha),
		);
		if (own.length > 0) branchCommits.set(branch, new Set(own));
	}
	const bySize = [...branchCommits].sort(
		([a, x], [b, y]) => x.size - y.size || a.localeCompare(b),
	);
	const claimed = new Set<Sha>();
	for (const [branch, shas] of bySize) {
		for (const sha of shas) {
			if (claimed.has(sha)) shas.delete(sha);
			else claimed.add(sha);
		}
		if (shas.size === 0) branchCommits.delete(branch);
	}

	const prSessions = new Map<number, Session[]>();
	const branchSessions = new Map<string, Session[]>();
	const defaultSessions: Session[] = [];
	const push = <K>(map: Map<K, Session[]>, key: K, session: Session) =>
		map.set(key, [...(map.get(key) ?? []), session]);
	for (const session of buildSessions(history)) {
		const linked = session.merged.pullRequests.filter((n) => prByNumber.has(n));
		const { branch } = session.merged;
		const headPrs = branch === null ? undefined : prsByHead.get(branch);
		if (linked.length > 0) for (const n of linked) push(prSessions, n, session);
		else if (headPrs !== undefined) {
			const pr = prForBranch(headPrs, session);
			if (pr !== undefined) push(prSessions, pr.number, session);
		} else if (branch === refs.defaultBranch) defaultSessions.push(session);
		else if (branch !== null && branch !== "HEAD")
			push(branchSessions, branch, session);
	}

	// A default-branch session gets the direct commits made during it that
	// touch a path it edited. A commit two sessions could claim goes to the
	// one that started last.
	const sessionOfCommit = new Map<Sha, Session>();
	for (const session of [...defaultSessions].sort((a, b) =>
		a.span.start.localeCompare(b.span.start),
	)) {
		const edited = new Set(
			session.edits.flatMap((e) => repoPathOf(e.target) ?? []),
		);
		const until = new Date(
			Date.parse(session.span.end) + COMMIT_GRACE_MS,
		).toISOString();
		for (const commit of directCommits)
			if (
				commit.at >= session.span.start &&
				commit.at <= until &&
				commit.paths.some((p) => edited.has(p))
			)
				sessionOfCommit.set(commit.sha, session);
	}

	const commitsOf = (shas: Iterable<Sha>): Commit[] =>
		[...shas]
			.flatMap((sha) => commitBySha.get(sha) ?? [])
			.sort((a, b) => a.at.localeCompare(b.at));
	const spanOf = (times: Iso[], sessions: Session[]): Span => {
		const all = [
			...times,
			...sessions.flatMap((s) => [s.span.start, s.span.end]),
		];
		const start = minIso(all);
		const end = maxIso(all);
		if (start === undefined || end === undefined)
			throw new Error("a change set needs at least one timestamp");
		return { start, end };
	};
	const unionPaths = (lists: readonly (readonly RepoPath[])[]): RepoPath[] =>
		[...new Set(lists.flat())].sort();

	const changeSets: ChangeSet[] = [];

	for (const pr of prs) {
		const commits = commitsOf(prCommits.get(pr.number) ?? []);
		const sessions = prSessions.get(pr.number) ?? [];
		changeSets.push({
			kind: "pull_request",
			id: `pr/${pr.number}`,
			pullRequest: pr,
			paths: unionPaths([pr.paths]),
			commits: [...(prCommits.get(pr.number) ?? [])],
			sessions,
			span: spanOf(
				[
					pr.at,
					...(pr.mergedAt === null ? [] : [pr.mergedAt]),
					...commits.map((c) => c.at),
				],
				sessions,
			),
		});
	}

	for (const branch of new Set([
		...branchCommits.keys(),
		...branchSessions.keys(),
	])) {
		const commits = commitsOf(branchCommits.get(branch) ?? []);
		const sessions = branchSessions.get(branch) ?? [];
		// Without commits, the paths are the ones its sessions edited.
		const paths =
			commits.length > 0
				? unionPaths(commits.map((c) => c.paths))
				: unionPaths(
						sessions.map((s) =>
							s.edits.flatMap((e) => repoPathOf(e.target) ?? []),
						),
					);
		changeSets.push({
			kind: "branch",
			id: `branch/${branch}`,
			branch,
			paths,
			commits: commits.map((c) => c.sha),
			sessions,
			span: spanOf(
				commits.map((c) => c.at),
				sessions,
			),
		});
	}

	const directGroups = groupBy(directCommits, (c) => {
		const session = sessionOfCommit.get(c.sha);
		return session === undefined
			? `commit:${c.sha}`
			: `session:${refKey(session.merged.ref)}`;
	});
	for (const group of directGroups.values()) {
		const commits = group.sort((a, b) => a.at.localeCompare(b.at));
		const [oldest] = commits;
		if (oldest === undefined) continue;
		const session = sessionOfCommit.get(oldest.sha);
		const sessions = session === undefined ? [] : [session];
		changeSets.push({
			kind: "direct",
			id: `direct/${oldest.sha}`,
			paths: unionPaths(commits.map((c) => c.paths)),
			commits: commits.map((c) => c.sha),
			sessions,
			span: spanOf(
				commits.map((c) => c.at),
				sessions,
			),
		});
	}

	return changeSets.sort(
		(a, b) => b.span.end.localeCompare(a.span.end) || a.id.localeCompare(b.id),
	);
}

/** Change sets active at any time in [from, to]. Either bound may be absent. */
export function inWindow(
	changeSets: readonly ChangeSet[],
	{ from, to }: { from: Iso | null; to: Iso | null },
): ChangeSet[] {
	return changeSets.filter(
		(cs) =>
			(from === null || cs.span.end >= from) &&
			(to === null || cs.span.start <= to),
	);
}

type Resolve = (path: string) => ComponentId | null;

export type Components = { resolve: Resolve; order: readonly ComponentId[] };

/** Resolves paths through `map`, or leaves every path unmapped when there is no map. */
export function componentsOf(map: SystemMap | null): Components {
	if (map === null) return { resolve: () => null, order: [] };
	const resolver = compileMap(map);
	return { resolve: resolver.resolve, order: map.components.map((c) => c.id) };
}

const sessionId = (s: Session): string => refKey(s.merged.ref);

function titleOf(cs: ChangeSet, commitBySha: Map<Sha, Commit>): string {
	switch (cs.kind) {
		case "pull_request":
			return cs.pullRequest.title;
		case "branch":
			return cs.branch;
		case "direct": {
			const first = cs.commits[0];
			return (
				cs.sessions[0]?.merged.title ??
				(first === undefined ? undefined : commitBySha.get(first)?.subject) ??
				"Direct commits"
			);
		}
	}
}

export type ChangeSetSummary = {
	id: string;
	title: string;
	span: Span;
	/** Components the change set's paths resolve to, in map order. */
	components: ComponentId[];
	/** Paths no component claims. */
	unmapped: RepoPath[];
	pathCount: number;
	commitCount: number;
	sessionCount: number;
} & (
	| {
			kind: "pull_request";
			number: number;
			state: PullRequest["state"];
			url: string;
			headBranch: string;
			baseBranch: string;
			mergedAt: Iso | null;
	  }
	| { kind: "branch"; branch: string }
	| { kind: "direct" }
);

export function summarize(
	cs: ChangeSet,
	components: Components,
	history: Pick<RepoHistory, "commits">,
): ChangeSetSummary {
	const commitBySha = new Map(history.commits.map((c) => [c.sha, c]));
	const hit = new Set<ComponentId>();
	const unmapped: RepoPath[] = [];
	for (const p of cs.paths) {
		const id = components.resolve(p);
		if (id === null) unmapped.push(p);
		else hit.add(id);
	}
	const common = {
		id: cs.id,
		title: titleOf(cs, commitBySha),
		span: cs.span,
		components: components.order.filter((id) => hit.has(id)),
		unmapped,
		pathCount: cs.paths.length,
		commitCount: cs.commits.length,
		sessionCount: cs.sessions.length,
	};
	switch (cs.kind) {
		case "pull_request": {
			const pr = cs.pullRequest;
			return {
				...common,
				kind: "pull_request",
				number: pr.number,
				state: pr.state,
				url: pr.url,
				headBranch: pr.headBranch,
				baseBranch: pr.baseBranch,
				mergedAt: pr.mergedAt,
			};
		}
		case "branch":
			return { ...common, kind: "branch", branch: cs.branch };
		case "direct":
			return { ...common, kind: "direct" };
	}
}

export type EditView = {
	id: string;
	at: Iso;
	target:
		| { kind: "repo"; path: RepoPath; component: ComponentId | null }
		| Extract<EditTarget, { kind: "outside" }>;
	diff: string | null;
};

export type ChangeSetDetail = ChangeSetSummary & {
	files: { path: RepoPath; component: ComponentId | null }[];
	issues: {
		number: number;
		title: string | null;
		state: "open" | "closed" | null;
		url: string | null;
	}[];
	commits: {
		sha: Sha;
		at: Iso;
		author: string;
		subject: string;
		paths: RepoPath[];
	}[];
	sessions: {
		id: string;
		members: string[];
		title: string | null;
		branch: string | null;
		span: Span;
		/** In order. Each holds the edits made in answer to it. */
		prompts: { id: string; at: Iso; text: string; edits: EditView[] }[];
		/** Edits with no prompt, such as a subagent's. */
		otherEdits: EditView[];
	}[];
};

export function detail(
	cs: ChangeSet,
	components: Components,
	history: Pick<RepoHistory, "commits" | "issues">,
): ChangeSetDetail {
	const commitBySha = new Map(history.commits.map((c) => [c.sha, c]));
	const issueByNumber = new Map(history.issues.map((i) => [i.number, i]));
	const editView = (e: Edit): EditView => ({
		id: refKey(e.ref),
		at: e.at,
		target:
			e.target.kind === "repo"
				? {
						kind: "repo",
						path: e.target.path,
						component: components.resolve(e.target.path),
					}
				: e.target,
		diff: e.diff,
	});
	const byAt = <T extends { at: Iso }>(a: T, b: T) => a.at.localeCompare(b.at);
	return {
		...summarize(cs, components, history),
		files: cs.paths.map((path) => ({
			path,
			component: components.resolve(path),
		})),
		issues: (cs.kind === "pull_request" ? cs.pullRequest.closes : []).map(
			(number) => {
				const issue = issueByNumber.get(number);
				return {
					number,
					title: issue?.title ?? null,
					state: issue?.state ?? null,
					url: issue?.url ?? null,
				};
			},
		),
		commits: cs.commits
			.flatMap((sha) => commitBySha.get(sha) ?? [])
			.sort(byAt)
			.map((c) => ({
				sha: c.sha,
				at: c.at,
				author: c.author,
				subject: c.subject,
				paths: c.paths,
			})),
		sessions: [...cs.sessions]
			.sort((a, b) => a.span.start.localeCompare(b.span.start))
			.map((s) => {
				const promptIds = new Set(s.prompts.map((p) => refKey(p.ref)));
				const promptOf = (e: Edit): string | null =>
					e.prompt !== null && promptIds.has(refKey(e.prompt))
						? refKey(e.prompt)
						: null;
				const editsByPrompt = groupBy(s.edits, (e) => promptOf(e) ?? "");
				return {
					id: sessionId(s),
					members: s.merged.members.map(refKey),
					title: s.merged.title,
					branch: s.merged.branch,
					span: s.span,
					prompts: [...s.prompts].sort(byAt).map((p) => ({
						id: refKey(p.ref),
						at: p.at,
						text: p.text,
						edits: (editsByPrompt.get(refKey(p.ref)) ?? [])
							.sort(byAt)
							.map(editView),
					})),
					otherEdits: (editsByPrompt.get("") ?? []).sort(byAt).map(editView),
				};
			}),
	};
}
