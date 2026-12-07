import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SystemMap } from "../../src/map/schema.ts";
import { type ChangeSetDetail, fetchChangeSet } from "../api.ts";
import type { Layout } from "../map/layout.ts";
import { MapView } from "../map/MapView.tsx";
import {
	type ComponentChanges,
	type DiffLine,
	type FileChange,
	fileCount,
	type OutsideRole,
	parseDiff,
	type SessionChanges,
	sessionChanges,
} from "./group.ts";
import "./change-set.css";

const dayFormat = new Intl.DateTimeFormat(undefined, {
	day: "numeric",
	month: "short",
});
const timeFormat = new Intl.DateTimeFormat(undefined, {
	hour: "2-digit",
	minute: "2-digit",
});
const day = (iso: string) => dayFormat.format(new Date(iso));
const time = (iso: string) => timeFormat.format(new Date(iso));
const when = (iso: string) => `${day(iso)}, ${time(iso)}`;
function range(start: string, end: string): string {
	if (day(start) !== day(end)) return `${when(start)} – ${when(end)}`;
	return start === end ? when(start) : `${when(start)}–${time(end)}`;
}

const plural = (n: number, one: string, many = `${one}s`) =>
	`${n} ${n === 1 ? one : many}`;

// Home folders read as ~, so outside paths fit on a line.
const shortPath = (p: string) => p.replace(/^\/(?:Users|home)\/[^/]+/, "~");

const ROLE_LABEL: Record<OutsideRole, string> = {
	plan: "Plans",
	memory: "Memory",
	scratch: "Scratch",
	other: "Other",
};

type Labels = (component: string | null) => string;

/** A <details> whose body renders only while open, so closed diffs cost nothing. */
function Disclosure({
	summary,
	className,
	children,
}: {
	summary: React.ReactNode;
	className?: string;
	children: () => React.ReactNode;
}) {
	const [open, setOpen] = useState(false);
	return (
		<details
			className={className}
			open={open}
			onToggle={(e) => setOpen(e.currentTarget.open)}
		>
			<summary>{summary}</summary>
			{open && children()}
		</details>
	);
}

function PathName({ path }: { path: string }) {
	const cut = path.lastIndexOf("/") + 1;
	return (
		<span className="path" title={path}>
			<span className="dir">{path.slice(0, cut)}</span>
			<span className="base">{path.slice(cut)}</span>
		</span>
	);
}

function Stat({ added, removed }: { added: number; removed: number }) {
	if (added === 0 && removed === 0) return null;
	return (
		<span className="stat">
			{added > 0 && <span className="add">+{added}</span>}
			{removed > 0 && <span className="del">−{removed}</span>}
		</span>
	);
}

const DIFF_LINES = 400;

function DiffLines({ lines }: { lines: DiffLine[] }) {
	const [all, setAll] = useState(lines.length <= DIFF_LINES);
	const shown = all ? lines : lines.slice(0, DIFF_LINES);
	return (
		<>
			<div className="diff">
				{shown.map((l, i) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: diff lines have no identity beyond their place.
					<div key={i} className={`dl ${l.kind}`}>
						<span className="no">{l.old}</span>
						<span className="no">{l.new}</span>
						<span className="sign">
							{l.kind === "add" ? "+" : l.kind === "del" ? "−" : ""}
						</span>
						<span className="code">{l.text}</span>
					</div>
				))}
			</div>
			{!all && (
				<button
					type="button"
					className="link more"
					onClick={() => setAll(true)}
				>
					Show {plural(lines.length - DIFF_LINES, "more line")}
				</button>
			)}
		</>
	);
}

function FileDiffs({ file }: { file: FileChange }) {
	return (
		<div className="diffs">
			{file.edits.map((edit, i) => {
				const lines = parseDiff(edit.diff);
				return (
					<div key={edit.id} className="edit">
						{file.edits.length > 1 && (
							<div className="edit-head">
								Edit {i + 1} of {file.edits.length} · {time(edit.at)}
							</div>
						)}
						{lines === null ? (
							<p className="no-diff">
								The harness recorded this edit without its diff.
							</p>
						) : (
							<DiffLines lines={lines} />
						)}
					</div>
				);
			})}
		</div>
	);
}

