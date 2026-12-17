// Agent vs compiled on a real service, network included. Usage: npm run bench:real -- [--agent 5] [--compiled 20]
//
// GitHub's own MCP server reads four public repositories; the reference filesystem server writes
// a digest file. Both sides are checked against an oracle that asks the GitHub REST API directly.
// Needs docker, a signed-in `gh` (its token is read at run time, kept in the environment and
// never written anywhere) and a signed-in `claude` CLI. Writes bench/real.json.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Byrote } from "../dist/index.js";
import { median } from "../dist/report/report.js";

const { values } = parseArgs({ options: { agent: { type: "string", default: "5" }, compiled: { type: "string", default: "20" } } });
const REPOS = ["nodejs/node", "microsoft/TypeScript", "vitejs/vite", "anthropics/claude-code"];
const NAME = "github-digest";
const TASK = [
  `Every morning, write a digest of yesterday's activity in four public GitHub repositories: ${REPOS.join(", ").replace(/, ([^,]*)$/, " and $1")}. Days are UTC.`,
  "Write it with the files tools to a file named digest-YYYY-MM-DD.md, with yesterday's date, in the folder the files server allows. Write the file once.",
  "Start with the line `# GitHub digest YYYY-MM-DD`. Then one section per repository, in that order, headed `## owner/repo`.",
  "In each section: one line per release published yesterday, oldest first, `- release <tag>`; then one line per pull request merged yesterday, oldest merge first, `- #<number> <title> (@<author>)`.",
  "A section with neither has the single line `- nothing`.",
].join("\n");

const config = new URL("../examples/github-digest/byrote.config.json", import.meta.url).pathname;
const bin = new URL("../bin/byrote.js", import.meta.url).pathname;
process.env.GITHUB_TOKEN = execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
// One folder for every run, so the path the agent wrote to is valid for the compiled runs too.
process.env.DIGEST_DIR = mkdtempSync(join(tmpdir(), "byrote-digest-"));

const github = async (path) => {
  const answer = await fetch(`https://api.github.com/${path}`, { headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: "application/vnd.github+json" } });
  if (!answer.ok) throw new Error(`GitHub answered ${answer.status} for ${path}`);
  return answer.json();
};
const dayBefore = (now) => new Date(now - 86_400_000).toISOString().slice(0, 10);
const onDay = (iso, day) => typeof iso === "string" && iso.slice(0, 10) === day;

/** What the digest must say, asked from the REST API, never from a run. Cached per day. */
const expected = new Map();
async function truth(day) {
  if (expected.has(day)) return expected.get(day);
  const next = new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);
  const before = new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);
  const sections = [];
  for (const repo of REPOS) {
    const releases = (await github(`repos/${repo}/releases?per_page=100`))
      .filter((release) => onDay(release.published_at, day))
      .sort((a, b) => a.published_at.localeCompare(b.published_at)).map((release) => release.tag_name);
    // A wider search, then the exact UTC day from merged_at, so the oracle does not depend on how search reads dates.
    const found = await github(`search/issues?per_page=100&q=${encodeURIComponent(`repo:${repo} is:pr is:merged merged:${before}..${next}`)}`);
    const pulls = found.items.filter((item) => onDay(item.pull_request?.merged_at, day))
      .sort((a, b) => a.pull_request.merged_at.localeCompare(b.pull_request.merged_at)).map((item) => ({ number: item.number, login: item.user.login }));
    sections.push({ repo, releases, pulls });
  }
  expected.set(day, sections);
  return sections;
}

