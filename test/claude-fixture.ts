import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const fixture = new URL("./fixtures/claude/", import.meta.url);

// Copies the Claude Code fixture to a temp dir and points its `__CLAUDE__`
// paths there, so memory and plan paths sit under the projects dir an adapter
// reads.
export function copyClaudeFixture(): {
	claudeDir: string;
	projectsDir: string;
} {
	const claudeDir = path.join(
		fs.mkdtempSync(path.join(os.tmpdir(), "staithe-claude-")),
		"claude",
	);
	fs.cpSync(fixture, claudeDir, { recursive: true });
	for (const entry of fs.readdirSync(claudeDir, {
		recursive: true,
		withFileTypes: true,
	})) {
		if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
		const file = path.join(entry.parentPath, entry.name);
		fs.writeFileSync(
			file,
			fs.readFileSync(file, "utf8").replaceAll("__CLAUDE__", claudeDir),
		);
	}
	return { claudeDir, projectsDir: path.join(claudeDir, "projects") };
}
