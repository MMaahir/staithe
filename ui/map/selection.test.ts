import assert from "node:assert/strict";
import { test } from "node:test";
import {
	activeChangeSet,
	edgeDimmed,
	groupChangeSets,
	NO_SELECTION,
	nodeStates,
	type Touching,
} from "./selection.ts";

const components = ["cli", "firewall", "tests", "docs"];

const pr51: Touching = {
	id: "demo/pr/51",
	kind: "pull_request",
	components: ["firewall", "tests"],
	pathCount: 4,
};
const pr50: Touching = {
	id: "demo/pr/50",
	kind: "pull_request",
	components: ["docs"],
	pathCount: 1,
};
const busyBranch: Touching = {
	id: "demo/branch/spike",
	kind: "branch",
	components: ["cli", "firewall"],
	pathCount: 3,
};
const emptyBranch: Touching = {
	id: "demo/branch/t3/abc",
	kind: "branch",
	components: [],
	pathCount: 0,
};
const direct: Touching = {
	id: "demo/direct/aaaa",
	kind: "direct",
	components: ["docs"],
	pathCount: 1,
};
// Newest first, as the API returns them, with kinds interleaved.
const list = [busyBranch, direct, pr51, emptyBranch, pr50];

const lit = (states: ReturnType<typeof nodeStates>) =>
	[...states].filter(([, s]) => s.lit).map(([id]) => id);
const dimmed = (states: ReturnType<typeof nodeStates>) =>
	[...states].filter(([, s]) => s.dimmed).map(([id]) => id);

test("selecting a PR lights exactly its components and dims the rest", () => {
	const active = activeChangeSet(list, { ...NO_SELECTION, changeSet: pr51.id });
	const states = nodeStates(components, active, null);
	assert.deepEqual(lit(states), ["firewall", "tests"]);
	assert.deepEqual(dimmed(states), ["cli", "docs"]);
});

test("hovering another change set shows it in place of the selected one", () => {
	const active = activeChangeSet(list, {
		...NO_SELECTION,
		changeSet: pr51.id,
		hover: pr50.id,
	});
	assert.deepEqual(lit(nodeStates(components, active, null)), ["docs"]);
});

test("with nothing active, nothing is lit or dimmed and the picked component is marked", () => {
	const states = nodeStates(components, null, "tests");
	assert.deepEqual(lit(states), []);
	assert.deepEqual(dimmed(states), []);
	assert.deepEqual(
		[...states].filter(([, s]) => s.picked).map(([id]) => id),
		["tests"],
	);
});

test("a change set with no mapped components dims the whole map", () => {
	const states = nodeStates(components, emptyBranch, null);
	assert.deepEqual(lit(states), []);
	assert.deepEqual(dimmed(states), components);
});

test("the list puts PRs first, then branches, then direct commits, keeping order", () => {
	const grouped = groupChangeSets(list, {
		component: null,
		showEmptyBranches: false,
	});
	assert.deepEqual(
		grouped.pullRequests.map((cs) => cs.id),
		[pr51.id, pr50.id],
	);
	assert.deepEqual(
		grouped.branches.map((cs) => cs.id),
		[busyBranch.id],
	);
	assert.deepEqual(
		grouped.direct.map((cs) => cs.id),
		[direct.id],
	);
	assert.equal(grouped.hiddenBranches, 1);
});

test("branches with no paths show when asked for", () => {
	const grouped = groupChangeSets(list, {
		component: null,
		showEmptyBranches: true,
	});
	assert.deepEqual(
		grouped.branches.map((cs) => cs.id),
		[busyBranch.id, emptyBranch.id],
	);
	assert.equal(grouped.hiddenBranches, 0);
});

test("picking a component keeps only the change sets that touched it", () => {
	const grouped = groupChangeSets(list, {
		component: "firewall",
		showEmptyBranches: true,
	});
	assert.deepEqual(
		[...grouped.pullRequests, ...grouped.branches, ...grouped.direct].map(
			(cs) => cs.id,
		),
		[pr51.id, busyBranch.id],
	);
	assert.equal(grouped.hiddenBranches, 0);
});

test("a selected change set the list no longer holds is not active", () => {
	const visible = [pr50];
	assert.equal(
		activeChangeSet(visible, { ...NO_SELECTION, changeSet: pr51.id }),
		null,
	);
});

test("an edge stays strong only when both of its ends are lit", () => {
	assert.equal(edgeDimmed({ from: "firewall", to: "tests" }, pr51), false);
	assert.equal(edgeDimmed({ from: "cli", to: "firewall" }, pr51), true);
	assert.equal(edgeDimmed({ from: "cli", to: "firewall" }, null), false);
});
