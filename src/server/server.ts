import http from "node:http";
import type { AddressInfo } from "node:net";
import { createEventHub, type EventHub } from "./events.ts";
import { BadRequest, type Context, type Reply, routes } from "./routes.ts";
import { staticFile, UI_DIST } from "./static.ts";

function dispatch(context: Context, method: string, rawUrl: string): Reply {
	if (method !== "GET")
		return { status: 405, body: { error: "Only GET is supported." } };
	const url = new URL(rawUrl, "http://localhost");
	let pathname: string;
	try {
		pathname = decodeURIComponent(url.pathname);
	} catch {
		return {
			status: 400,
			body: { error: "The path is not valid percent-encoding." },
		};
	}
	for (const route of routes) {
		const match = route.pattern.exec(pathname);
		if (match === null) continue;
		try {
			return route.handle(context, match.slice(1), url.searchParams);
		} catch (error) {
			if (error instanceof BadRequest)
				return { status: 400, body: { error: error.message } };
			throw error;
		}
	}
	return { status: 404, body: { error: `No route for ${pathname}.` } };
}

/** Serves the JSON API under /api, change messages at /api/events, and the built UI at every other path, on localhost. Port 0 picks a free port. */
export function startServer(
	context: Context,
	port: number,
): Promise<{ url: string; server: http.Server; events: EventHub }> {
	const events = createEventHub();
	const server = http.createServer((req, res) => {
		const sendJson = ({ status, body }: Reply) => {
			res.writeHead(status, {
				"content-type": "application/json; charset=utf-8",
			});
			res.end(JSON.stringify(body));
		};
		// A path such as "//a:99999/" reads as a URL with a bad host. Throwing
		// here, outside any handler, would stop the whole server.
		const pathname = URL.parse(req.url ?? "/", "http://localhost")?.pathname;
		if (pathname === undefined)
			return sendJson({ status: 400, body: { error: "Invalid URL." } });
		// Everything below runs inside the try: an error that escapes it
		// would stop the server, not just fail this request.
		let reply: Reply;
		try {
			if (req.method === "GET" && pathname === "/api/events") {
				events.attach(req, res);
				return;
			}
			if (req.method === "GET" && !pathname.startsWith("/api/")) {
				const file = staticFile(UI_DIST, pathname);
				res.writeHead(file.status, { "content-type": file.type });
				res.end(file.body);
				return;
			}
			reply = dispatch(context, req.method ?? "GET", req.url ?? "/");
		} catch (error) {
			reply = {
				status: 500,
				body: { error: error instanceof Error ? error.message : String(error) },
			};
		}
		sendJson(reply);
	});
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, "127.0.0.1", () => {
			const { port: bound } = server.address() as AddressInfo;
			resolve({ url: `http://127.0.0.1:${bound}`, server, events });
		});
	});
}
