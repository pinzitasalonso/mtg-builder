#!/usr/bin/env node
// The weekly health report's numbers, as one JSON file:
//
//   node scripts/health-report.mjs <out.json>
//
// It reads what this repository can tell about itself, and nothing from the
// live site or its database:
//
// - shipping: the pull requests merged into main, and the CI runs on main,
//   over the last twelve weeks (GitHub, through `gh api`);
// - the code: the tests, the typecheck, `npm audit` of what the site ships,
//   and the direct dependencies that have a newer version;
// - the practice opponent: the self-play benchmark (`npm run practice:bench`).
//
// A week runs Monday to Sunday, UTC. "Last week" is the last one that has
// ended. The report is read by the "Spellpool Health" dashboard, which a
// scheduled task refreshes every Monday. SKIP_BENCH=1 leaves the benchmark
// out (it takes a few minutes); BENCH_GAMES sets its games a list (100).

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = process.env.HEALTH_REPO ?? "pinzitasalonso/mtg-builder";
const WEEKS = 12;
const out = process.argv[2];
if (!out) {
  console.error("usage: node scripts/health-report.mjs <out.json>");
  process.exit(2);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "health-"));

const DAY = 86_400_000;
const iso = (d) => d.toISOString().slice(0, 10);
/** The Monday (UTC) of the week a moment falls in. */
function monday(t) {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7;
  return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)));
}
const now = new Date();
const lastWeek = iso(new Date(Date.parse(monday(now)) - 7 * DAY));
const lastWeekEnd = iso(new Date(Date.parse(lastWeek) + 6 * DAY));
const since = iso(new Date(Date.parse(lastWeek) - (WEEKS - 1) * 7 * DAY));

