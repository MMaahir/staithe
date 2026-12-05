import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import {
	type EventOfKind,
	Iso,
	RepoPath,
	type RepoRoot,
	Sha,
	type SourceEvent,
} from "../domain/events.ts";
import type { Adapter } from "./adapter.ts";

export type RunGh = (args: string[], cwd: string) => Promise<string>;

const exec = promisify(execFile);

const defaultRunGh: RunGh = async (args, cwd) =>
	(await exec("gh", args, { cwd, maxBuffer: 512 * 1024 * 1024 })).stdout;

// `gh pr list` asks GraphQL for 100 commits with 100 authors each per PR, and
// GitHub refuses a query over 500,000 nodes. 48 PRs is the largest page it allows.
const PR_PAGE = 48;
// GitHub search returns at most 1,000 results per query.
const ISSUE_PAGE = 1000;
// `gh pr list` returns at most this many commits per PR.
const GH_COMMIT_LIMIT = 100;

const PR_FIELDS =
	"number,title,state,url,headRefName,baseRefName,createdAt,updatedAt,mergedAt,commits,files,changedFiles,closingIssuesReferences";
const ISSUE_FIELDS = "number,title,state,url,createdAt,updatedAt";

const GhPullRequest = z.object({
	number: z.int().positive(),
	title: z.string(),
	state: z.enum(["OPEN", "CLOSED", "MERGED"]),
	url: z.url(),
	headRefName: z.string(),
	baseRefName: z.string(),
	createdAt: Iso,
	updatedAt: Iso,
	mergedAt: Iso.nullable(),
	commits: z.array(z.object({ oid: Sha })),
	files: z.array(z.object({ path: RepoPath })),
	changedFiles: z.int().nonnegative(),
	closingIssuesReferences: z.array(
		z.object({
			number: z.int().positive(),
			repository: z.object({
				name: z.string(),
				owner: z.object({ login: z.string() }),
			}),
		}),
	),
});
type GhPullRequest = z.infer<typeof GhPullRequest>;

const GhIssue = z.object({
	number: z.int().positive(),
	title: z.string(),
	state: z.enum(["OPEN", "CLOSED"]),
	url: z.url(),
	createdAt: Iso,
	updatedAt: Iso,
});

const RestFilePages = z.array(z.array(z.object({ filename: RepoPath })));
const RestCommitPages = z.array(z.array(z.object({ sha: Sha })));

type PullRequestEvent = EventOfKind<"pull_request">;
const PR_STATE: Record<GhPullRequest["state"], PullRequestEvent["state"]> = {
	OPEN: "open",
	CLOSED: "closed",
	MERGED: "merged",
};

type GitHubRepo = { owner: string; name: string };