function FileRow({ file, display }: { file: FileChange; display: string }) {
	return (
		<Disclosure
			className="file"
			summary={
				<>
					<PathName path={display} />
					<Stat added={file.added} removed={file.removed} />
					{file.edits.every((e) => parseDiff(e.diff) === null) && (
						<span className="edits">no diff recorded</span>
					)}
					{file.edits.length > 1 && (
						<span className="edits">{plural(file.edits.length, "edit")}</span>
					)}
				</>
			}
		>
			{() => <FileDiffs file={file} />}
		</Disclosure>
	);
}

function ComponentFiles({
	groups,
	labels,
}: {
	groups: ComponentChanges[];
	labels: Labels;
}) {
	return (
		<div className="groups">
			{groups.map((g) => (
				<div key={g.component ?? ""} className="group">
					<div className={`group-name${g.component === null ? " warn" : ""}`}>
						{labels(g.component)}
					</div>
					{g.files.map((f) => (
						<FileRow key={f.path} file={f} display={f.path} />
					))}
				</div>
			))}
		</div>
	);
}

function changeSummary(groups: ComponentChanges[], labels: Labels) {
	const names = groups.map((g) => labels(g.component));
	const shown =
		names.length <= 3
			? names.join(", ")
			: `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
	const added = groups.flatMap((g) => g.files).reduce((n, f) => n + f.added, 0);
	const removed = groups
		.flatMap((g) => g.files)
		.reduce((n, f) => n + f.removed, 0);
	return (
		<>
			<span className="files-count">{plural(fileCount(groups), "file")}</span>
			<span className="files-in">in {shown}</span>
			<Stat added={added} removed={removed} />
		</>
	);
}

function PromptText({ text }: { text: string }) {
	const ref = useRef<HTMLParagraphElement>(null);
	const [clamped, setClamped] = useState(false);
	const [expanded, setExpanded] = useState(false);
	useLayoutEffect(() => {
		const el = ref.current;
		if (el !== null && !expanded)
			setClamped(el.scrollHeight > el.clientHeight + 1);
	}, [expanded]);
	return (
		<>
			<p ref={ref} className={`prompt-text${expanded ? "" : " clamp"}`}>
				{text}
			</p>
			{(clamped || expanded) && (
				<button
					type="button"
					className="link"
					onClick={() => setExpanded(!expanded)}
				>
					{expanded ? "Show less" : "Show all"}
				</button>
			)}
		</>
	);
}

function Changes({
	groups,
	labels,
}: {
	groups: ComponentChanges[];
	labels: Labels;
}) {
	if (groups.length === 0) return null;
	return (
		<Disclosure className="changes" summary={changeSummary(groups, labels)}>
			{() => <ComponentFiles groups={groups} labels={labels} />}
		</Disclosure>
	);
}

function Session({
	session,
	labels,
}: {
	session: SessionChanges;
	labels: Labels;
}) {
	const outsideFiles = session.outside.reduce((n, g) => n + g.files.length, 0);
	const changed = session.prompts.filter((p) => p.fileCount > 0).length;
	const quiet =
		changed === 0 && session.unprompted.length === 0 && outsideFiles === 0;
	const head = (
		<>
			<span className="harnesses">
				{session.harnesses.map((h) => (
					<span key={h} className={`harness ${h}`}>
						{h}
					</span>
				))}
			</span>
			<h3>{session.title ?? "Untitled session"}</h3>
			<span className="session-meta">
				<span>{range(session.span.start, session.span.end)}</span>
				{session.branch !== null && (
					<span className="mono">{session.branch}</span>
				)}
				<span>
					{plural(session.prompts.length, "prompt")}
					{quiet && ", no file changes"}
					{changed > 0 && `, ${changed} with file changes`}
				</span>
			</span>
		</>
	);
	const prompts = (
		<ol className="prompts">
			{session.prompts.map((p, i) => (
				<li key={p.id} className={`prompt${p.fileCount === 0 ? " quiet" : ""}`}>
					<div className="prompt-head">
						<span className="prompt-no">{i + 1}</span>
						<time dateTime={p.at}>{time(p.at)}</time>
					</div>
					<div className="prompt-body">
						<PromptText text={p.text} />
						<Changes groups={p.components} labels={labels} />
					</div>
				</li>
			))}
			{session.unprompted.length > 0 && (
				<li className="prompt">
					<div className="prompt-head">
						<span className="prompt-no none">·</span>
					</div>
					<div className="prompt-body">
						<p className="prompt-text muted">
							Edits no prompt claims, such as a subagent's
						</p>
						<Changes groups={session.unprompted} labels={labels} />
					</div>
				</li>
			)}
		</ol>
	);
	// A session that changed nothing stays one line until opened.
	if (quiet)
		return (
			<Disclosure className="session quiet" summary={head}>
				{() => prompts}
			</Disclosure>
		);
	return (
		<article className="session">
			<div className="session-head">{head}</div>
			{prompts}
			{outsideFiles > 0 && (
				<Disclosure
					className="outside"
					summary={
						<>
							<span>Outside the repo</span>
							<span className="muted">
								{plural(outsideFiles, "file")} in{" "}
								{session.outside
									.map((g) => ROLE_LABEL[g.role].toLowerCase())
									.join(", ")}
							</span>
						</>
					}
				>
					{() => (
						<div className="groups">
							{session.outside.map((g) => (
								<div key={g.role} className="group">
									<div className="group-name">{ROLE_LABEL[g.role]}</div>
									{g.files.map((f) => (
										<FileRow
											key={f.path}
											file={f}
											display={shortPath(f.path)}
										/>
									))}
								</div>
							))}
						</div>
					)}
				</Disclosure>
			)}
		</article>
	);
}

function Header({
	detail,
	defaultBranch,
	promptCount,
}: {
	detail: ChangeSetDetail;
	defaultBranch: string;
	promptCount: number;
}) {
	const counts = [
		plural(detail.sessionCount, "session"),
		plural(promptCount, "prompt"),
		plural(detail.pathCount, "file"),
		plural(detail.commitCount, "commit"),
	].join(" · ");
	switch (detail.kind) {
		case "pull_request":
			return (
				<div className="cs-header">
					<div className="kicker">
						<span className="number">#{detail.number}</span>
						<span className={`badge ${detail.state}`}>{detail.state}</span>
						<a
							className="gh"
							href={detail.url}
							target="_blank"
							rel="noreferrer"
						>
							Open on GitHub ↗
						</a>
					</div>
					<h1>{detail.title}</h1>
					<div className="cs-meta">
						<span className="mono">
							{detail.headBranch} → {detail.baseBranch}
						</span>
						<span>active {range(detail.span.start, detail.span.end)}</span>
						{detail.mergedAt !== null && (
							<span>merged {when(detail.mergedAt)}</span>
						)}
					</div>
					{detail.issues.length > 0 && (
						<ul className="issues">
							{detail.issues.map((issue) => (
								<li key={issue.number}>
									<span className="muted">Closes</span>{" "}
									{issue.url === null ? (
										<span className="number">#{issue.number}</span>
									) : (
										<a href={issue.url} target="_blank" rel="noreferrer">
											#{issue.number}
										</a>
									)}{" "}
									<span>{issue.title ?? "issue not in the index"}</span>
									{issue.state !== null && (
										<span className={`badge ${issue.state}`}>
											{issue.state}
										</span>
									)}
								</li>
							))}
						</ul>
					)}
					<div className="counts">{counts}</div>
				</div>
			);
		case "branch":
			return (
				<div className="cs-header">
					<div className="kicker">
						<span className="badge">branch</span>
						<span className="muted">no pull request</span>
					</div>
					<h1 className="mono">{detail.branch}</h1>
					<div className="cs-meta">
						<span className="mono">
							{detail.branch} → {defaultBranch}
						</span>
						<span>active {range(detail.span.start, detail.span.end)}</span>
					</div>
					<div className="counts">{counts}</div>
				</div>
			);
		case "direct":
			return (
				<div className="cs-header">
					<div className="kicker">
						<span className="badge">direct</span>
						<span className="muted">
							committed straight to{" "}
							<span className="mono">{defaultBranch}</span>
						</span>
					</div>
					<h1>{detail.title}</h1>
					<div className="cs-meta">
						<span>{range(detail.span.start, detail.span.end)}</span>
					</div>
					<div className="counts">{counts}</div>
				</div>
			);
	}
}

function Rail({
	detail,
	layout,
	labels,
	onPickComponent,
}: {
	detail: ChangeSetDetail | null;
	layout: Layout | null;
	labels: Labels;
	onPickComponent(id: string): void;
}) {
	const byComponent = new Map<string | null, string[]>();
	for (const f of detail?.files ?? [])
		byComponent.set(f.component, [
			...(byComponent.get(f.component) ?? []),
			f.path,
		]);
	const order: (string | null)[] = [
		...(detail?.components ?? []),
		...(byComponent.has(null) ? [null] : []),
	];
	return (
		<>
			{layout !== null && (
				<div className="mini">
					<MapView
						layout={layout}
						active={detail}
						pickedComponent={null}
						onPick={onPickComponent}
					/>
				</div>
			)}
			{detail !== null && order.length > 0 && (
				<section>
					<h2>
						Files by component <span className="count">{detail.pathCount}</span>
					</h2>
					{order.map((c) => {
						const paths = byComponent.get(c) ?? [];
						return (
							<Disclosure
								key={c ?? ""}
								className={`rail-group${c === null ? " unmapped" : ""}`}
								summary={
									<>
										<span className="rail-name">{labels(c)}</span>
										<span className="count">{paths.length}</span>
									</>
								}
							>
								{() => (
									<ul className="rail-files">
										{paths.map((p) => (
											<li key={p}>
												<PathName path={p} />
											</li>
										))}
									</ul>
								)}
							</Disclosure>
						);
					})}
				</section>
			)}
			{detail !== null && detail.commits.length > 0 && (
				<section>
					<h2>
						Commits <span className="count">{detail.commits.length}</span>
					</h2>
					<ul className="commits">
						{detail.commits.map((c) => (
							<li key={c.sha}>
								<span className="sha">{c.sha.slice(0, 7)}</span>
								<span className="subject">{c.subject}</span>
								<span className="commit-meta">
									{c.author} · {when(c.at)} · {plural(c.paths.length, "file")}
								</span>
							</li>
						))}
					</ul>
				</section>
			)}
		</>
	);
}

type Load =
	| { status: "loading" }
	| { status: "error"; error: string }
	| { status: "ok"; detail: ChangeSetDetail };

export function ChangeSetView({
	id,
	refreshKey,
	layout,
	map,
	defaultBranch,
	onBack,
	onPickComponent,
}: {
	id: string;
	refreshKey: number;
	layout: Layout | null;
	map: SystemMap | null;
	defaultBranch: string;
	onBack(): void;
	onPickComponent(id: string): void;
}) {
	const [load, setLoad] = useState<Load>({ status: "loading" });
	const loadedId = useRef<string | null>(null);
	useEffect(() => {
		const abort = new AbortController();
		// A live refresh of the same change set keeps it on screen until the new data arrives.
		if (loadedId.current !== id) setLoad({ status: "loading" });
		loadedId.current = id;
		void refreshKey;
		fetchChangeSet(id, abort.signal).then(
			(detail) => {
				if (!abort.signal.aborted) setLoad({ status: "ok", detail });
			},
			(e: Error) => {
				if (!abort.signal.aborted)
					setLoad({ status: "error", error: e.message });
			},
		);
		return () => abort.abort();
	}, [id, refreshKey]);

	const detail = load.status === "ok" ? load.detail : null;
	useEffect(() => {
		if (detail === null) return;
		const name =
			detail.kind === "pull_request"
				? `#${detail.number} ${detail.title}`
				: detail.title;
		document.title = `${name} · Staithe`;
		return () => {
			document.title = "Staithe";
		};
	}, [detail]);

	const order = map?.components.map((c) => c.id) ?? [];
	const labelOf = new Map<string, string>(
		map?.components.map((c) => [c.id, c.label]) ?? [],
	);
	const labels: Labels = (c) =>
		c === null ? "Unmapped" : (labelOf.get(c) ?? c);
	const sessions = detail?.sessions.map((s) => sessionChanges(s, order)) ?? [];
	const promptCount = sessions.reduce((n, s) => n + s.prompts.length, 0);

	return (
		<main className="drill">
			<aside className="rail" aria-label="Where this change set landed">
				<button type="button" className="back" onClick={onBack}>
					<span aria-hidden="true">←</span> System map
					<kbd>Esc</kbd>
				</button>
				<Rail
					detail={detail}
					layout={layout}
					labels={labels}
					onPickComponent={onPickComponent}
				/>
			</aside>
			<div className="detail">
				<div className="detail-inner">
					{load.status === "loading" && <p className="muted">Loading…</p>}
					{load.status === "error" && (
						<p className="muted">
							Could not load this change set: {load.error}
						</p>
					)}
					{detail !== null && (
						<>
							<Header
								detail={detail}
								defaultBranch={defaultBranch}
								promptCount={promptCount}
							/>
							<section className="sessions" aria-label="Sessions">
								{sessions.length === 0 && (
									<p className="muted">
										No agent session is linked to this change set. Its commits
										are listed on the left.
									</p>
								)}
								{sessions.map((s) => (
									<Session key={s.id} session={s} labels={labels} />
								))}
							</section>
						</>
					)}
				</div>
			</div>
		</main>
	);
}