function gh(args) {
  return JSON.parse(execFileSync("gh", ["api", ...args], { encoding: "utf8", maxBuffer: 64 << 20 }));
}
function run(cmd, args, env = {}) {
  const r = spawnSync(cmd, args, { cwd: root, encoding: "utf8", maxBuffer: 256 << 20, env: { ...process.env, ...env } });
  return { code: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

// ── Shipping ─────────────────────────────────────────────────────────────

const prs = [];
for (let page = 1; page <= 10; page++) {
  const r = gh(["-X", "GET", "search/issues", "-f", `q=repo:${REPO} is:pr is:merged base:main merged:>=${since}`, "-f", "per_page=100", "-f", `page=${page}`]);
  for (const it of r.items) {
    const merged = it.pull_request?.merged_at;
    if (!merged) continue;
    prs.push({ number: it.number, title: it.title, url: it.html_url, merged_at: merged, week: monday(merged) });
  }
  if (r.items.length < 100) break;
}
prs.sort((a, b) => b.merged_at.localeCompare(a.merged_at));

const ci = [];
for (let page = 1; page <= 10; page++) {
  const r = gh(["-X", "GET", `repos/${REPO}/actions/runs`, "-f", "branch=main", "-f", "event=push", "-f", `created=>=${since}`, "-f", "per_page=100", "-f", `page=${page}`]);
  for (const w of r.workflow_runs) {
    ci.push({ id: String(w.id), workflow: w.name, status: w.status, conclusion: w.conclusion ?? "", created_at: w.created_at, week: monday(w.created_at), title: w.display_title, sha: w.head_sha.slice(0, 7), url: w.html_url });
  }
  if (r.workflow_runs.length < 100) break;
}
ci.sort((a, b) => b.created_at.localeCompare(a.created_at));

// ── The code ─────────────────────────────────────────────────────────────

const code = [];
const vulns = [];
const deps = [];

{
  const file = path.join(tmp, "vitest.json");
  const r = run("npx", ["vitest", "run", "--reporter=json", `--outputFile=${file}`]);
  let t = null;
  try {
    t = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    /* the run didn't get as far as its report */
  }
  const total = t?.numTotalTests ?? 0;
  const passed = t?.numPassedTests ?? 0;
  const failed = t ? t.numFailedTests + (t.numFailedTestSuites ?? 0) : 1;
  code.push({ metric: "tests_passed", label: "Tests passing", value: passed, of: total, status: r.code === 0 && failed === 0 ? "ok" : "bad" });
  code.push({ metric: "tests_failed", label: "Tests failing", value: t ? t.numFailedTests : null, of: total, status: failed === 0 ? "ok" : "bad" });
}
{
  const r = run("npx", ["tsc", "--noEmit"]);
  const errors = (r.out.match(/error TS\d+/g) ?? []).length;
  code.push({ metric: "type_errors", label: "Type errors", value: r.code === 0 ? 0 : Math.max(errors, 1), of: null, status: r.code === 0 ? "ok" : "bad" });
}
{
  const r = run("npm", ["audit", "--json", "--omit=dev"]);
  let a = null;
  try {
    a = JSON.parse(r.out);
  } catch {
    /* the registry didn't answer */
  }
  const v = a?.metadata?.vulnerabilities ?? null;
  for (const sev of ["critical", "high", "moderate", "low"]) {
    code.push({ metric: `vuln_${sev}`, label: `${sev[0].toUpperCase()}${sev.slice(1)} vulnerabilities`, value: v ? v[sev] : null, of: null, status: !v ? "unknown" : v[sev] === 0 ? "ok" : sev === "critical" || sev === "high" ? "bad" : "warn" });
  }
  for (const [name, x] of Object.entries(a?.vulnerabilities ?? {})) {
    const advisories = x.via.filter((y) => typeof y === "object");
    const fix = x.fixAvailable === true ? "npm audit fix" : x.fixAvailable && typeof x.fixAvailable === "object" ? `${x.fixAvailable.name} ${x.fixAvailable.version}${x.fixAvailable.isSemVerMajor ? " (a major change)" : ""}` : "none yet";
    vulns.push({ package: name, severity: x.severity, direct: Boolean(x.isDirect), advisory: advisories.map((y) => y.title).join("; ") || `through ${x.via.join(", ")}`, url: advisories[0]?.url ?? "", fix });
  }
  const rank = { critical: 0, high: 1, moderate: 2, low: 3, info: 4 };
  vulns.sort((p, q) => rank[p.severity] - rank[q.severity] || p.package.localeCompare(q.package));
}
{
  const r = run("npm", ["outdated", "--json"]);
  let o = {};
  try {
    o = JSON.parse(r.out || "{}");
  } catch {
    /* the registry didn't answer */
  }
  const major = (v) => {
    const [a, b] = String(v).split(".").map((n) => parseInt(n, 10));
    // 0.x moves its "major" in the second number.
    return a === 0 ? `0.${b}` : String(a);
  };
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  for (const [name, x] of Object.entries(o)) {
    if (!x.current || !x.latest || /-(rc|beta|alpha|canary|next)/.test(x.latest)) continue;
    const behind = major(x.current) !== major(x.latest) ? "major" : x.current.split(".")[1] !== x.latest.split(".")[1] ? "minor" : "patch";
    deps.push({ package: name, current: x.current, latest: x.latest, behind, dev: Boolean(pkg.devDependencies?.[name]) });
  }
  const rank = { major: 0, minor: 1, patch: 2 };
  deps.sort((p, q) => rank[p.behind] - rank[q.behind] || p.package.localeCompare(q.package));
  code.push({ metric: "deps_major", label: "A major version behind", value: deps.filter((d) => d.behind === "major").length, of: deps.length, status: "info" });
}

// ── The practice opponent ────────────────────────────────────────────────

let opponent = [];
let bench = null;
if (!process.env.SKIP_BENCH) {
  const file = path.join(tmp, "bench.json");
  const games = process.env.BENCH_GAMES ?? "100";
  run("npm", ["run", "practice:bench"], { GAMES: games, BENCH_JSON: file });
  try {
    bench = JSON.parse(fs.readFileSync(file, "utf8"));
    opponent = bench.rows.map((x) => ({ ...x, median: x.median ?? null }));
  } catch {
    /* the benchmark didn't finish */
  }
}

// ── The file ─────────────────────────────────────────────────────────────

const commit = run("git", ["rev-parse", "--short", "HEAD"]).out.trim();
const report = {
  generated_at: now.toISOString(),
  week_start: lastWeek,
  week_end: lastWeekEnd,
  since,
  commit,
  bench_games: bench?.games ?? null,
  bench_turns: bench?.turns ?? null,
};
const meta = [
  { label: "scripts/health-report.mjs", value: fs.readFileSync(fileURLToPath(import.meta.url), "utf8"), type: "code", lang: "javascript" },
  { label: "Repository", value: `${REPO} at ${commit}` },
  { label: "Made", value: now.toISOString() },
];
fs.writeFileSync(out, JSON.stringify({ report: [report], prs, ci, code, vulns, deps, opponent, meta }, null, 1));
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${out}: ${prs.length} PRs, ${ci.length} CI runs, ${code.length} code checks, ${vulns.length} vulnerable packages, ${deps.length} outdated, ${opponent.length} benchmark lists; last week ${lastWeek} to ${lastWeekEnd}`);
