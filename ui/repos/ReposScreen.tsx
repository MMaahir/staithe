import { type MouseEvent, useEffect, useState } from "react";
import type { RepoActivity, RepoInfo } from "../api.ts";
import { ago, groupRepos } from "./group.ts";
import "./repos.css";

type LinkProps = { href: string; onClick(e: MouseEvent): void };

/** Props for an `<a>` that runs `go` on a plain click and leaves a modified click, such as one that opens a new tab, to the browser. */
export function inPlace(href: string, go: () => void): LinkProps {
	return {
		href,
		onClick(e) {
			if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
				return;
			e.preventDefault();
			go();
		},
	};
}

/** Props for an `<a>` that opens a repo's map, or one of its change sets. */
export type Link = (repo: string, changeSet: string | null) => LinkProps;

const HARNESSES: (keyof RepoActivity["sessions"])[] = ["t3", "claude", "codex"];

const day = new Intl.DateTimeFormat(undefined, {
	day: "numeric",
	month: "short",
});

const count = new Intl.NumberFormat();

// The command that writes the map file Staithe reads for this repo.
// The command that writes this repo's map. `--out` appears only when the map
// lives outside the repo, as it does under `staithe serve --maps`.
export function inferCommand(
	repo: RepoInfo,
	{ multiline = false }: { multiline?: boolean } = {},
): string {
	const command = `staithe map infer ${repo.root}`;
	if (repo.map.file === `${repo.root}/staithe.map.yaml`) return command;
	return `${command}${multiline ? " \\\n  " : " "}--out ${repo.map.file}`;
}

// Re-renders every minute so "4 min ago" stays true on a screen left open.
function useNow(): number {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 60_000);
		return () => clearInterval(timer);
	}, []);
	return now;
}

function CopyCommand({ command }: { command: string }) {
	const [copied, setCopied] = useState(false);
	return (
		<button
			type="button"
			className="command"
			title={`${command}\nClick to copy.`}
			onClick={() =>
				navigator.clipboard.writeText(command).then(() => {
					setCopied(true);
					setTimeout(() => setCopied(false), 1500);
				})
			}
		>
			<code>{command}</code>
			<span className="copy">{copied ? "Copied" : "Copy"}</span>
		</button>
	);
}

// A quiet repo names its missing map without the command, to keep the older group calm.
function MapNote({ repo, quiet }: { repo: RepoInfo; quiet: boolean }) {
	const unmapped = repo.activity.unmappedPaths;
	const paths = `${count.format(unmapped)} unmapped ${unmapped === 1 ? "path" : "paths"}`;
	if (repo.map.status === "ok")
		return unmapped === 0 ? null : <p className="map-note warn">{paths}</p>;
	return (
		<>
			<p className="map-note">
				<b>
					{repo.map.status === "missing"
						? "No system map"
						: "Map does not parse"}
				</b>
				{unmapped > 0 && <span> · {paths}</span>}
			</p>
			{!quiet && <CopyCommand command={inferCommand(repo)} />}
		</>
	);
}

function More({ shown, total }: { shown: number; total: number }) {
	return total > shown ? <li className="more">+{total - shown} more</li> : null;
}

