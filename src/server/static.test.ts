import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { staticFile } from "./static.ts";

function dist(): string {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), "staithe-static-"));
	const dir = path.join(base, "dist");
	fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
	fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html>");
	fs.writeFileSync(path.join(dir, "assets", "app.js"), "export {}");
	fs.writeFileSync(path.join(base, "secret.json"), "{}");
	return dir;
}

test("/ serves index.html and assets keep their type", () => {
	const dir = dist();
	const index = staticFile(dir, "/");
	assert.equal(index.status, 200);
	assert.equal(index.type, "text/html; charset=utf-8");
	assert.equal(String(index.body), "<!doctype html>");
	const js = staticFile(dir, "/assets/app.js");
	assert.equal(js.status, 200);
	assert.equal(js.type, "text/javascript; charset=utf-8");
});

test("a path outside the build or a missing file is a 404", () => {
	const dir = dist();
	assert.equal(staticFile(dir, "/../secret.json").status, 404);
	assert.equal(staticFile(dir, "/assets/gone.js").status, 404);
	assert.equal(staticFile(dir, "/assets").status, 404);
});

test("a path through a file or a name too long for the disk is a 404, not a throw", () => {
	const dir = dist();
	assert.equal(staticFile(dir, "/index.html/x.js").status, 404);
	assert.equal(staticFile(dir, `/${"a".repeat(300)}.js`).status, 404);
});

test("an unbuilt UI says how to build it", () => {
	const missing = path.join(os.tmpdir(), "staithe-no-dist-here");
	const reply = staticFile(missing, "/");
	assert.equal(reply.status, 404);
	assert.match(String(reply.body), /pnpm ui:build/);
});
