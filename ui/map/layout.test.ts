import assert from "node:assert/strict";
import { test } from "node:test";
import { collisions, type Layout, layoutMap, type MapShape } from "./layout.ts";

// Roughly the width of system-ui text at the sizes the map uses.
const measure = (text: string, font: string) =>
	text.length * (font.includes("13px") ? 7.4 : 6.2);

const c = (id: string, label: string, layer: string) => ({ id, label, layer });

// A made-up map with the shape of a real inferred one: twelve components, a
// seven-deep chain, fan-out, and a label on every edge.
const map: MapShape = {
	components: [
		c("cli", "Command-line tool", "app"),
		c("vm", "Virtual machine template", "infra"),
		c("provision", "Provisioning playbook", "infra"),
		c("firewall", "Packet filter rules", "core"),
		c("access", "Agent logins and keys", "core"),
		c("installer", "Package installer", "core"),
		c("guest-tests", "In-guest checks", "quality"),
		c("tests", "Test suite", "quality"),
		c("ci", "CI and dependency bots", "quality"),
		c("rules", "Branch rules (Terraform)", "infra"),
		c("docs", "Docs and decision records", "docs"),
		c("notes", "Spike notes", "docs"),
	],
	edges: [
		{ from: "cli", to: "vm", label: "creates" },
		{ from: "cli", to: "provision", label: "runs playbook" },
		{ from: "cli", to: "guest-tests", label: "runs checks" },
		{ from: "provision", to: "firewall", label: "applies" },
		{ from: "provision", to: "access", label: "installs" },
		{ from: "provision", to: "installer", label: "installs" },
		{ from: "provision", to: "guest-tests", label: "installs" },
		{ from: "guest-tests", to: "firewall", label: "verifies" },
		{ from: "tests", to: "cli", label: "tests" },
		{ from: "tests", to: "guest-tests", label: "tests" },
		{ from: "tests", to: "installer", label: "tests" },
		{ from: "tests", to: "vm", label: "tests isolation" },
		{ from: "tests", to: "access", label: "tests logins" },
		{ from: "ci", to: "tests", label: "runs" },
		{ from: "rules", to: "ci", label: "requires checks" },
		{ from: "notes", to: "vm" },
	],
};

test("every component and edge is placed, and no edge or edge label lands on a component", async () => {
	const layout = await layoutMap(map, measure);
	assert.deepEqual(
		layout.nodes.map((n) => n.id).sort(),
		map.components.map((c) => c.id).sort(),
	);
	assert.equal(layout.edges.length, map.edges.length);
	for (const edge of layout.edges)
		assert.ok(edge.points.length >= 2, `${edge.id} has a route`);
	assert.deepEqual(
		layout.edges.map((e) => e.label?.text ?? null),
		map.edges.map((e) => e.label ?? null),
	);
	assert.deepEqual(collisions(layout), []);
});

test("collisions reports an edge through a component and a label on one", () => {
	const node = (id: string, x: number, y: number) => ({
		id,
		label: id,
		layer: "",
		x,
		y,
		width: 100,
		height: 50,
	});
	const layout: Layout = {
		width: 400,
		height: 400,
		nodes: [node("a", 0, 0), node("b", 0, 300), node("middle", 0, 150)],
		edges: [
			{
				id: "e0",
				from: "a",
				to: "b",
				points: [
					{ x: 50, y: 50 },
					{ x: 50, y: 300 },
				],
				label: { text: "calls", x: 40, y: 190, width: 40, height: 15 },
			},
		],
	};
	assert.deepEqual(collisions(layout), [
		"edge a->b crosses middle",
		'label "calls" covers middle',
	]);
});
