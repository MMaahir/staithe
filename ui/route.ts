/** The screen's state that a link or a reload keeps, read from and written to the query string. */
export type Route = {
	repo: string | null;
	/** The time window in days back from now, or null for all time. */
	days: number | null;
	changeSet: string | null;
	component: string | null;
	view: "map" | "history";
};

export const WINDOWS: readonly { days: number | null; label: string }[] = [
	{ days: 7, label: "7 days" },
	{ days: 30, label: "30 days" },
	{ days: 90, label: "90 days" },
	{ days: null, label: "All time" },
];
const DEFAULT_DAYS = 30;

export function parseRoute(search: string): Route {
	const q = new URLSearchParams(search);
	const days = q.get("days");
	const known = WINDOWS.find((w) => String(w.days ?? "all") === days);
	return {
		repo: q.get("repo"),
		days: known === undefined ? DEFAULT_DAYS : known.days,
		changeSet: q.get("cs"),
		component: q.get("component"),
		view: q.get("view") === "history" ? "history" : "map",
	};
}

export function formatRoute(route: Route): string {
	const q = new URLSearchParams();
	if (route.repo !== null) q.set("repo", route.repo);
	if (route.days !== DEFAULT_DAYS) q.set("days", String(route.days ?? "all"));
	if (route.changeSet !== null) q.set("cs", route.changeSet);
	if (route.component !== null) q.set("component", route.component);
	if (route.view === "history") q.set("view", "history");
	const s = q.toString();
	return s === "" ? "" : `?${s}`;
}
