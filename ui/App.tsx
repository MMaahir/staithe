import { useEffect, useMemo, useRef, useState } from "react";
import {
	type ChangeSetSummary,
	fetchRepoData,
	fetchRepos,
	type RepoData,
	type RepoInfo,
} from "./api.ts";
import { ChangeSetList } from "./ChangeSetList.tsx";
import { ChangeSetView } from "./change-set/ChangeSetView.tsx";
import { HistoryView } from "./history/HistoryView.tsx";
import { useLive } from "./live.ts";
import { type Layout, layoutMap } from "./map/layout.ts";
import { MapView } from "./map/MapView.tsx";
import { activeChangeSet, groupChangeSets } from "./map/selection.ts";
import { inPlace, ReposScreen } from "./repos/ReposScreen.tsx";
import { formatRoute, parseRoute, type Route, WINDOWS } from "./route.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOME = { repo: null, changeSet: null, component: null };
const pageOf = (r: Route) => `${r.repo}/${r.changeSet}`;

let canvas: CanvasRenderingContext2D | null = null;
function measure(text: string, font: string): number {
	canvas ??= document.createElement("canvas").getContext("2d");
	if (canvas === null) return text.length * 7;
	canvas.font = font;
	return canvas.measureText(text).width;
}

type Load =
	| { status: "loading" }
	| { status: "error"; error: string }
	| { status: "ok"; repoId: string; data: RepoData; layout: Layout | null };

// The command that writes the map file Staithe reads for this repo.
function inferCommand(repo: RepoInfo): string {
	const own = `${repo.root}/staithe.map.yaml`;
	return repo.map.file === own
		? `staithe map infer ${repo.root}`
		: `staithe map infer ${repo.root} \\\n  --out ${repo.map.file}`;
}

function windowLabel(days: number | null): string {
	return days === null ? "all time" : `the last ${days} days`;
}

function FocusBar({
	active,
	picked,
	total,
	days,
	hasMap,
	onClear,
}: {
	active: ChangeSetSummary | null;
	picked: { label: string; count: number } | null;
	total: number;
	days: number | null;
	hasMap: boolean;
	onClear(): void;
}) {
	if (active !== null) {
		const name =
			active.kind === "pull_request"
				? `#${active.number} ${active.title}`
				: active.title;
		return (
			<div className="focus">
				<span className="focus-title">{name}</span>
				<span className="focus-meta">
					{hasMap && `${active.components.length} components · `}
					{active.pathCount} files ·{" "}
					<span className={active.unmapped.length > 0 ? "warn" : ""}>
						{active.unmapped.length} unmapped
					</span>
				</span>
			</div>
		);
	}
	if (picked !== null)
		return (
			<div className="focus">
				<span className="focus-title">{picked.label}</span>
				<span className="focus-meta">
					{picked.count} of {total} change sets touched it in{" "}
					{windowLabel(days)}
				</span>
				<button type="button" className="link" onClick={onClear}>
					Show all
				</button>
			</div>
		);
	return (
		<div className="focus">
			<span className="focus-meta">
				{total} change sets in {windowLabel(days)}.
				{hasMap &&
					" Point at one to light up what it changed, or pick a component to filter the list."}
			</span>
		</div>
	);
}

