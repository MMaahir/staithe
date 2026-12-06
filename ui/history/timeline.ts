/** What the timeline needs from a change set. API summaries fit it. */
export type Dated = {
	id: string;
	span: { start: string; end: string };
	components: readonly string[];
	unmapped: readonly unknown[];
};

/** The parts of a system map the rows read. */
export type MapRows = {
	components: readonly { id: string; label: string; layer: string }[];
};

/** One component, or the unmapped row when `component` is null, with the change sets that touched it. */
export type Row<T> = {
	component: string | null;
	label: string;
	changeSets: T[];
};

/** The rows of one map layer. The unmapped row sits in a group with a null layer. */
export type RowGroup<T> = { layer: string | null; rows: Row<T>[] };

/** Times in ms since the epoch. */
export type TimeWindow = { start: number; end: number };

/** A change set drawn on a row, in px from the left of the scale. */
export type Mark<T> = {
	changeSet: T;
	x: number;
	width: number;
	/** Too short to draw as a bar, so drawn as a dot centred on the span. */
	dot: boolean;
	/** Began before the window, so the bar is cut at the left edge. */
	clipped: boolean;
	lane: number;
};

export type Tick = { at: number; x: number; label: string };

export const DAY_MS = 24 * 60 * 60 * 1000;
export const DOT = 8;
/** Spans narrower than this draw as a dot, since a shorter bar reads as a square. */
export const MIN_BAR = 12;
export const MAX_LANES = 6;
/** Space kept between marks that share a lane. */
const LANE_GAP = 3;
/** The least space between two axis labels. */
export const MIN_TICK_GAP = 64;
/** Room the last label needs before the right edge. */
const LABEL_ROOM = 44;

/**
 * One row per map component, grouped by layer in the order each layer first
 * appears in the map and in map order within a layer, then an unmapped row.
 * Change sets that changed no file are left out.
 */
export function historyRows<T extends Dated>(
	map: MapRows | null,
	changeSets: readonly T[],
): RowGroup<T>[] {
	const groups = new Map<string, Row<T>[]>();
	const byComponent = new Map<string, Row<T>>();
	for (const c of map?.components ?? []) {
		const row: Row<T> = { component: c.id, label: c.label, changeSets: [] };
		byComponent.set(c.id, row);
		const layer = groups.get(c.layer);
		if (layer === undefined) groups.set(c.layer, [row]);
		else layer.push(row);
	}
	const unmapped: Row<T> = {
		component: null,
		label: "Unmapped paths",
		changeSets: [],
	};
	for (const cs of changeSets) {
		for (const id of cs.components) byComponent.get(id)?.changeSets.push(cs);
		if (cs.unmapped.length > 0) unmapped.changeSets.push(cs);
	}
	return [
		...[...groups].map(([layer, rows]) => ({ layer, rows })),
		{ layer: null, rows: [unmapped] },
	];
}

/** The last `days` days up to `now`, or for all time, from the earliest change set. */
export function historyWindow(
	changeSets: readonly Dated[],
	days: number | null,
	now: number,
): TimeWindow {
	if (days !== null) return { start: now - days * DAY_MS, end: now };
	let start = now - DAY_MS;
	for (const cs of changeSets)
		start = Math.min(start, Date.parse(cs.span.start));
	return { start, end: now };
}

/**
 * Places each change set at its span on a scale `width` px wide, clipped to
 * the window, and stacks overlapping marks into lanes. Past `MAX_LANES`, a
 * mark goes in the lane that frees up first and may overlap.
 */