function Row({
	repo,
	now,
	link,
	quiet,
}: {
	repo: RepoInfo;
	now: number;
	link: Link;
	quiet: boolean;
}) {
	const a = repo.activity;
	return (
		<li className="repo">
			<div className="cell who">
				<div className="name-line">
					<a className="name" {...link(repo.id, null)}>
						{repo.id}
					</a>
					<span className="when">
						{a.lastActivity === null
							? "no agent activity"
							: ago(a.lastActivity, now)}
					</span>
				</div>
				<p className="path" title={repo.root}>
					{repo.root}
				</p>
				<MapNote repo={repo} quiet={quiet} />
			</div>
			<div className="cell">
				{HARNESSES.every((h) => a.sessions[h] === 0) ? (
					<span className="none">None</span>
				) : (
					<ul className="harnesses">
						{HARNESSES.map((h) => (
							<li
								key={h}
								className={
									a.sessions[h] === 0 ? "harness none" : `harness ${h}`
								}
							>
								{h} <b>{a.sessions[h]}</b>
							</li>
						))}
					</ul>
				)}
			</div>
			<div className="cell">
				{a.openPullRequests.count === 0 ? (
					<span className="none">None open</span>
				) : (
					<ul className="links">
						{a.openPullRequests.recent.map((pr) => (
							<li key={pr.id}>
								<a {...link(repo.id, pr.id)} title={pr.title}>
									<span className="number">#{pr.number}</span> {pr.title}
								</a>
							</li>
						))}
						<More
							shown={a.openPullRequests.recent.length}
							total={a.openPullRequests.count}
						/>
					</ul>
				)}
			</div>
			<div className="cell">
				{a.branches.count === 0 ? (
					<span className="none">None</span>
				) : (
					<ul className="links">
						{a.branches.recent.map((b) => (
							<li key={b.id}>
								<a {...link(repo.id, b.id)} className="branch" title={b.title}>
									{b.title}
								</a>
							</li>
						))}
						<More shown={a.branches.recent.length} total={a.branches.count} />
					</ul>
				)}
			</div>
			<div className="cell">
				{a.lastMerged === null ? (
					<span className="none">None</span>
				) : (
					<ul className="links">
						<li>
							<a
								{...link(repo.id, a.lastMerged.id)}
								className="wrap"
								title={a.lastMerged.title}
							>
								<span className="number">#{a.lastMerged.number}</span>{" "}
								{a.lastMerged.title}
							</a>
						</li>
						<li className="more">{day.format(new Date(a.lastMerged.at))}</li>
					</ul>
				)}
			</div>
		</li>
	);
}

function Columns({ days }: { days: number }) {
	return (
		<div className="columns" aria-hidden="true">
			<span>Repo</span>
			<span>Sessions, {days} days</span>
			<span>Open PRs</span>
			<span>Branches without a PR</span>
			<span>Latest merged</span>
		</div>
	);
}

/** Every repo Staithe knows, the ones agents worked in lately first. */
export function ReposScreen({
	repos,
	link,
}: {
	repos: RepoInfo[] | null;
	link: Link;
}) {
	const now = useNow();
	if (repos === null) return <p className="repos muted">Loading…</p>;
	if (repos.length === 0)
		return (
			<div className="repos">
				<div className="empty">
					<h2>No repos yet</h2>
					<p>
						Staithe lists every repo that Claude Code, Codex, or t3code has
						worked in. Start a session in a repo, then reload.
					</p>
				</div>
			</div>
		);
	const { active, older } = groupRepos(repos);
	const since = repos[0]?.activity.since ?? new Date(now).toISOString();
	const days = Math.round((now - Date.parse(since)) / (24 * 60 * 60 * 1000));
	const rows = (list: RepoInfo[], quiet: boolean) =>
		list.map((r) => (
			<Row key={r.id} repo={r} now={now} link={link} quiet={quiet} />
		));
	return (
		<div className="repos">
			<section aria-labelledby="repos-active">
				<h1 id="repos-active">
					Active in the last {days} days
					<span className="count">{active.length}</span>
				</h1>
				{active.length === 0 ? (
					<p className="muted">
						No agent worked in any repo in the last {days} days.
					</p>
				) : (
					<>
						<Columns days={days} />
						<ul className="table">{rows(active, false)}</ul>
					</>
				)}
			</section>
			{older.length > 0 && (
				<section aria-labelledby="repos-older" className="older">
					<h1 id="repos-older">
						Older<span className="count">{older.length}</span>
					</h1>
					<ul className="table">{rows(older, true)}</ul>
				</section>
			)}
		</div>
	);
}