async function isCorrect(now) {
  const day = dayBefore(now);
  const file = join(process.env.DIGEST_DIR, `digest-${day}.md`);
  if (!existsSync(file)) return false;
  const lines = readFileSync(file, "utf8").split("\n").map((line) => line.trimEnd()).filter(Boolean);
  if (lines[0] !== `# GitHub digest ${day}`) return false;
  const want = [];
  for (const { repo, releases, pulls } of await truth(day)) {
    want.push(`## ${repo}`);
    if (!releases.length && !pulls.length) want.push("- nothing");
    for (const tag of releases) want.push(`- release ${tag}`);
    for (const { number, login } of pulls) want.push(`- #${number} … (@${login})`);
  }
  const got = lines.slice(1);
  return got.length === want.length && want.every((line, i) => {
    const pull = line.match(/^- #(\d+) … \(@(.+)\)$/);
    return pull ? got[i].startsWith(`- #${pull[1]} `) && got[i].endsWith(`(@${pull[2]})`) : got[i] === line;
  });
}

const clear = () => {
  rmSync(process.env.DIGEST_DIR, { recursive: true, force: true });
  mkdirSync(process.env.DIGEST_DIR, { recursive: true });
};
const project = () => {
  const root = mkdtempSync(join(tmpdir(), "byrote-bench-github-"));
  copyFileSync(config, join(root, "byrote.config.json"));
  return root;
};
const spread = (runs) => {
  const times = runs.map((run) => run.ms);
  return {
    runs: runs.length, correct: runs.filter((run) => run.correct).length,
    medianMs: Math.round(median(times)), minMs: Math.round(Math.min(...times)), maxMs: Math.round(Math.max(...times)),
    medianTokens: Math.round(median(runs.map((run) => run.tokens))), medianCostUsd: median(runs.map((run) => run.costUsd)),
  };
};

const agentRuns = [];
let recorded = null;
let model = "";
for (let i = 0; i < Number(values.agent); i++) {
  clear();
  const root = project();
  const byrote = await Byrote.open({ root });
  const trace = await byrote.record({ name: NAME, task: TASK, confirm: async () => true });
  model = trace.model;
  const { usage } = trace;
  const correct = await isCorrect(new Date(trace.startedAt).getTime());
  agentRuns.push({ ms: trace.durationMs, tokens: usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens + usage.outputTokens, costUsd: trace.costUsd, turns: trace.turns, toolCalls: trace.calls.length, correct });
  console.log(`agent ${i + 1}: ${trace.durationMs} ms, ${trace.calls.length} calls, $${trace.costUsd?.toFixed(4)}, ${correct ? "correct" : "WRONG"}`);
  if (!recorded && correct) recorded = { byrote, root, trace };
  else await byrote.close();
}
if (!recorded) throw new Error("no correct agent run to compile");

const built = await recorded.byrote.compile(NAME);
if (built.report.status !== "passed") throw new Error(`did not compile: ${JSON.stringify(built.report.checks)}`);
const compile = { ms: built.durationMs, costUsd: built.costUsd, tries: built.tries };
console.log(`compile: ${compile.ms} ms, $${compile.costUsd.toFixed(4)}, ${compile.tries} tries`);
const { approvalId } = await recorded.byrote.verify(NAME, { version: built.version.version, live: true });
await recorded.byrote.decide(approvalId, { approved: true, by: "bench" });
await recorded.byrote.close();

const compiledRuns = [];
for (let i = 0; i < Number(values.compiled); i++) {
  clear();
  // GitHub allows 30 searches a minute; the pause is not part of any measured time.
  if (i) await sleep(10_000);
  const started = performance.now();
  const { stdout, status } = spawnSync(process.execPath, [bin, "run", NAME, "--json"], { cwd: recorded.root, encoding: "utf8" });
  const processMs = performance.now() - started;
  const run = JSON.parse(stdout);
  const correct = status === 0 && (await isCorrect(new Date(run.now).getTime()));
  compiledRuns.push({ ms: run.activeMs, processMs: Math.round(processMs), tokens: 0, costUsd: 0, correct });
  console.log(`compiled ${i + 1}: ${run.activeMs} ms (${Math.round(processMs)} ms with process start), ${correct ? "correct" : "WRONG"}`);
}

const agent = spread(agentRuns);
const compiled = { ...spread(compiledRuns), medianProcessMs: median(compiledRuns.map((run) => run.processMs)), minProcessMs: Math.min(...compiledRuns.map((run) => run.processMs)), maxProcessMs: Math.max(...compiledRuns.map((run) => run.processMs)) };
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
writeFileSync(new URL("real.json", import.meta.url), `${JSON.stringify({
  date: new Date().toISOString().slice(0, 10), byrote: version, model, command: `npm run bench:real -- --agent ${values.agent} --compiled ${values.compiled}`,
  machine: `${cpus().length}-core ${process.arch}, ${process.platform}, Node ${process.versions.node}`,
  note: "Real services, network included: GitHub's MCP server (docker, read-only, toolsets repos and pull_requests) over the public API, and the reference filesystem MCP server. The compiled time is the run: its tool calls, one after another, over the network. With process start adds launching byrote and both servers (docker and npx). The agent time is the session as the agent reports it.",
  task: { name: NAME, title: "GitHub activity digest", repos: REPOS, text: TASK },
  agent, compile, compiled, agentRuns, compiledRuns,
}, null, 2)}\n`);
writeFileSync(new URL("../examples/github-digest/workflow.ts", import.meta.url), built.version.source);
console.log(`agent ${agent.medianMs} ms median (${agent.minMs}–${agent.maxMs}), compiled ${compiled.medianMs} ms (${compiled.minMs}–${compiled.maxMs}), ${compiled.medianProcessMs} ms with process start`);
process.exit(0);
