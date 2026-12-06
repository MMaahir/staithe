import { useEffect, useRef } from "react";
import type { LiveMessage } from "../src/server/events.ts";

export type { LiveMessage };

/**
 * Calls `onChange` when the server reports that the repo with `repoId` changed,
 * that the repo list changed, or that the stream came back after a drop and
 * may have missed a message. With `repoId` null, every change counts.
 */
export function useLive(repoId: string | null, onChange: () => void): void {
	const latest = useRef({ repoId, onChange });
	latest.current = { repoId, onChange };

	useEffect(() => {
		const source = new EventSource("/api/events");
		let dropped = false;
		source.onerror = () => {
			dropped = true;
		};
		source.onopen = () => {
			if (dropped) latest.current.onChange();
			dropped = false;
		};
		source.onmessage = (event: MessageEvent<string>) => {
			const message: unknown = JSON.parse(event.data);
			if (!isLiveMessage(message)) return;
			const { repoId, onChange } = latest.current;
			if (message.type === "repos" || repoId === null || message.id === repoId)
				onChange();
		};
		return () => source.close();
	}, []);
}

function isLiveMessage(value: unknown): value is LiveMessage {
	if (typeof value !== "object" || value === null || !("type" in value))
		return false;
	if (value.type === "repos") return true;
	return value.type === "repo" && "id" in value && typeof value.id === "string";
}
