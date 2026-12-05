import { SourceEvent } from "../src/domain/events.ts";

export const repo = "/work/demo";
const sha = (c: string) => c.repeat(40);

export const rawExamples = {
	session: {
		kind: "session",
		repo,
		at: "2026-11-20T10:00:00+01:00",
		ref: { source: "claude", nativeId: "s1" },
		title: "Add firewall rules",
		branch: "firewall",
	},
	prompt: {
		kind: "prompt",
		repo,
		at: "2026-11-20T09:01:00Z",
		ref: { source: "claude", nativeId: "p1" },
		session: { source: "claude", nativeId: "s1" },
		text: "Block traffic to the LAN.",
	},
	edit: {
		kind: "edit",
		repo,
		at: "2026-11-20T09:02:00Z",
		ref: { source: "claude", nativeId: "toolu_1" },
		session: { source: "claude", nativeId: "s1" },
		prompt: { source: "claude", nativeId: "p1" },
		target: { kind: "repo", path: "ansible/roles/nftables/tasks/main.yml" },
		diff: null,
	},
	commit: {
		kind: "commit",
		repo,
		at: "2026-11-20T09:30:00Z",
		sha: sha("a"),
		parents: [sha("b")],
		author: "Dev",
		subject: "Add firewall rules",
		paths: ["ansible/roles/nftables/tasks/main.yml"],
	},
	pull_request: {
		kind: "pull_request",
		repo,
		at: "2026-11-20T09:40:00Z",
		number: 51,
		title: "Add firewall rules",
		state: "open",
		url: "https://github.com/example/demo/pull/51",
		headBranch: "firewall",
		baseBranch: "main",
		mergedAt: null,
		commits: [sha("a")],
		paths: ["ansible/roles/nftables/tasks/main.yml"],
		closes: [43],
	},
	issue: {
		kind: "issue",
		repo,
		at: "2026-11-19T12:00:00Z",
		number: 43,
		title: "Sandbox can reach the LAN",
		state: "open",
		url: "https://github.com/example/demo/issues/43",
	},
} as const;

export const examples = Object.values(rawExamples).map((raw) =>
	SourceEvent.parse(raw),
);
