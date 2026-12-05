import assert from "node:assert/strict";
import { test } from "node:test";
import { compileGlob, compileMap } from "./resolve.ts";
import { formatMap, parseMap, SystemMap } from "./schema.ts";

const map = (yaml: string) => compileMap(parseMap(yaml));

test("glob syntax", () => {
	const cases: [glob: string, matches: string[], misses: string[]][] = [
		["*.md", ["README.md"], ["docs/a.md", "README.mdx"]],
		["src/*", ["src/a.ts"], ["src/a/b.ts", "src"]],
		["src/**", ["src/a.ts", "src/a/b/c.ts"], ["srcx/a.ts", "lib/src/a.ts"]],
		["**/*.test.ts", ["a.test.ts", "src/x/a.test.ts"], ["src/a.ts"]],
		["src/**/*.ts", ["src/a.ts", "src/a/b.ts"], ["src/a.tsx", "a.ts"]],
		["{src,lib}/*.ts", ["src/a.ts", "lib/a.ts"], ["app/a.ts"]],
		["*.{yml,yaml}", ["ci.yml", "ci.yaml"], ["ci.json"]],
		["{a,b/{c,d}}/**", ["a/x", "b/c/x", "b/d/y/z"], ["b/e/x"]],
		["a.b(c)+?[d]", ["a.b(c)+?[d]"], ["axb(c)+?[d]", "a.bc"]],
		["{unclosed", ["{unclosed"], ["unclosed"]],
	];
	for (const [glob, matches, misses] of cases) {
		const pattern = compileGlob(glob);
		for (const path of matches)
			assert.ok(pattern.test(path), `${glob} should match ${path}`);
		for (const path of misses)
			assert.ok(!pattern.test(path), `${glob} should not match ${path}`);
	}
});

test("resolve returns the claiming component or null", () => {
	const resolver = map(`
components:
  - { id: app, label: App, layer: app, globs: ["src/**"] }
  - { id: docs, label: Docs, layer: docs, globs: ["**/*.md"] }
edges: []
`);
	assert.equal(resolver.resolve("src/cli.ts"), "app");
	assert.equal(resolver.resolve("docs/plan.md"), "docs");
	assert.equal(resolver.resolve("package.json"), null);
});

test("check reports unmapped files and files two components claim", () => {
	const resolver = map(`
components:
  - { id: app, label: App, layer: app, globs: ["src/**"] }
  - { id: docs, label: Docs, layer: docs, globs: ["**/*.md"] }
  - { id: tests, label: Tests, layer: quality, globs: ["src/**/*.test.ts"] }
edges: []
`);
	assert.deepEqual(
		resolver.check(["src/cli.ts", "src/a.test.ts", "src/notes.md", "LICENSE"]),
		{
			unmapped: ["LICENSE"],
			doubleClaimed: [
				{ path: "src/a.test.ts", ids: ["app", "tests"] },
				{ path: "src/notes.md", ids: ["app", "docs"] },
			],
		},
	);
});

test("a component whose own globs overlap claims a file once", () => {
	const resolver = map(`
components:
  - { id: app, label: App, layer: app, globs: ["src/**", "src/*.ts"] }
edges: []
`);
	assert.deepEqual(resolver.check(["src/a.ts"]), {
		unmapped: [],
		doubleClaimed: [],
	});
});

test("an edge that names an unknown component is rejected", () => {
	assert.throws(
		() =>
			parseMap(`
components:
  - { id: app, label: App, layer: app, globs: ["**"] }
edges:
  - { from: app, to: database, label: queries }
`),
		/edge names unknown component "database"/,
	);
});

test("a duplicate component id is rejected", () => {
	assert.throws(
		() =>
			parseMap(`
components:
  - { id: app, label: App, layer: app, globs: ["src/**"] }
  - { id: app, label: Other app, layer: app, globs: ["lib/**"] }
edges: []
`),
		/duplicate component id "app"/,
	);
});

test("an id that is not kebab-case is rejected", () => {
	assert.throws(
		() =>
			parseMap(`
components:
  - { id: Web_App, label: App, layer: app, globs: ["**"] }
edges: []
`),
		/kebab-case/,
	);
});

test("a formatted map parses back to the same map", () => {
	const original = SystemMap.parse({
		components: [
			{ id: "app", label: "App", layer: "app", globs: ["**/*.ts", "{a,b}/*"] },
			{ id: "docs", label: "Docs", layer: "docs", globs: ["*.md"] },
		],
		edges: [
			{ from: "docs", to: "app", label: "describes" },
			{ from: "app", to: "docs" },
		],
	});
	assert.deepEqual(parseMap(formatMap(original)), original);
});