const GITHUB_REMOTE =
	/^(?:https:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([^/]+)\/([^/]+?)(?:\.git)?\/?$/;

async function originRepo(repo: RepoRoot): Promise<GitHubRepo | null> {
	let url: string;
	try {
		url = (await exec("git", ["-C", repo, "remote", "get-url", "origin"]))
			.stdout;
	} catch (error) {
		// git exits non-zero when there is no origin remote or no repository.
		if (
			error instanceof Error &&
			"code" in error &&
			Number.isInteger(error.code)
		)
			return null;
		throw error;
	}
	const match = GITHUB_REMOTE.exec(url.trim());
	if (match?.[1] === undefined || match[2] === undefined) return null;
	return { owner: match[1], name: match[2] };
}

export function createAdapter({
	runGh = defaultRunGh,
}: {
	runGh?: RunGh;
} = {}): Adapter {
	return {
		source: "github",

		async read({ repo, cursor }) {
			const github = await originRepo(repo);
			if (github === null) return { events: [], cursor: null, skipped: 0 };
			const slug = `${github.owner}/${github.name}`;
			const since = cursor === null ? null : Iso.parse(cursor);
			const gh = async (args: string[]): Promise<unknown> =>
				JSON.parse(await runGh(args, repo));

			// Search sorted by update time, one page at a time. Each page starts at
			// the last update time of the previous one, so a PR updated at that
			// instant comes back twice and the map keeps one copy.
			async function listSince<T extends { number: number; updatedAt: Iso }>(
				command: "pr" | "issue",
				fields: string,
				pageSize: number,
				schema: z.ZodType<T>,
			): Promise<T[]> {
				const byNumber = new Map<number, T>();
				let from = since;
				for (;;) {
					const search = `sort:updated-asc${from === null ? "" : ` updated:>=${from}`}`;
					const page = z
						.array(schema)
						.parse(
							await gh([
								command,
								"list",
								"-R",
								slug,
								"--state",
								"all",
								"--limit",
								String(pageSize),
								"--search",
								search,
								"--json",
								fields,
							]),
						);
					for (const item of page) byNumber.set(item.number, item);
					const last = page.at(-1);
					if (last === undefined || page.length < pageSize)
						return [...byNumber.values()];
					if (last.updatedAt === from)
						throw new Error(
							`More than ${pageSize} ${command}s in ${slug} share the update time ${from}; cannot page past them.`,
						);
					from = last.updatedAt;
				}
			}

			// `gh pr list` cuts files at 100 and commits at 100. A PR over either
			// limit gets its full list from the REST API, which stops at 3,000
			// files and 250 commits.
			async function allPaths(pr: GhPullRequest): Promise<RepoPath[]> {
				if (pr.files.length >= pr.changedFiles)
					return pr.files.map((f) => f.path);
				const pages = RestFilePages.parse(
					await gh([
						"api",
						`repos/${slug}/pulls/${pr.number}/files?per_page=100`,
						"--paginate",
						"--slurp",
					]),
				);
				return pages.flat().map((f) => f.filename);
			}

			async function allCommits(pr: GhPullRequest): Promise<Sha[]> {
				if (pr.commits.length < GH_COMMIT_LIMIT)
					return pr.commits.map((c) => c.oid);
				const pages = RestCommitPages.parse(
					await gh([
						"api",
						`repos/${slug}/pulls/${pr.number}/commits?per_page=100`,
						"--paginate",
						"--slurp",
					]),
				);
				return pages.flat().map((c) => c.sha);
			}

			const sameRepo = (
				ref: GhPullRequest["closingIssuesReferences"][number],
			) =>
				ref.repository.owner.login.toLowerCase() ===
					github.owner.toLowerCase() &&
				ref.repository.name.toLowerCase() === github.name.toLowerCase();

			const [prs, issues] = await Promise.all([
				listSince("pr", PR_FIELDS, PR_PAGE, GhPullRequest),
				listSince("issue", ISSUE_FIELDS, ISSUE_PAGE, GhIssue),
			]);

			const prEvents = await Promise.all(
				prs.map(
					async (pr): Promise<SourceEvent> => ({
						kind: "pull_request",
						repo,
						at: pr.createdAt,
						number: pr.number,
						title: pr.title,
						state: PR_STATE[pr.state],
						url: pr.url,
						headBranch: pr.headRefName,
						baseBranch: pr.baseRefName,
						mergedAt: pr.mergedAt,
						commits: await allCommits(pr),
						paths: await allPaths(pr),
						closes: pr.closingIssuesReferences
							.filter(sameRepo)
							.map((ref) => ref.number),
					}),
				),
			);
			const issueEvents = issues.map(
				(issue): SourceEvent => ({
					kind: "issue",
					repo,
					at: issue.createdAt,
					number: issue.number,
					title: issue.title,
					state: issue.state === "OPEN" ? "open" : "closed",
					url: issue.url,
				}),
			);

			const newest = [...prs, ...issues].reduce<Iso | null>(
				(max, item) =>
					max === null || item.updatedAt > max ? item.updatedAt : max,
				since,
			);
			return {
				events: [...prEvents, ...issueEvents],
				cursor: newest,
				skipped: 0,
			};
		},
	};
}
