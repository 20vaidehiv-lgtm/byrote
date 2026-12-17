// Writes the measured tables into README.md and docs, from the JSON the benchmarks left behind.
// Usage: npm run tables. With --check it only fails if a page is out of date.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const json = (name) => JSON.parse(readFileSync(join(root, "bench", name), "utf8"));
const bench = json("results.json");
const mcp = json("mcp.json");
const agents = json("agents.json");
const real = json("real.json");

const time = (ms) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
const usd = (value) => (value === null ? "not reported" : value === 0 ? "$0.00" : `$${value.toFixed(value < 0.01 ? 4 : 3)}`);
const count = (value) => (value === null ? "not reported" : Math.round(value).toLocaleString("en-US"));
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const table = (head, rows) => [head, head.map(() => "---"), ...rows].map((row) => `| ${row.join(" | ")} |`).join("\n");

const receipt = table(
  ["Task", "", "Time", "Tokens", "Cost", "Correct"],
  bench.tasks.flatMap(({ title, agent, compiled }) => [
    [`**${title}**`, "agent", time(agent.medianMs), count(agent.medianTokens), usd(agent.medianCostUsd), `${agent.correct} of ${agent.runs}`],
    ["", "**compiled**", `**${time(compiled.medianMs)}**<br><sub>${time(compiled.medianProcessMs)} with process start</sub>`, `**${count(compiled.medianTokens)}**`, `**${usd(compiled.medianCostUsd)}**`, `${compiled.correct} of ${compiled.runs}`],
  ]),
);
const receiptNote = `Medians, ${bench.model}, ${bench.date}. The compiled time is the workflow inside a running process, as under \`byrote serve\`; "with process start" adds launching \`byrote run\` from a shell. Reproduce: \`${bench.command}\``;

const once = table(
  ["Task", "Compile, once", "Pays back after", "With process start"],
  bench.tasks.map(({ title, compile, compiled, breakEvenRuns }) => [title, `${time(compile.ms)}, ${usd(compile.costUsd)}`, `${breakEvenRuns} runs`, time(compiled.medianProcessMs)]),
);

const NAMES = { claude: "Claude Code", codex: "Codex CLI", opencode: "OpenCode", pi: "Pi" };
// An adapter works if it carried one attempt all the way, with any model. A model that fails the task does not make it broken.
const works = (agent) => agents.some((entry) => entry.agent === agent && entry.passed > 0);
const score = table(
  ["Agent", "Version", "Adapter works", "Model", "Passed the task", "Recording, median", "Tokens", "Cost"],
  [...agents].sort((a, b) => Number(a.local) - Number(b.local) || String(a.modelLabel ?? a.model).localeCompare(String(b.modelLabel ?? b.model))).map((entry) => {
    const recorded = entry.attempts.filter((item) => item.ms !== null);
    const tokens = recorded.map((item) => item.tokens).filter((value) => value !== null);
    const costs = recorded.map((item) => item.costUsd).filter((value) => value !== null);
    return [
      NAMES[entry.agent], entry.version.replace(/[^\d.]/g, ""), works(entry.agent) ? "yes" : "not shown yet", entry.modelLabel ?? entry.model, `**${entry.passed} of ${entry.attempted}**`,
      recorded.length ? time(median(recorded.map((item) => item.ms))) : "none", tokens.length ? count(median(tokens)) : "not reported",
      entry.local ? "local, no API cost" : costs.length ? usd(median(costs)) : "not reported",
    ];
  }),
);
const scoreNote = `Measured ${agents[0].date} on the payouts task, three attempts per row, none repeated. An attempt passes only if the agent's own result, the compile, the verification and a cold run were all correct. "Adapter works" means at least one attempt with that agent, with any model, passed: a model that gets the task wrong does not make the agent unsupported. Every attempt is listed in [bench/agents.json](https://github.com/lowcodrAI/byrote/blob/main/bench/agents.json).`;

const viaMcp = table(
  ["", "Time", "Tokens", "Cost", "Correct"],
  [
    ["Claude Code does the task", time(bench.tasks[0].agent.medianMs), count(bench.tasks[0].agent.medianTokens), usd(bench.tasks[0].agent.medianCostUsd), `${bench.tasks[0].agent.correct} of ${bench.tasks[0].agent.runs}`],
    ["Claude Code calls the workflow", time(mcp.oneToolCall.medianMs), count(mcp.oneToolCall.medianTokens), usd(mcp.oneToolCall.medianCostUsd), `${mcp.oneToolCall.correct} of ${mcp.oneToolCall.runs}`],
  ],
);
const mcpNote = `Whole sessions, medians, ${mcp.model}, ${mcp.date}. Reproduce: \`${mcp.command}\``;

