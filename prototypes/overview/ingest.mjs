// Throwaway prototype: merge agent history for one repo from t3code, Claude Code and Codex,
// check it against git, and map touched files to components two ways.
// Usage: node ingest.mjs <repoPath> <map.json> <out.json>
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";

const [repo, mapFile, outFile] = process.argv.slice(2);
const HOME = os.homedir();
const t0 = performance.now();
const timings = {};
const time = (k, f) => { const s = performance.now(); const r = f(); timings[k] = Math.round(performance.now() - s); return r; };

// Agents in t3 worktrees write to ~/.t3/worktrees/<project>/<name>/..., so strip that prefix too.
function relPath(p) {
  if (!p) return null;
  if (p.startsWith(repo + "/")) return { rel: p.slice(repo.length + 1), via: "repo" };
  const m = p.match(/\/\.t3\/worktrees\/[^/]+\/[^/]+\/(.*)$/);
  if (m) return { rel: m[1], via: "worktree" };
  if (!path.isAbsolute(p)) return { rel: p, via: "relative" };
  return null; // outside the repo
}
const clip = (s, n = 220) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

const sessions = new Map(); // key -> session
const touchesById = new Map(); // toolCallId -> touch (dedupe across sources)
const stats = { t3: {}, claude: {}, codex: {} };
let outside = 0;

function session(key, init) {
  if (!sessions.has(key)) sessions.set(key, { key, prompts: [], ...init });
  return sessions.get(key);
}
function addTouch(t) {
  const r = relPath(t.absPath);
  if (!r) { outside++; return; }
  const prev = touchesById.get(t.toolId);
  if (prev) { prev.seenIn.add(t.source); return; }
  touchesById.set(t.toolId, { ...t, path: r.rel, via: r.via, seenIn: new Set([t.source]) });
}

// ---------- t3code ----------
time("t3", () => {
  const db = new DatabaseSync(path.join(HOME, ".t3/userdata/statev2.sqlite"), { readOnly: true });
  const threads = db.prepare(`select t.thread_id, t.title, t.default_provider, t.created_at
    from orchestration_v2_projection_threads t join projection_projects p on p.project_id = t.project_id
    where p.workspace_root = ? and t.deleted_at is null`).all(repo);
  const msgQ = db.prepare(`select message_id, run_id, created_at, json_extract(payload_json,'$.text') as search_text from orchestration_v2_projection_messages
    where thread_id = ? and role = 'user' order by created_at`);
  const fcQ = db.prepare(`select payload_json from orchestration_v2_projection_turn_items where thread_id = ? and type = 'file_change'`);
  let p = 0, f = 0;
  for (const th of threads) {
    const s = session(`t3:${th.thread_id}`, { source: "t3", title: th.title, provider: th.default_provider, startedAt: th.created_at });
    for (const m of msgQ.all(th.thread_id)) { s.prompts.push({ id: m.run_id ?? m.message_id, at: m.created_at, text: clip(m.search_text) }); p++; }
    for (const row of fcQ.all(th.thread_id)) {
      const d = JSON.parse(row.payload_json);
      addTouch({ source: "t3", session: s.key, prompt: d.runId, at: d.startedAt, absPath: d.fileName, toolId: d.nativeItemRef?.nativeId ?? d.id });
      f++;
    }
  }
  stats.t3 = { sessions: threads.length, prompts: p, fileChanges: f };
});

// ---------- Claude Code ----------
time("claude", () => {
  const dir = path.join(HOME, ".claude/projects", repo.replace(/[/.]/g, "-"));
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => x.endsWith(".jsonl")) : [];
  let p = 0, f = 0, bytes = 0, shellWrites = 0;
  for (const file of files) {
    const raw = fs.readFileSync(path.join(dir, file), "utf8");
    bytes += raw.length;
    const s = session(`claude:${file.replace(".jsonl", "")}`, { source: "claude", title: null, provider: "claude", startedAt: null });
    let cur = null;
    for (const line of raw.split("\n")) {
      if (!line) continue;
      let d; try { d = JSON.parse(line); } catch { continue; }
      if (d.type === "custom-title" && d.customTitle) s.title = d.customTitle;
      if (d.timestamp && !s.startedAt) s.startedAt = d.timestamp;
      const c = d.message?.content;
      if (d.type === "user" && !d.isMeta) {
        const text = typeof c === "string" ? c : Array.isArray(c) ? c.filter((x) => x.type === "text").map((x) => x.text).join(" ") : "";
        if (text && !/^<(local-command|command-name|system-reminder)/.test(text.trim()) && !text.startsWith("Caveat:")) {
          cur = d.uuid; s.prompts.push({ id: cur, at: d.timestamp, text: clip(text) }); p++;
        }
      }
      if (d.type === "assistant" && Array.isArray(c)) for (const x of c) {
        if (x.type !== "tool_use") continue;
        if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(x.name)) {
          addTouch({ source: "claude", session: s.key, prompt: cur, at: d.timestamp, absPath: x.input?.file_path ?? x.input?.notebook_path, toolId: x.id }); f++;
        } else if (x.name === "Bash" && /(sed -i|>\s*[\w./-]+|tee |cat <<)/.test(x.input?.command ?? "")) shellWrites++;
      }
    }
  }
  stats.claude = { sessions: files.length, prompts: p, fileChanges: f, mb: +(bytes / 1e6).toFixed(1), bashCallsThatLikelyWrite: shellWrites };
});

