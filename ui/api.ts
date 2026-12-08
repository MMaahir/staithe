import type { RepoActivity } from "../src/query/activity.ts";
import type {
	ChangeSetDetail,
	ChangeSetSummary,
} from "../src/query/change-sets.ts";
import type { MapState } from "../src/server/repos.ts";

export type { ChangeSetDetail, ChangeSetSummary, MapState, RepoActivity };

export type RepoInfo = {
	id: string;
	root: string;
	defaultBranch: string;
	map: { file: string; status: MapState["status"]; error?: string };
	activity: RepoActivity;
};

async function get<T>(url: string, signal?: AbortSignal): Promise<T> {
	const res = await fetch(url, signal === undefined ? {} : { signal });
	const body = await res.json();
	if (!res.ok) throw new Error(body?.error ?? `${url} answered ${res.status}`);
	return body as T;
}

export const fetchRepos = () => get<RepoInfo[]>("/api/repos");

export type RepoData = { map: MapState; changeSets: ChangeSetSummary[] };

/** The repo's map and the change sets active since `from`, or ever when `from` is null. */
export async function fetchRepoData(
	repoId: string,
	from: Date | null,
	signal: AbortSignal,
): Promise<RepoData> {
	const id = encodeURIComponent(repoId);
	const query = from === null ? "" : `?from=${from.toISOString()}`;
	const [map, changeSets] = await Promise.all([
		get<MapState>(`/api/repos/${id}/map`, signal),
		get<ChangeSetSummary[]>(`/api/repos/${id}/change-sets${query}`, signal),
	]);
	return { map, changeSets };
}

/** One change set's sessions, prompts, edits, commits, and linked issues. `id` is `<repo>/<kind>/<key>`. */
export const fetchChangeSet = (id: string, signal: AbortSignal) =>
	get<ChangeSetDetail>(
		`/api/change-sets/${id.split("/").map(encodeURIComponent).join("/")}`,
		signal,
	);
