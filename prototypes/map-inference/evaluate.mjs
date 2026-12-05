import os from "node:os";
// evaluate.mjs: coverage of each inferred map, and stability between maps of the same repo.
import fs from "node:fs"; import { execFileSync } from "node:child_process";
const globRe = (g) => new RegExp("^" + g.replace(/[.+^$()|[\]]/g, "\\$&").replace(/\{([^}]+)\}/g, (_, a) => `(${a.split(",").join("|")})`)
  .replace(/\*\*\/?/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*") + "$");
const load = (f) => { const j = JSON.parse(fs.readFileSync(f, "utf8")); return j.structured_output ?? j; };
const files = (repo) => execFileSync("git", ["-C", repo, "ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean);
function assign(map, fs_) { const cs = map.components.map((c) => ({ id: c.id, res: c.globs.map(globRe) }));
  const a = {}; let none = 0, multi = 0;
  for (const f of fs_) { const hits = cs.filter((c) => c.res.some((r) => r.test(f))); if (!hits.length) none++; if (hits.length > 1) multi++; a[f] = hits[0]?.id ?? null; }
  return { a, none, multi }; }
const R = `${os.homedir()}/Developer/`;
const runs = { wardian: ["hand-wardian.json", "out/wardian-1.raw.json", "out/wardian-2.raw.json", "out/wardian-update.raw.json"], sow: ["out/sow-1.raw.json"], "alternative-tab": ["out/alttab-1.raw.json"] };
for (const [repo, list] of Object.entries(runs)) { const F = files(R + repo); const res = {};
  for (const f of list) { const m = load(f); const { a, none, multi } = assign(m, F); res[f] = { m, a };
    console.log(`${repo.padEnd(15)} ${f.padEnd(28)} components=${m.components.length} edges=${m.edges.length} files=${F.length} unmatched=${none} multiMatched=${multi}`); }
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) { const A = res[list[i]], B = res[list[j]];
    const sameId = F.filter((f) => A.a[f] && A.a[f] === B.a[f]).length;
    let agree = 0, pairs = 0; for (let x = 0; x < F.length; x++) for (let y = x + 1; y < F.length; y++) { pairs++; if ((A.a[F[x]] === A.a[F[x+0]] && A.a[F[x]] === A.a[F[y]]) === (B.a[F[x]] === B.a[F[y]])) agree++; }
    const ids = new Set(A.m.components.map((c) => c.id)), shared = B.m.components.filter((c) => ids.has(c.id)).length;
    console.log(`   ${list[i]} vs ${list[j]}: sameComponentIdPerFile=${Math.round(100 * sameId / F.length)}%  groupingAgreement=${Math.round(100 * agree / pairs)}%  sharedIds=${shared}/${B.m.components.length}`); } }
