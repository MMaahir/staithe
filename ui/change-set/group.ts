import type { ChangeSetDetail, EditView } from "../../src/query/change-sets.ts";

type SessionDetail = ChangeSetDetail["sessions"][number];
type OutsideTarget = Extract<EditView["target"], { kind: "outside" }>;
export type OutsideRole = OutsideTarget["role"];

/** One file's edits in time order, with the lines they added and removed. */
export type FileChange = {
	path: string;
	edits: EditView[];
	added: number;
	removed: number;
};

/** Files under one component, or under no component when `component` is null. */
export type ComponentChanges = {
	component: string | null;
	files: FileChange[];
};

export type PromptChanges = {
	id: string;
	at: string;
	text: string;
	components: ComponentChanges[];
	fileCount: number;
};

export type SessionChanges = {
	id: string;
	/** The harnesses that recorded this session, in the order the index merged them. */
	harnesses: string[];
	title: string | null;
	branch: string | null;
	span: { start: string; end: string };
	/** Every prompt in order, including those that changed nothing. */
	prompts: PromptChanges[];
	/** Repo edits that no prompt claims, such as a subagent's. */
	unprompted: ComponentChanges[];
	/** Edits to plans, memory, and scratch files outside the repo, by role. */
	outside: { role: OutsideRole; files: FileChange[] }[];
};

const ROLE_ORDER: readonly OutsideRole[] = [
	"plan",
	"memory",
	"scratch",
	"other",
];

function byFile(edits: readonly EditView[], key: (e: EditView) => string) {
	const files = new Map<string, FileChange>();
	for (const edit of [...edits].sort((a, b) => a.at.localeCompare(b.at))) {
		const path = key(edit);
		const file = files.get(path) ?? { path, edits: [], added: 0, removed: 0 };
		const stat = diffStat(edit.diff);
		file.edits.push(edit);
		file.added += stat.added;
		file.removed += stat.removed;
		files.set(path, file);
	}
	return [...files.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Repo edits grouped by file, then by component in map order. Components the
 * map does not list come after it, and files no component claims come last.
 */
export function groupByComponent(
	edits: readonly EditView[],
	order: readonly string[],
): ComponentChanges[] {
	const groups = new Map<string | null, EditView[]>();
	for (const edit of edits) {
		if (edit.target.kind !== "repo") continue;
		const key = edit.target.component;
		groups.set(key, [...(groups.get(key) ?? []), edit]);
	}
	const rank = (c: string | null) =>
		c === null ? Number.POSITIVE_INFINITY : order.indexOf(c) >>> 0;
	return [...groups]
		.sort(([a], [b]) => rank(a) - rank(b) || (a ?? "").localeCompare(b ?? ""))
		.map(([component, group]) => ({
			component,
			files: byFile(group, (e) =>
				e.target.kind === "repo" ? e.target.path : "",
			),
		}));
}

export const fileCount = (groups: readonly ComponentChanges[]): number =>
	groups.reduce((n, g) => n + g.files.length, 0);

const harnessOf = (member: string): string => member.split(":", 1)[0] ?? member;

/** One session as the drilldown shows it, with component order taken from the map. */
export function sessionChanges(
	session: SessionDetail,
	order: readonly string[],
): SessionChanges {
	const allEdits = [
		...session.prompts.flatMap((p) => p.edits),
		...session.otherEdits,
	];
	const outside = new Map<OutsideRole, EditView[]>();
	for (const edit of allEdits)
		if (edit.target.kind === "outside")
			outside.set(edit.target.role, [
				...(outside.get(edit.target.role) ?? []),
				edit,
			]);
	return {
		id: session.id,
		harnesses: [...new Set(session.members.map(harnessOf))],
		title: session.title,
		branch: session.branch,
		span: session.span,
		prompts: session.prompts.map((p) => {
			const components = groupByComponent(p.edits, order);
			return {
				id: p.id,
				at: p.at,
				text: p.text,
				components,
				fileCount: fileCount(components),
			};
		}),
		unprompted: groupByComponent(session.otherEdits, order),
		outside: ROLE_ORDER.flatMap((role) => {
			const edits = outside.get(role);
			return edits === undefined
				? []
				: [
						{
							role,
							files: byFile(edits, (e) =>
								e.target.kind === "outside" ? e.target.absPath : "",
							),
						},
					];
		}),
	};
}

export type DiffLine = {
	kind: "hunk" | "add" | "del" | "context" | "note";
	text: string;
	/** Line numbers in the old and new file, where the diff says. */
	old: number | null;
	new: number | null;
};

const HUNK = /^@@(?: -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@)?/;

const line = (kind: DiffLine["kind"], text: string): DiffLine => ({
	kind,
	text,
	old: null,
	new: null,
});

// A unified diff, from its first hunk on, or a bare run of +, -, and space lines.
function unified(raw: string): DiffLine[] | null {
	const all = (raw.endsWith("\n") ? raw.slice(0, -1) : raw).split("\n");
	const first = all.findIndex((l) => HUNK.test(l));
	const body = first === -1 ? all : all.slice(first);
	if (first === -1 && !body.every((l) => /^[-+ \\]/.test(l))) return null;
	const lines: DiffLine[] = [];
	let oldNo: number | null = null;
	let newNo: number | null = null;
	const next = (n: number | null) => (n === null ? null : n + 1);
	for (const text of body) {
		const hunk = HUNK.exec(text);
		if (hunk !== null) {
			oldNo = hunk[1] === undefined ? null : Number(hunk[1]);
			newNo = hunk[2] === undefined ? null : Number(hunk[2]);
			lines.push(line("hunk", text));
		} else if (text.startsWith("+")) {
			lines.push({ ...line("add", text.slice(1)), new: newNo });
			newNo = next(newNo);
		} else if (text.startsWith("-")) {
			lines.push({ ...line("del", text.slice(1)), old: oldNo });
			oldNo = next(oldNo);
		} else if (text.startsWith("\\")) lines.push(line("note", text));
		else {
			lines.push({
				kind: "context",
				text: text.slice(1),
				old: oldNo,
				new: newNo,
			});
			oldNo = next(oldNo);
			newNo = next(newNo);
		}
	}
	return lines;
}

// An edit tool's input: the text it replaced and its replacement, or a new file's content.
function toolInput(raw: string): DiffLine[] | null {
	let input: Record<string, unknown>;
	try {
		input = Object(JSON.parse(raw));
	} catch {
		return null;
	}
	const { oldString, newString, content } = input;
	const lines = (kind: "add" | "del", text: string) =>
		text.split("\n").map((t) => line(kind, t));
	if (typeof oldString === "string" && typeof newString === "string")
		return [...lines("del", oldString), ...lines("add", newString)];
	if (typeof content === "string") return lines("add", content);
	return null;
}

/**
 * The lines an edit changed, or null when its record holds no diff. Harnesses
 * record a unified diff, the edit tool's input as JSON, or only the tool's
 * reply ("The file ... has been updated"), which says nothing about the change.
 */
export function parseDiff(raw: string | null): DiffLine[] | null {
	if (raw === null || raw.trim() === "") return null;
	return raw.trimStart().startsWith("{") ? toolInput(raw) : unified(raw);
}

/** Lines an edit added and removed. */
export function diffStat(raw: string | null): {
	added: number;
	removed: number;
} {
	const lines = parseDiff(raw) ?? [];
	return {
		added: lines.filter((l) => l.kind === "add").length,
		removed: lines.filter((l) => l.kind === "del").length,
	};
}
