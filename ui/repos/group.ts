/** What ordering needs from a repo. API repos fit it. */
export type Ranked = {
	id: string;
	activity: { since: string; lastActivity: string | null };
};

/**
 * Repos an agent worked in since the activity window opened, most recent
 * first, then the rest in the same order, with repos no agent ever worked in
 * last. Ties go by id.
 */
export function groupRepos<T extends Ranked>(
	repos: readonly T[],
): { active: T[]; older: T[] } {
	const sorted = [...repos].sort(
		(a, b) =>
			(b.activity.lastActivity ?? "").localeCompare(
				a.activity.lastActivity ?? "",
			) || a.id.localeCompare(b.id),
	);
	const isActive = (r: T) =>
		r.activity.lastActivity !== null &&
		r.activity.lastActivity >= r.activity.since;
	return {
		active: sorted.filter(isActive),
		older: sorted.filter((r) => !isActive(r)),
	};
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long before `now` the time `iso` was, for a glance: "4 min ago", "3 h ago", "2 d ago", then the date. */
export function ago(iso: string, now: number): string {
	const then = Date.parse(iso);
	const elapsed = now - then;
	if (elapsed < MINUTE) return "just now";
	if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
	if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} h ago`;
	if (elapsed < 7 * DAY) return `${Math.floor(elapsed / DAY)} d ago`;
	const sameYear = new Date(then).getFullYear() === new Date(now).getFullYear();
	return new Intl.DateTimeFormat(undefined, {
		day: "numeric",
		month: "short",
		...(sameYear ? {} : { year: "numeric" }),
	}).format(then);
}