// ---------- Codex ----------
time("codex", () => {
  const root = path.join(HOME, ".codex/sessions");
  const all = fs.readdirSync(root, { recursive: true }).filter((x) => x.endsWith(".jsonl")).map((x) => path.join(root, x));
  let n = 0, p = 0, f = 0;
  for (const file of all) {
    const raw = fs.readFileSync(file, "utf8");
    if (!raw.includes(`"cwd":"${repo}"`)) continue;
    n++;
    const s = session(`codex:${path.basename(file, ".jsonl")}`, { source: "codex", title: null, provider: "codex", startedAt: null });
    let cur = null, i = 0;
    for (const line of raw.split("\n")) {
      if (!line) continue;
      let d; try { d = JSON.parse(line); } catch { continue; }
      if (d.timestamp && !s.startedAt) s.startedAt = d.timestamp;
      const pl = d.payload ?? {};
      if (d.type === "response_item" && pl.type === "message" && pl.role === "user") {
        const text = (pl.content ?? []).map((x) => x.text ?? "").join(" ");
        if (text && !/^(# AGENTS\.md|<environment_context|<user_instructions|<permissions)/.test(text.trim())) {
          cur = pl.id ?? `p${i}`; s.prompts.push({ id: cur, at: d.timestamp, text: clip(text) }); p++;
          if (!s.title) s.title = clip(text, 60);
        }
      }
      if (d.type === "response_item" && /tool_call$|function_call$/.test(pl.type ?? "")) {
        const input = String(pl.input ?? pl.arguments ?? "");
        for (const m of input.matchAll(/\*\*\* (?:Add|Update|Delete) File: ([^\n\\"]+)/g)) {
          addTouch({ source: "codex", session: s.key, prompt: cur, at: d.timestamp, absPath: m[1].trim(), toolId: `${pl.call_id}:${m[1]}` }); f++;
        }
      }
      i++;
    }
  }
  stats.codex = { filesScanned: all.length, sessions: n, prompts: p, fileChanges: f };
});

// ---------- git (ground truth) ----------
const commits = time("git", () => {
  const out = execFileSync("git", ["-C", repo, "log", "--branches", "--remotes", "--tags", "--name-only", "--format=@@%H%x09%aI%x09%an%x09%s"], { encoding: "utf8" });
  return out.split("@@").filter(Boolean).map((blk) => {
    const [head, ...files] = blk.trim().split("\n");
    const [sha, at, author, subject] = head.split("\t");
    return { sha: sha.slice(0, 8), at, author, subject, files: files.filter(Boolean) };
  });
});

// ---------- components ----------
const map = JSON.parse(fs.readFileSync(mapFile, "utf8"));
const globRe = (g) => new RegExp("^" + g.replace(/[.+^$()|[\]]/g, "\\$&")
  .replace(/\{([^}]+)\}/g, (_, a) => `(${a.split(",").join("|")})`)
  .replace(/\*\*\/?/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*") + "$");
const compiled = map.components.map((c) => ({ id: c.id, res: c.globs.map(globRe) }));
const declared = (p) => compiled.find((c) => c.res.some((r) => r.test(p)))?.id ?? null;
const auto = (p) => {
  const parts = p.split("/");
  if (parts.length === 1) return "(root files)";
  if (parts[0] === "ansible" && parts[1] === "roles") return `ansible/roles/${parts[2]}`;
  return parts[0];
};

const touches = [...touchesById.values()].map((t) => ({ ...t, seenIn: [...t.seenIn], component: declared(t.path), autoComponent: auto(t.path) }));
const agentPaths = new Set(touches.map((t) => t.path));
const gitPaths = new Set(commits.flatMap((c) => c.files));
const tracked = new Set(execFileSync("git", ["-C", repo, "ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean));
const checkpointRefs = execFileSync("git", ["-C", repo, "for-each-ref", "refs/t3"], { encoding: "utf8" }).split("\n").filter(Boolean).length;
const coverage = {
  t3CheckpointRefsInGit: checkpointRefs,
  gitChangedPaths: gitPaths.size,
  agentTouchedPaths: agentPaths.size,
  gitPathsAlsoTouchedByAgent: [...gitPaths].filter((p) => agentPaths.has(p)).length,
  agentPathsNeverCommitted: [...agentPaths].filter((p) => !gitPaths.has(p)).length,
  touchesOutsideRepo: outside,
  touchesSeenInBothT3AndClaude: touches.filter((t) => t.seenIn.length > 1).length,
  trackedFilesUnmappedByDeclaredMap: [...tracked].filter((p) => !declared(p)).length,
  trackedFiles: tracked.size,
};
const tally = (key) => Object.fromEntries(Object.entries(touches.reduce((a, t) => ((a[t[key] ?? "(unmapped)"] = (a[t[key] ?? "(unmapped)"] ?? 0) + 1), a), {})).sort((a, b) => b[1] - a[1]));

const out = {
  repo: path.basename(repo),
  generatedAt: new Date().toISOString(),
  map,
  sessions: [...sessions.values()].filter((s) => s.prompts.length || touches.some((t) => t.session === s.key))
    .sort((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? "")),
  touches: touches.map(({ absPath, ...t }) => t),
  commits,
};
fs.writeFileSync(outFile, JSON.stringify(out));
console.log(JSON.stringify({ stats, coverage, timingsMs: { ...timings, total: Math.round(performance.now() - t0) },
  outKB: Math.round(fs.statSync(outFile).size / 1024), declaredComponents: tally("component"), autoComponents: tally("autoComponent") }, null, 1));