const range = ({ medianMs, minMs, maxMs }, bold = false) => `${bold ? `**${time(medianMs)}**` : time(medianMs)}<br><sub>${time(minMs)} to ${time(maxMs)}</sub>`;
const onNetwork = table(
  ["Task", "", "Time, median<br><sub>fastest to slowest</sub>", "Tokens", "Cost", "Correct"],
  [
    [`**${real.task.title}**<br><sub>real API, network included</sub>`, "agent", range(real.agent), count(real.agent.medianTokens), usd(real.agent.medianCostUsd), `${real.agent.correct} of ${real.agent.runs}`],
    ["", "**compiled**", `${range(real.compiled, true)}<br><sub>${time(real.compiled.medianProcessMs)} with process start</sub>`, `**${count(real.compiled.medianTokens)}**`, `**${usd(real.compiled.medianCostUsd)}**`, `${real.compiled.correct} of ${real.compiled.runs}`],
  ],
);
const realNote = `GitHub's own MCP server, read-only, over the public API, and the reference filesystem server. ${real.model}, ${real.date}. Compiling cost ${usd(real.compile.costUsd)}. Reproduce: \`${real.command}\``;

const blocks = { real: `${onNetwork}\n\n<sub>${realNote}</sub>`, receipt: `${receipt}\n\n<sub>${receiptNote}</sub>`, once, agents: `${score}\n\n<sub>${scoreNote}</sub>`, mcp: `${viaMcp}\n\n<sub>${mcpNote}</sub>` };
// Prose cannot be generated, so it is checked: every time or price written in these pages must be one the benchmarks measured.
const measured = new Set(["$0", "$0.00"]);
const say = (ms, usdValue) => {
  if (ms != null) for (const text of [time(ms), `${Math.round(ms)} ms`, `${Math.round(ms / 1000)} seconds`, `${Math.round(ms / 1000)} secondes`, `${Math.round(ms)} milliseconds`, `${Math.round(ms)} millisecondes`, `${time(ms).replace(".", ",")}`]) measured.add(text);
  if (usdValue != null && usdValue > 0) for (const text of [usd(usdValue), `$${usdValue.toFixed(2)}`, `${Math.round(usdValue * 100)} cents`, `${Math.round(usdValue * 100)} centimes`]) measured.add(text);
};
for (const { agent, compile, compiled } of bench.tasks) {
  say(agent.medianMs, agent.medianCostUsd); say(compile.ms, compile.costUsd); say(compiled.medianMs, compiled.medianCostUsd); say(compiled.medianProcessMs, null);
}
say(mcp.oneToolCall.medianMs, mcp.oneToolCall.medianCostUsd);
say(real.agent.medianMs, real.agent.medianCostUsd); say(real.compile.ms, real.compile.costUsd); say(real.compiled.medianMs, null); say(real.compiled.medianProcessMs, null);
for (const ms of [real.agent.minMs, real.agent.maxMs, real.compiled.minMs, real.compiled.maxMs]) say(ms, null);
const FIGURE = /\$\d+(?:\.\d+)?|\b\d+(?:[.,]\d+)? (?:ms|s|seconds|secondes|milliseconds|millisecondes|cents|centimes)\b/g;
// The launch drafts live in .harness/, which git ignores: checked here when present, skipped in a clone or CI.
let stale = 0;
for (const page of ["README.md", ".harness/launch.md"].filter((page) => existsSync(join(root, page)))) {
  const prose = readFileSync(join(root, page), "utf8").replace(/<!-- table:\w+ -->[\s\S]*?<!-- \/table -->/g, "");
  for (const match of prose.matchAll(FIGURE)) {
    if (measured.has(match[0].replace(/\.$/, ""))) continue;
    const line = prose.slice(0, match.index).split("\n").length;
    process.stderr.write(`${page}:${line}: "${match[0]}" is not a measured figure\n`);
    stale++;
  }
}
for (const page of ["README.md", "docs/benchmarks.md", "docs/agents.md", "docs/mcp.md"]) {
  const path = join(root, page);
  const before = readFileSync(path, "utf8");
  const after = before.replace(/(<!-- table:(\w+) -->\n)[\s\S]*?(<!-- \/table -->)/g, (_, open, name, close) => `${open}\n${blocks[name]}\n\n${close}`);
  if (before === after) continue;
  if (process.argv.includes("--check")) stale++, console.error(`${page} does not match the measurements: run npm run tables`);
  else writeFileSync(path, after);
}
process.exit(stale ? 1 : 0);