export function placeMarks<T extends Dated>(
	changeSets: readonly T[],
	window: TimeWindow,
	width: number,
): { marks: Mark<T>[]; lanes: number } {
	const scale = width / (window.end - window.start);
	const xOf = (t: number) =>
		Math.min(width, Math.max(0, (t - window.start) * scale));
	const marks = changeSets.map((cs): Mark<T> => {
		const start = Date.parse(cs.span.start);
		const left = xOf(start);
		const right = xOf(Date.parse(cs.span.end));
		const clipped = start < window.start;
		if (right - left >= MIN_BAR)
			return {
				changeSet: cs,
				x: left,
				width: right - left,
				dot: false,
				clipped,
				lane: 0,
			};
		const mid = (left + right) / 2;
		return {
			changeSet: cs,
			x: mid - DOT / 2,
			width: DOT,
			dot: true,
			clipped: false,
			lane: 0,
		};
	});
	marks.sort((a, b) => a.x - b.x || a.width - b.width);
	const laneEnds: number[] = [];
	for (const mark of marks) {
		let lane = laneEnds.findIndex((end) => end + LANE_GAP <= mark.x);
		if (lane === -1 && laneEnds.length < MAX_LANES) lane = laneEnds.length;
		if (lane === -1) lane = laneEnds.indexOf(Math.min(...laneEnds));
		mark.lane = lane;
		laneEnds[lane] = Math.max(laneEnds[lane] ?? 0, mark.x + mark.width);
	}
	return { marks, lanes: Math.max(1, laneEnds.length) };
}

type Step = { unit: "day" | "month"; n: number };
const STEPS: readonly Step[] = [
	{ unit: "day", n: 1 },
	{ unit: "day", n: 2 },
	{ unit: "day", n: 7 },
	{ unit: "day", n: 14 },
	{ unit: "month", n: 1 },
	{ unit: "month", n: 2 },
	{ unit: "month", n: 3 },
	{ unit: "month", n: 6 },
	{ unit: "month", n: 12 },
	{ unit: "month", n: 24 },
	{ unit: "month", n: 60 },
];
// The shortest month, so a month step never comes out closer than planned.
const MONTH_MS = 28 * DAY_MS;

const dayLabel = new Intl.DateTimeFormat(undefined, {
	month: "short",
	day: "numeric",
});
const monthLabel = new Intl.DateTimeFormat(undefined, { month: "short" });
const monthYearLabel = new Intl.DateTimeFormat(undefined, {
	month: "short",
	year: "numeric",
});

// Local midnight on or after `t`.
function nextMidnight(t: number): Date {
	const d = new Date(t);
	d.setHours(0, 0, 0, 0);
	if (d.getTime() < t) d.setDate(d.getDate() + 1);
	return d;
}

function tickDates(window: TimeWindow, step: Step): Date[] {
	const dates: Date[] = [];
	if (step.unit === "day") {
		const d = nextMidnight(window.start);
		// Weeks start on Monday.
		if (step.n >= 7) d.setDate(d.getDate() + ((8 - d.getDay()) % 7));
		for (; d.getTime() <= window.end; d.setDate(d.getDate() + step.n))
			dates.push(new Date(d));
		return dates;
	}
	const first = new Date(window.start);
	let month = first.getFullYear() * 12 + first.getMonth();
	if (
		first.getTime() >
		new Date(first.getFullYear(), first.getMonth(), 1).getTime()
	)
		month++;
	month = Math.ceil(month / step.n) * step.n;
	for (; ; month += step.n) {
		const d = new Date(Math.floor(month / 12), month % 12, 1);
		if (d.getTime() > window.end) return dates;
		dates.push(d);
	}
}

/**
 * Axis ticks for a scale `width` px wide: the finest step of days, weeks, or
 * months that keeps labels at least `MIN_TICK_GAP` px apart, aligned to local
 * midnights, Mondays, or month starts. Month labels carry the year on the
 * first tick and in January.
 */
export function axisTicks(window: TimeWindow, width: number): Tick[] {
	const span = window.end - window.start;
	const stepMs = (s: Step) => s.n * (s.unit === "day" ? DAY_MS : MONTH_MS);
	const step =
		STEPS.find((s) => (stepMs(s) / span) * width >= MIN_TICK_GAP) ??
		(STEPS[STEPS.length - 1] as Step);
	return tickDates(window, step)
		.map((d, i) => {
			const label =
				step.unit === "day"
					? dayLabel.format(d)
					: step.n >= 12
						? String(d.getFullYear())
						: i === 0 || d.getMonth() === 0
							? monthYearLabel.format(d)
							: monthLabel.format(d);
			return {
				at: d.getTime(),
				x: ((d.getTime() - window.start) / span) * width,
				label,
			};
		})
		.filter((t) => t.x <= width - LABEL_ROOM);
}
