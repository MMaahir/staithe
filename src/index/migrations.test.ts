import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { migrations } from "./migrations.ts";

const released = [
	"464dc8ec383b75a74ce8820748c8898a48f72f9d3ac7def0f5af1c715b8bfc64",
	"ce6d1acfdda602ab50b2b7fe645c5e5a1b279c98ab0ab86410ee3aaacd22ae94",
];

test("released migrations never change, and each new one is pinned here", () => {
	const checksums = migrations.map((sql) =>
		createHash("sha256").update(sql).digest("hex"),
	);
	assert.deepEqual(
		checksums.slice(0, released.length),
		released,
		"A released migration changed. Revert it and add a new migration instead.",
	);
	assert.equal(
		checksums.length,
		released.length,
		"Add the new migration's checksum to the released list in this test.",
	);
});
