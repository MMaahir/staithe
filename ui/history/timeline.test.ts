import assert from "node:assert/strict";
import { test } from "node:test";
import type { Dated, TimeWindow } from "./timeline.ts";

// Ticks fall on local midnights and labels use the local zone, so pin the
// zone before the module builds its formatters.
process.env.TZ = "UTC";
const {
	axisTicks,
	DAY_MS,
	DOT,
	historyRows,
	historyWindow,
	MAX_LANES,
	MIN_BAR,
	MIN_TICK_GAP,
	placeMarks,
} = await import("./timeline.ts");

const at = (iso: string) => Date.parse(iso);

function cs(
	id: string,
	start: string,
	end: string,
	components: string[] = ["cli"],
	unmapped: string[] = [],
): Dated {
	return { id, span: { start, end }, components, unmapped };
}

// 30 days on a 300 px scale: 10 px a day.
const december: TimeWindow = {
	start: at("2026-12-01T00:00:00Z"),
	end: at("2026-12-31T00:00:00Z"),
};

test("a PR open over days is a bar from its first to its last activity", () => {
	const pr = cs("pr/1", "2026-12-03T00:00:00Z", "2026-12-08T00:00:00Z");
	const { marks } = placeMarks([pr], december, 300);
	assert.deepEqual(marks, [
		{ changeSet: pr, x: 20, width: 50, dot: false, clipped: false, lane: 0 },
	]);
});

test("a single commit is a dot centred on its time", () => {
	const commit = cs("direct/a", "2026-12-10T12:00:00Z", "2026-12-10T12:00:00Z");
	const { marks } = placeMarks([commit], december, 300);
	assert.deepEqual(marks, [
		{
			changeSet: commit,
			x: 95 - DOT / 2,
			width: DOT,
			dot: true,
			clipped: false,
			lane: 0,
		},
	]);
});

test("a span too short for a readable bar is a dot", () => {
	const short = cs("pr/3", "2026-12-12T00:00:00Z", "2026-12-13T00:00:00Z");
	const { marks } = placeMarks([short], december, 300);
	assert.ok(10 < MIN_BAR);
	assert.deepEqual(marks, [
		{
			changeSet: short,
			x: 115 - DOT / 2,
			width: DOT,
			dot: true,
			clipped: false,
			lane: 0,
		},
	]);
});

test("a change set that began before the window is cut at its left edge", () => {
	const old = cs("pr/2", "2026-11-20T00:00:00Z", "2026-12-04T00:00:00Z");
	const { marks } = placeMarks([old], december, 300);
	assert.deepEqual(marks, [
		{ changeSet: old, x: 0, width: 30, dot: false, clipped: true, lane: 0 },
	]);
});

test("overlapping marks stack into lanes and marks that fit share one", () => {
	const a = cs("pr/a", "2026-12-02T00:00:00Z", "2026-12-06T00:00:00Z");
	const b = cs("pr/b", "2026-12-04T00:00:00Z", "2026-12-09T00:00:00Z");
	const c = cs("pr/c", "2026-12-07T00:00:00Z", "2026-12-08T00:00:00Z");
	const { marks, lanes } = placeMarks([c, b, a], december, 300);
	const lane = new Map(marks.map((m) => [m.changeSet.id, m.lane]));
	assert.deepEqual(Object.fromEntries(lane), {
		"pr/a": 0,
		"pr/b": 1,
		"pr/c": 0,
	});
	assert.equal(lanes, 2);
});

test("lanes stop at the cap and later marks overlap", () => {
	const same = Array.from({ length: MAX_LANES + 3 }, (_, i) =>
		cs(`pr/${i}`, "2026-12-02T00:00:00Z", "2026-12-09T00:00:00Z"),
	);
	const { marks, lanes } = placeMarks(same, december, 300);
	assert.equal(lanes, MAX_LANES);
	assert.ok(marks.every((m) => m.lane < MAX_LANES));
});

