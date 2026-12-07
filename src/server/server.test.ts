import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";
import { openStore } from "../index/store.ts";
import { createEventHub } from "./events.ts";
import { startServer } from "./server.ts";

// Sends a raw request line, since fetch and curl normalize the path first.
function rawGet(url: string, path: string): Promise<string> {
	const { hostname, port } = new URL(url);
	return new Promise((resolve, reject) => {
		const socket = net.connect(Number(port), hostname, () =>
			socket.end(
				`GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`,
			),
		);
		let reply = "";
		socket.on("data", (chunk) => {
			reply += chunk;
		});
		socket.on("end", () => resolve(reply));
		socket.on("error", reject);
	});
}

test("a request whose URL cannot be parsed gets a 400 and the server keeps serving", async () => {
	using store = openStore({ file: ":memory:" });
	const { url, server } = await startServer(
		{ store, repos: [] },
		createEventHub(),
		0,
	);
	try {
		const reply = await rawGet(url, "//a:99999/");
		assert.match(reply, /^HTTP\/1\.1 400 /);
		const after = await fetch(`${url}/api/repos`);
		assert.equal(after.status, 200);
	} finally {
		server.close();
	}
});
