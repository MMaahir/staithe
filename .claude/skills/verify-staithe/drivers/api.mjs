// The JSON API of the run's server: repos, change sets, one change set's
// detail, the map, the event stream, and the error answers.
export default async function api(ctx) {
	const map = ctx.map();
	const ids = new Set(map.components.map((c) => c.id));

	const repos = await ctx.api("repos", "/api/repos");
	const staithe = Array.isArray(repos.body)
		? repos.body.find((r) => r.id === "staithe")
		: undefined;
	ctx.check(
		"/api/repos lists staithe with the run's map",
		repos.status === 200 && staithe?.map?.status === "ok",
		`${repos.body?.length} repos`,
	);
	ctx.metric("repos", repos.body?.length ?? 0);
	ctx.metric("reposMs", repos.ms);

	const sets = await ctx.api(
		"change-sets",
		"/api/repos/staithe/change-sets?from=2020-01-01",
	);
	const list = Array.isArray(sets.body) ? sets.body : [];
	ctx.check(
		"change sets come back for staithe",
		sets.status === 200 && list.length > 0,
		`${list.length} change sets`,
	);
	ctx.check(
		"every change set id is scoped to the repo",
		list.every((c) => c.id.startsWith("staithe/")),
	);
	ctx.check(
		"every component a change set names is in the map",
		list.every((c) => c.components.every((id) => ids.has(id))),
	);
	const prs = list.filter((c) => c.kind === "pull_request");
	ctx.check("GitHub PRs are among the change sets", prs.length > 0);
	ctx.metric("changeSets", list.length);
	ctx.metric("pullRequests", prs.length);
	ctx.metric(
		"unmappedPaths",
		list.reduce((n, c) => n + c.unmapped.length, 0),
	);
	ctx.metric("changeSetsMs", sets.ms);

	const pick =
		[...prs].sort(
			(a, b) =>
				b.sessionCount - a.sessionCount ||
				b.components.length - a.components.length,
		)[0] ?? list[0];
	if (pick !== undefined) {
		const detail = await ctx.api(
			"change-set-detail",
			`/api/change-sets/${pick.id}`,
		);
		ctx.check(
			"a change set's detail matches its summary",
			detail.status === 200 &&
				detail.body.id === pick.id &&
				detail.body.title === pick.title &&
				Array.isArray(detail.body.sessions) &&
				detail.body.sessions.length === pick.sessionCount,
			`${pick.id}, ${pick.sessionCount} sessions`,
		);
		ctx.metric("detailMs", detail.ms);
	}

	const bad = await ctx.api(
		"bad-from",
		"/api/repos/staithe/change-sets?from=nope",
	);
	ctx.check("a bad ?from answers 400", bad.status === 400, bad.text);
	const missing = await ctx.api(
		"missing-repo",
		"/api/repos/no-such-repo/change-sets",
	);
	ctx.check("an unknown repo answers 404", missing.status === 404);
	const post = await ctx.api("post", "/api/repos", { method: "POST" });
	ctx.check("a POST answers 405", post.status === 405);

	if (ctx.has("src/server/static.ts")) {
		const served = await ctx.api("map", "/api/repos/staithe/map");
		ctx.check(
			"/api/repos/staithe/map serves the run's map",
			served.status === 200 &&
				served.body.status === "ok" &&
				served.body.map.components.length === map.components.length,
			`${served.body?.map?.components?.length} components`,
		);
		const page = await ctx.api("index", "/");
		ctx.check(
			ctx.has("ui/index.html")
				? "/ serves the built UI"
				: "/ says the UI is not built, since this commit has no ui/",
			ctx.has("ui/index.html")
				? page.status === 200 && page.type.startsWith("text/html")
				: page.status === 404 && page.text.includes("not built"),
			String(page.status),
		);
	}

	if (ctx.has("src/server/events.ts")) {
		const abort = new AbortController();
		const reply = await fetch(`${ctx.url}/api/events`, {
			signal: abort.signal,
		});
		const reader = reply.body.getReader();
		const first = new TextDecoder().decode((await reader.read()).value);
		abort.abort();
		ctx.check(
			"/api/events opens a Server-Sent Events stream",
			reply.status === 200 &&
				reply.headers.get("content-type") === "text/event-stream" &&
				first.startsWith(": connected"),
		);
	}
}
