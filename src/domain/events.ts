import path from "node:path";
import { z } from "zod";

export const Source = z.enum(["t3", "claude", "codex", "git", "github"]);
export type Source = z.infer<typeof Source>;

export const RepoRoot = z
	.string()
	.refine(
		(p) =>
			path.isAbsolute(p) &&
			path.normalize(p) === p &&
			(p === "/" || !p.endsWith("/")),
		{
			message: "must be an absolute, normalized path with no trailing slash",
		},
	)
	.brand<"RepoRoot">();
export type RepoRoot = z.infer<typeof RepoRoot>;

export const RepoPath = z
	.string()
	.refine(
		(p) => p.length > 0 && !path.isAbsolute(p) && !p.split("/").includes(".."),
		{
			message: "must be a path relative to the repo root, without '..'",
		},
	)
	.brand<"RepoPath">();
export type RepoPath = z.infer<typeof RepoPath>;

export const Iso = z.iso
	.datetime({ offset: true })
	.transform((s) => new Date(s).toISOString())
	.brand<"Iso">();
export type Iso = z.infer<typeof Iso>;

export const Sha = z
	.string()
	.regex(/^[0-9a-f]{40}$/)
	.brand<"Sha">();
export type Sha = z.infer<typeof Sha>;

export const NativeRef = z.object({
	source: Source,
	nativeId: z.string().min(1),
});
export type NativeRef = z.infer<typeof NativeRef>;

const IssueNumber = z.int().positive();

const SessionEvent = z.object({
	kind: z.literal("session"),
	repo: RepoRoot,
	at: Iso,
	ref: NativeRef,
	title: z.string().nullable(),
	branch: z.string().nullable(),
	// The PRs the harness linked to this session. Only t3code records them,
	// and rows written before this field existed have none.
	pullRequests: z.array(IssueNumber).optional(),
});

const PromptEvent = z.object({
	kind: z.literal("prompt"),
	repo: RepoRoot,
	at: Iso,
	ref: NativeRef,
	session: NativeRef,
	text: z.string(),
});

export const EditTarget = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("repo"), path: RepoPath }),
	z.object({
		kind: z.literal("outside"),
		absPath: z
			.string()
			.refine(path.isAbsolute, { message: "must be absolute" }),
		role: z.enum(["plan", "memory", "scratch", "other"]),
	}),
]);
export type EditTarget = z.infer<typeof EditTarget>;

const EditEvent = z.object({
	kind: z.literal("edit"),
	repo: RepoRoot,
	at: Iso,
	ref: NativeRef,
	session: NativeRef,
	prompt: NativeRef.nullable(),
	target: EditTarget,
	diff: z.string().nullable(),
});

const CommitEvent = z.object({
	kind: z.literal("commit"),
	repo: RepoRoot,
	at: Iso,
	sha: Sha,
	parents: z.array(Sha),
	author: z.string(),
	subject: z.string(),
	paths: z.array(RepoPath),
});

const PullRequestEvent = z.object({
	kind: z.literal("pull_request"),
	repo: RepoRoot,
	at: Iso,
	number: IssueNumber,
	title: z.string(),
	state: z.enum(["open", "closed", "merged"]),
	url: z.url(),
	headBranch: z.string(),
	baseBranch: z.string(),
	mergedAt: Iso.nullable(),
	commits: z.array(Sha),
	paths: z.array(RepoPath),
	closes: z.array(IssueNumber),
});

const IssueEvent = z.object({
	kind: z.literal("issue"),
	repo: RepoRoot,
	at: Iso,
	number: IssueNumber,
	title: z.string(),
	state: z.enum(["open", "closed"]),
	url: z.url(),
});

export const SourceEvent = z.discriminatedUnion("kind", [
	SessionEvent,
	PromptEvent,
	EditEvent,
	CommitEvent,
	PullRequestEvent,
	IssueEvent,
]);
export type SourceEvent = z.infer<typeof SourceEvent>;
export type EventKind = SourceEvent["kind"];
export type EventOfKind<K extends EventKind> = Extract<
	SourceEvent,
	{ kind: K }
>;

export function keyOf(event: SourceEvent): NativeRef {
	switch (event.kind) {
		case "session":
		case "prompt":
		case "edit":
			return event.ref;
		case "commit":
			return { source: "git", nativeId: event.sha };
		case "pull_request":
		case "issue":
			return { source: "github", nativeId: String(event.number) };
		default: {
			const exhaustive: never = event;
			throw new Error(`Unhandled event kind in ${JSON.stringify(exhaustive)}`);
		}
	}
}