export function App() {
	const [route, setRoute] = useState<Route>(() =>
		parseRoute(window.location.search),
	);
	const [repos, setRepos] = useState<RepoInfo[] | null>(null);
	const [reposError, setReposError] = useState<string | null>(null);
	const [load, setLoad] = useState<Load>({ status: "loading" });
	const [hover, setHover] = useState<string | null>(null);
	const [showEmptyBranches, setShowEmptyBranches] = useState(false);
	const [liveTick, setLiveTick] = useState(0);
	const respondedAt = useRef<number | null>(null);
	const measured = useRef(false);
	// The repo and change set the current history entry shows, so opening one adds an entry.
	const shown = useRef(pageOf(route));
	// Layouts by map content, so a new time window does not lay the map out again.
	const layouts = useRef(new Map<string, Layout>());

	const update = (patch: Partial<Route>) =>
		setRoute((r) => ({ ...r, ...patch }));
	const linkTo = (patch: Partial<Route>) =>
		inPlace(formatRoute({ ...route, ...patch }) || "/", () => update(patch));

	useEffect(() => {
		const url = formatRoute(route) || "/";
		if (pageOf(route) === shown.current)
			window.history.replaceState(null, "", url);
		else window.history.pushState(null, "", url);
		shown.current = pageOf(route);
	}, [route]);

	useEffect(() => {
		const onPop = () => {
			const popped = parseRoute(window.location.search);
			shown.current = pageOf(popped);
			setRoute(popped);
		};
		window.addEventListener("popstate", onPop);
		return () => window.removeEventListener("popstate", onPop);
	}, []);

	useEffect(() => {
		fetchRepos().then(setRepos, (e: Error) => setReposError(e.message));
	}, []);

	const repo = repos?.find((r) => r.id === route.repo) ?? null;

	// A new repo list gives a new `repo` object, which reloads its change sets.
	useLive(repo?.id ?? null, () => {
		setLiveTick((tick) => tick + 1);
		fetchRepos().then(setRepos, (e: Error) => setReposError(e.message));
	});

	useEffect(() => {
		if (repo === null) return;
		const abort = new AbortController();
		// A new window for the same repo keeps the current view until it answers.
		setLoad((l) =>
			l.status === "ok" && l.repoId === repo.id ? l : { status: "loading" },
		);
		const from =
			route.days === null ? null : new Date(Date.now() - route.days * DAY_MS);
		fetchRepoData(repo.id, from, abort.signal).then(
			async (data) => {
				respondedAt.current ??= performance.now();
				let layout: Layout | null = null;
				if (data.map.status === "ok") {
					const key = JSON.stringify(data.map.map);
					layout =
						layouts.current.get(key) ??
						(await layoutMap(data.map.map, measure));
					layouts.current.set(key, layout);
				}
				if (!abort.signal.aborted)
					setLoad({ status: "ok", repoId: repo.id, data, layout });
			},
			(e: Error) => {
				if (!abort.signal.aborted)
					setLoad({ status: "error", error: e.message });
			},
		);
		return () => abort.abort();
	}, [repo, route.days]);

	// The first time a repo's list and map are both on screen, record the
	// "staithe:first-render" measure from the API's answer to the frame after.
	const ready = load.status === "ok";
	useEffect(() => {
		const start = respondedAt.current;
		if (!ready || start === null || measured.current) return;
		measured.current = true;
		requestAnimationFrame(() =>
			setTimeout(() => performance.measure("staithe:first-render", { start })),
		);
	}, [ready]);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape")
				setRoute((r) =>
					r.changeSet !== null
						? { ...r, changeSet: null }
						: { ...r, component: null },
				);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);

	const changeSets = load.status === "ok" ? load.data.changeSets : [];
	const map =
		load.status === "ok" && load.data.map.status === "ok"
			? load.data.map.map
			: null;
	const component =
		map?.components.some((c) => c.id === route.component) === true
			? route.component
			: null;
	const grouped = useMemo(
		() => groupChangeSets(changeSets, { component, showEmptyBranches }),
		[changeSets, component, showEmptyBranches],
	);
	const visible = [
		...grouped.pullRequests,
		...grouped.branches,
		...grouped.direct,
	];
	const active = activeChangeSet(visible, {
		changeSet: route.changeSet,
		hover,
		component,
	});
	const pickedComponent =
		component === null
			? null
			: {
					label:
						map?.components.find((c) => c.id === component)?.label ?? component,
					count: changeSets.filter((cs) =>
						cs.components.some((id) => id === component),
					).length,
				};

	if (reposError !== null)
		return <p className="fatal">Staithe could not list repos: {reposError}</p>;

	return (
		<div className="app">
			<header className={repo === null ? "home" : undefined}>
				<span className="wordmark">Staithe</span>
				<a
					className="crumb"
					aria-current={repo === null ? "page" : undefined}
					{...linkTo(HOME)}
				>
					All repos
				</a>
				<label className="picker">
					<span className="sr-only">Repo</span>
					<select
						value={repo?.id ?? ""}
						onChange={(e) =>
							update({ repo: e.target.value, changeSet: null, component: null })
						}
					>
						{repos?.map((r) => (
							<option key={r.id} value={r.id}>
								{r.id}
							</option>
						))}
					</select>
				</label>
				<fieldset className="windows tabs">
					<legend className="sr-only">View</legend>
					{(["map", "history"] as const).map((view) => (
						<button
							type="button"
							key={view}
							aria-pressed={route.view === view}
							onClick={() => update({ view, changeSet: null })}
						>
							{view === "map" ? "Map" : "History"}
						</button>
					))}
				</fieldset>
				{repo !== null && <span className="root">{repo.root}</span>}
				<fieldset className="windows">
					<legend className="sr-only">Time window</legend>
					{WINDOWS.map((w) => (
						<button
							type="button"
							key={w.label}
							aria-pressed={w.days === route.days}
							onClick={() => update({ days: w.days })}
						>
							{w.label}
						</button>
					))}
				</fieldset>
			</header>
			{repo === null && (
				<ReposScreen
					repos={repos}
					link={(id, changeSet) => linkTo({ ...HOME, repo: id, changeSet })}
				/>
			)}
			{repo !== null && route.changeSet !== null && (
				<ChangeSetView
					id={route.changeSet}
					refreshKey={liveTick}
					layout={load.status === "ok" ? load.layout : null}
					map={map}
					defaultBranch={repo?.defaultBranch ?? "main"}
					onBack={() => update({ changeSet: null })}
					onPickComponent={(id) =>
						update({ changeSet: null, component: id, view: "map" })
					}
				/>
			)}
			{repo !== null && route.view === "history" && (
				<HistoryView
					hidden={route.changeSet !== null}
					map={map}
					changeSets={load.status === "ok" ? changeSets : null}
					error={load.status === "error" ? load.error : null}
					days={route.days}
					onOpen={(id) => update({ changeSet: id, repo: repo?.id ?? null })}
				/>
			)}
			{/* Hidden, not unmounted, so the list keeps its scroll when you come back. */}
			<main
				hidden={
					repo === null || route.changeSet !== null || route.view === "history"
				}
			>
				{/* biome-ignore lint/a11y/useKeyWithClickEvents: Escape clears the selection from the keyboard. */}
				<section
					className="stage"
					aria-label="System map"
					onClick={(e) => {
						if (e.target === e.currentTarget)
							update({ changeSet: null, component: null });
					}}
				>
					{load.status === "ok" && (
						<FocusBar
							hasMap={map !== null}
							active={active}
							picked={pickedComponent}
							total={changeSets.length}
							days={route.days}
							onClear={() => update({ component: null })}
						/>
					)}
					<div className="canvas">
						{load.status === "error" && (
							<p className="empty">Could not load this repo: {load.error}</p>
						)}
						{load.status === "ok" && load.layout !== null && (
							<MapView
								layout={load.layout}
								active={active}
								pickedComponent={component}
								onPick={(id) =>
									update({ component: id === component ? null : id })
								}
							/>
						)}
						{load.status === "ok" &&
							load.data.map.status !== "ok" &&
							repo !== null && (
								<div className="empty">
									<h2>
										{load.data.map.status === "missing"
											? `${repo.id} has no system map yet`
											: `${repo.id}'s system map does not parse`}
									</h2>
									{load.data.map.status === "invalid" && (
										<pre className="error">{load.data.map.error}</pre>
									)}
									<p>
										An agent can infer one from the code. Run this, then reload:
									</p>
									<pre>
										<code>{inferCommand(repo)}</code>
									</pre>
									<p className="muted">
										Until then, the change sets are listed without the
										components they touched.
									</p>
								</div>
							)}
					</div>
				</section>
				<aside className="list" aria-label="Change sets">
					{load.status === "ok" && (
						<>
							{visible.length === 0 && grouped.hiddenBranches === 0 && (
								<p className="muted">
									{component === null
										? `Nothing changed in ${windowLabel(route.days)}.`
										: "No change set in this window touched this component."}
								</p>
							)}
							<ChangeSetList
								grouped={grouped}
								showEmptyBranches={showEmptyBranches}
								onShowEmptyBranches={setShowEmptyBranches}
								activeId={active?.id ?? null}
								selectedId={route.changeSet}
								onHover={setHover}
								onSelect={(id) => {
									setHover(null);
									update({ changeSet: id, repo: repo?.id ?? null });
								}}
							/>
						</>
					)}
					{load.status === "loading" && <p className="muted">Loading…</p>}
				</aside>
			</main>
		</div>
	);
}