test("rows follow the map's layers, then the unmapped row", () => {
	const map = {
		components: [
			{ id: "cli", label: "CLI", layer: "app" },
			{ id: "vm", label: "VM", layer: "infra" },
			{ id: "firewall", label: "Firewall", layer: "core" },
			{ id: "terraform", label: "Terraform", layer: "infra" },
		],
	};
	const pr = cs("pr/1", "2026-12-03T00:00:00Z", "2026-12-04T00:00:00Z", [
		"vm",
		"terraform",
	]);
	const loose = cs(
		"direct/a",
		"2026-12-05T00:00:00Z",
		"2026-12-05T00:00:00Z",
		["cli"],
		["README.md"],
	);
	const empty = cs(
		"branch/x",
		"2026-12-05T00:00:00Z",
		"2026-12-06T00:00:00Z",
		[],
	);
	const groups = historyRows(map, [pr, loose, empty]);
	assert.deepEqual(
		groups.map((g) => ({
			layer: g.layer,
			rows: g.rows.map((r) => [r.label, r.changeSets.map((c) => c.id)]),
		})),
		[
			{ layer: "app", rows: [["CLI", ["direct/a"]]] },
			{
				layer: "infra",
				rows: [
					["VM", ["pr/1"]],
					["Terraform", ["pr/1"]],
				],
			},
			{ layer: "core", rows: [["Firewall", []]] },
			{ layer: null, rows: [["Unmapped paths", ["direct/a"]]] },
		],
	);
});

test("with no map, every change set with files lands in the unmapped row", () => {
	const loose = cs(
		"pr/1",
		"2026-12-03T00:00:00Z",
		"2026-12-04T00:00:00Z",
		[],
		["a.ts"],
	);
	assert.deepEqual(historyRows(null, [loose]), [
		{
			layer: null,
			rows: [{ component: null, label: "Unmapped paths", changeSets: [loose] }],
		},
	]);
});

test("all time starts at the earliest change set", () => {
	const now = at("2026-12-06T00:00:00Z");
	const early = cs("pr/1", "2025-03-01T00:00:00Z", "2025-03-04T00:00:00Z");
	assert.deepEqual(historyWindow([early], null, now), {
		start: at("2025-03-01T00:00:00Z"),
		end: now,
	});
	assert.deepEqual(historyWindow([early], 7, now), {
		start: now - 7 * DAY_MS,
		end: now,
	});
});

test("7 days at full width ticks every midnight", () => {
	const now = at("2026-12-06T15:00:00Z");
	const ticks = axisTicks({ start: now - 7 * DAY_MS, end: now }, 1100);
	assert.deepEqual(
		ticks.map((t) => new Date(t.at).toISOString().slice(0, 10)),
		[
			"2026-11-30",
			"2026-12-01",
			"2026-12-02",
			"2026-12-03",
			"2026-12-04",
			"2026-12-05",
			"2026-12-06",
		],
	);
});

test("30 days on a narrow scale ticks on Mondays", () => {
	const ticks = axisTicks(december, 400);
	assert.ok(ticks.every((t) => new Date(t.at).getUTCDay() === 1));
	assert.equal(
		new Date(ticks[0]?.at ?? 0).toISOString().slice(0, 10),
		"2026-12-07",
	);
});

test("two years ticks on month starts with the year on the first and in January", () => {
	const ticks = axisTicks(
		{ start: at("2025-01-10T00:00:00Z"), end: at("2026-12-06T00:00:00Z") },
		1100,
	);
	assert.ok(ticks.every((t) => new Date(t.at).getUTCDate() === 1));
	const january = ticks.find((t) => new Date(t.at).getUTCMonth() === 0);
	assert.match(ticks[0]?.label ?? "", /2025/);
	assert.match(january?.label ?? "", /2026/);
	assert.doesNotMatch(ticks[1]?.label ?? "", /20\d\d/);
});

test("labels never crowd and stay inside the scale at every window and width", () => {
	const now = at("2026-12-06T15:00:00Z");
	const windows = [7, 30, 90, 365, 365 * 6].map((d) => ({
		start: now - d * DAY_MS,
		end: now,
	}));
	for (const window of windows)
		for (const width of [400, 700, 1100, 1800]) {
			const ticks = axisTicks(window, width);
			assert.ok(ticks.length >= 2, `${width}px gave ${ticks.length} ticks`);
			for (const [i, t] of ticks.entries()) {
				assert.ok(t.x >= 0 && t.x <= width, `tick at ${t.x} of ${width}`);
				const prev = ticks[i - 1];
				if (prev !== undefined)
					assert.ok(t.x - prev.x >= MIN_TICK_GAP, `${t.x - prev.x}px apart`);
			}
		}
});
