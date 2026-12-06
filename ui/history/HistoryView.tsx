import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChangeSetSummary } from "../api.ts";
import {
	axisTicks,
	historyRows,
	historyWindow,
	type MapRows,
	type Mark,
	placeMarks,
	type TimeWindow,
} from "./timeline.ts";
import "./history.css";

const LANE = 14;
const ROW_PAD = 16;

const day = new Intl.DateTimeFormat(undefined, {
	day: "numeric",
	month: "short",
});

function kindClass(cs: ChangeSetSummary): string {
	switch (cs.kind) {
		case "pull_request":
			return `pr ${cs.state}`;
		case "branch":
			return "branch";
		case "direct":
			return "direct";
	}
}

function name(cs: ChangeSetSummary): string {
	return cs.kind === "pull_request" ? `#${cs.number} ${cs.title}` : cs.title;
}

function when(cs: ChangeSetSummary): string {
	const start = day.format(new Date(cs.span.start));
	const end = day.format(new Date(cs.span.end));
	const range = start === end ? start : `${start} – ${end}`;
	switch (cs.kind) {
		case "pull_request":
			return `${cs.state[0]?.toUpperCase()}${cs.state.slice(1)} PR · ${range}`;
		case "branch":
			return `Branch · ${range}`;
		case "direct":
			return `${cs.commitCount === 1 ? "Commit" : `${cs.commitCount} commits`} on the default branch · ${range}`;
	}
}

type Hovered = { changeSet: ChangeSetSummary; box: DOMRect };

function Tooltip({ hovered }: { hovered: Hovered }) {
	const { changeSet: cs, box } = hovered;
	const below = box.top < 140;
	const left = Math.min(
		Math.max(box.left + box.width / 2, 170),
		window.innerWidth - 170,
	);
	return (
		<div
			className={`history-tip${below ? " below" : ""}`}
			role="tooltip"
			style={{ left, top: below ? box.bottom + 8 : box.top - 8 }}
		>
			<span className="history-tip-title">
				{cs.kind === "pull_request" && (
					<span className="number">#{cs.number}</span>
				)}
				{cs.title}
			</span>
			<span className="history-tip-meta">{when(cs)}</span>
		</div>
	);
}

const LEGEND = [
	["pr open", "Open PR"],
	["pr merged", "Merged PR"],
	["pr closed", "Closed PR"],
	["branch", "Branch"],
	["direct", "Direct commit"],
] as const;

export function HistoryView({
	hidden,
	map,
	changeSets,
	error,
	days,
	onOpen,
}: {
	hidden: boolean;
	map: MapRows | null;
	/** Null while loading. */
	changeSets: ChangeSetSummary[] | null;
	error: string | null;
	days: number | null;
	onOpen(id: string): void;
}) {
	const scaleRef = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(0);
	const [hoverRow, setHoverRow] = useState<Set<string> | null>(null);
	const [hovered, setHovered] = useState<Hovered | null>(null);

	useLayoutEffect(() => {
		const el = scaleRef.current;
		if (el === null) return;
		const observer = new ResizeObserver(([entry]) =>
			setWidth(Math.floor(entry?.contentRect.width ?? 0)),
		);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);

	const groups = useMemo(
		() => historyRows(map, changeSets ?? []),
		[map, changeSets],
	);
	// The window ends when the data arrived, like the request that fetched it.
	const timeWindow: TimeWindow = useMemo(
		() => historyWindow(changeSets ?? [], days, Date.now()),
		[changeSets, days],
	);
	const placed = useMemo(
		() =>
			groups.map((g) =>
				g.rows.map((row) => ({
					row,
					...placeMarks(row.changeSets, timeWindow, width),
				})),
			),
		[groups, timeWindow, width],
	);
	const ticks = useMemo(
		() => axisTicks(timeWindow, width),
		[timeWindow, width],
	);

	const lit = hovered !== null ? new Set([hovered.changeSet.id]) : hoverRow;
	const shown = new Set(
		groups.flatMap((g) => g.rows.flatMap((r) => r.changeSets.map((c) => c.id))),
	).size;

	const markEl = (mark: Mark<ChangeSetSummary>) => {
		const cs = mark.changeSet;
		const state = lit === null ? "" : lit.has(cs.id) ? " lit" : " dim";
		const show = (e: { currentTarget: HTMLElement }) =>
			setHovered({
				changeSet: cs,
				box: e.currentTarget.getBoundingClientRect(),
			});
		return (
			<button
				type="button"
				key={cs.id}
				className={`mark ${kindClass(cs)}${mark.dot ? " dot" : ""}${mark.clipped ? " clipped" : ""}${state}`}
				style={{
					left: mark.x,
					width: mark.width,
					top: ROW_PAD / 2 + mark.lane * LANE,
				}}
				aria-label={`${name(cs)}. ${when(cs)}`}
				onMouseEnter={show}
				onFocus={show}
				onMouseLeave={() => setHovered(null)}
				onBlur={() => setHovered(null)}
				onClick={() => {
					setHovered(null);
					onOpen(cs.id);
				}}
			/>
		);
	};

	return (
		<section className="history" hidden={hidden} aria-label="History">
			<div className="history-bar">
				<span className="focus-meta">
					{changeSets === null
						? error === null
							? "Loading…"
							: `Could not load this repo: ${error}`
						: `${shown} change sets changed files in ${days === null ? "all time" : `the last ${days} days`}.`}
					{map === null &&
						changeSets !== null &&
						" This repo has no system map, so every file counts as unmapped."}
				</span>
				<ul className="history-legend">
					{LEGEND.map(([cls, label]) => (
						<li key={cls}>
							<span className={`swatch ${cls}`} />
							{label}
						</li>
					))}
				</ul>
			</div>
			<div className="history-scroll">
				<div className="history-axis">
					<div className="history-label" />
					<div className="history-track">
						<div className="history-scale" ref={scaleRef}>
							{ticks.map((t) => (
								<span key={t.at} className="tick" style={{ left: t.x }}>
									{t.label}
								</span>
							))}
						</div>
					</div>
				</div>
				<div className="history-rows">
					<div className="history-grid" aria-hidden="true">
						<div className="history-scale">
							{ticks.map((t) => (
								<span key={t.at} className="gridline" style={{ left: t.x }} />
							))}
						</div>
					</div>
					{groups.map((g, gi) => (
						<Fragment key={g.layer ?? ""}>
							<h3 className="history-layer">{g.layer ?? "Outside the map"}</h3>
							{placed[gi]?.map(({ row, marks, lanes }) => (
								// biome-ignore lint/a11y/noStaticElementInteractions: hover only highlights; each mark is a button.
								<div
									key={row.component ?? ""}
									className={`history-row${row.component === null ? " unmapped" : ""}${row.changeSets.length === 0 ? " quiet" : ""}`}
									style={{ height: ROW_PAD + lanes * LANE }}
									onMouseEnter={() =>
										setHoverRow(new Set(row.changeSets.map((c) => c.id)))
									}
									onMouseLeave={() => setHoverRow(null)}
								>
									<div className="history-label">
										<span className="history-name">{row.label}</span>
										<span className="count">{row.changeSets.length}</span>
									</div>
									<div className="history-track">
										<div className="history-scale">{marks.map(markEl)}</div>
									</div>
								</div>
							))}
						</Fragment>
					))}
				</div>
			</div>
			{hovered !== null && <Tooltip hovered={hovered} />}
		</section>
	);
}
