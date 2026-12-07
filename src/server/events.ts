import type http from "node:http";

/** What `/api/events` sends: one repo's data changed, or the repo list did. */
export type LiveMessage = { type: "repo"; id: string } | { type: "repos" };

export type EventHub = ReturnType<typeof createEventHub>;

// The open `/api/events` streams. Each message is one Server-Sent Events
// frame, and a page that closes its stream drops out of the set.
export function createEventHub() {
	const clients = new Set<http.ServerResponse>();
	return {
		get size(): number {
			return clients.size;
		},
		attach(req: http.IncomingMessage, res: http.ServerResponse): void {
			res.writeHead(200, {
				"content-type": "text/event-stream",
				"cache-control": "no-cache",
				connection: "keep-alive",
			});
			res.write(": connected\n\n");
			clients.add(res);
			req.once("close", () => clients.delete(res));
		},
		publish(message: LiveMessage): void {
			const frame = `data: ${JSON.stringify(message)}\n\n`;
			for (const res of clients) res.write(frame);
		},
		close(): void {
			for (const res of clients) res.end();
			clients.clear();
		},
	};
}
