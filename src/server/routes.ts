import { z } from "zod";
import { Iso } from "../domain/events.ts";
import type { Store } from "../index/store.ts";
import { repoActivity } from "../query/activity.ts";
import {
	buildChangeSets,
	componentsOf,
	detail,
	inWindow,
	summarize,
} from "../query/change-sets.ts";
import { loadMap, type Repo, readHistory } from "./repos.ts";

export type Context = { store: Store; repos: readonly Repo[] };

export type Reply = { status: number; body: unknown };

type Route = {
	pattern: RegExp;
	handle(context: Context, match: string[], query: URLSearchParams): Reply;
};

export class BadRequest extends Error {}

const notFound = (what: string): Reply => ({
	status: 404,
	body: { error: `No ${what}.` },
});

// A full ISO time, or a date that means its UTC midnight.
const Bound = z.union([
	Iso,
	z.iso.date().transform((d) => Iso.parse(`${d}T00:00:00Z`)),
]);

function bound(query: URLSearchParams, name: string): Iso | null {
	const value = query.get(name);
	if (value === null) return null;
	const parsed = Bound.safeParse(value);
	if (!parsed.success)
		throw new BadRequest(
			`?${name} must be an ISO date or time, not "${value}".`,
		);
	return parsed.data;
}

// The all-repos screen counts sessions and active branches over this window.
const ACTIVITY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function repoView(context: Context, repoId: string) {
	const repo = context.repos.find((r) => r.id === repoId);
	return repo === undefined ? null : viewOf(context.store, repo);
}

function viewOf(store: Store, repo: Repo) {
	const map = loadMap(repo.mapFile);
	const history = readHistory(store, repo.root);
	return {
		repo,
		map,
		history,
		components: componentsOf(map.map),
		changeSets: buildChangeSets(history, repo.refs),
	};
}

// GET routes. A later PR adds its endpoint here as one more entry.
export const routes: Route[] = [
	{
		pattern: /^\/api\/repos$/,
		handle(context) {
			const since = Iso.parse(
				new Date(Date.now() - ACTIVITY_WINDOW_MS).toISOString(),
			);
			return {
				status: 200,
				body: context.repos.map((repo) => {
					const view = viewOf(context.store, repo);
					const { map } = view;
					return {
						id: repo.id,
						root: repo.root,
						defaultBranch: repo.refs.defaultBranch,
						map: {
							file: repo.mapFile,
							status: map.status,
							...(map.status === "invalid" ? { error: map.error } : {}),
						},
						activity: repoActivity({ repoId: repo.id, since, ...view }),
					};
				}),
			};
		},
	},
	{
		pattern: /^\/api\/repos\/([^/]+)\/map$/,
		handle(context, [repoId = ""]) {
			const repo = context.repos.find((r) => r.id === repoId);
			if (repo === undefined) return notFound(`repo "${repoId}"`);
			return { status: 200, body: loadMap(repo.mapFile) };
		},
	},
	{
		pattern: /^\/api\/repos\/([^/]+)\/change-sets$/,
		handle(context, [repoId = ""], query) {
			const from = bound(query, "from");
			const to = bound(query, "to");
			const view = repoView(context, repoId);
			if (view === null) return notFound(`repo "${repoId}"`);
			return {
				status: 200,
				body: inWindow(view.changeSets, { from, to }).map((cs) => ({
					...summarize(cs, view.components, view.history),
					id: `${view.repo.id}/${cs.id}`,
				})),
			};
		},
	},
	{
		// `<repo id>/<kind>/<key>`, where a branch key can hold slashes.
		pattern: /^\/api\/change-sets\/([^/]+)\/(.+)$/,
		handle(context, [repoId = "", localId = ""]) {
			const view = repoView(context, repoId);
			const cs = view?.changeSets.find((c) => c.id === localId);
			if (view === null || cs === undefined)
				return notFound(`change set "${repoId}/${localId}"`);
			return {
				status: 200,
				body: {
					...detail(cs, view.components, view.history),
					id: `${view.repo.id}/${cs.id}`,
				},
			};
		},
	},
];
