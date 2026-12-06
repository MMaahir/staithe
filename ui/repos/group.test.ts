import assert from "node:assert/strict";
import { test } from "node:test";
import { ago, groupRepos, type Ranked } from "./group.ts";

const since = "2026-11-29T00:00:00.000Z";
const repo = (id: string, lastActivity: string | null): Ranked => ({
	id,
	activity: { since, lastActivity },
});

test("repos sort by last activity, and those quiet since the window opened sink to older", () => {
	const { active, older } = groupRepos([
		repo("never", null),
		repo("stale", "2026-10-01T09:00:00.000Z"),
		repo("today", "2026-12-06T08:00:00.000Z"),
		repo("edge", since),
		repo("yesterday", "2026-12-05T08:00:00.000Z"),
		repo("last-month", "2026-11-02T09:00:00.000Z"),
	]);
	assert.deepEqual(
		active.map((r) => r.id),
		["today", "yesterday", "edge"],
	);
	assert.deepEqual(
		older.map((r) => r.id),
		["last-month", "stale", "never"],
	);
});

test("repos with the same last activity, or none, go by id", () => {
	const at = "2026-12-01T09:00:00.000Z";
	const { active, older } = groupRepos([
		repo("b", at),
		repo("z", null),
		repo("a", at),
		repo("c", null),
	]);
	assert.deepEqual(
		active.map((r) => r.id),
		["a", "b"],
	);
	assert.deepEqual(
		older.map((r) => r.id),
		["c", "z"],
	);
});

test("ago counts minutes, hours, and days, then gives the date", () => {
	const now = Date.parse("2026-12-06T12:00:00Z");
	assert.equal(ago("2026-12-06T11:59:30Z", now), "just now");
	assert.equal(ago("2026-12-06T11:15:00Z", now), "45 min ago");
	assert.equal(ago("2026-12-06T09:00:00Z", now), "3 h ago");
	assert.equal(ago("2026-12-04T09:00:00Z", now), "2 d ago");
	assert.match(ago("2026-11-02T09:00:00Z", now), /2 Nov|Nov 2/);
	assert.match(ago("2025-11-02T09:00:00Z", now), /2025/);
});
