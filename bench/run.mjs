// Agent vs compiled, measured. Usage: npm run bench -- [--agent 5] [--compiled 20] [--task <name>]
//
// For each demo task: let a real agent do it N times, each time in a fresh world; compile the
// first correct recording; then run the compiled version M times, each time in a fresh world.
// Every run, on both sides, is checked against an oracle computed from the demo's data. Needs a
// signed-in `claude` CLI or ANTHROPIC_API_KEY. Writes bench/results.json.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { DEMO_TASKS } from "../dist/demo/tasks.js";
import { Byrote } from "../dist/index.js";
import { median } from "../dist/report/report.js";
import { fresh, isCorrect } from "./oracle.mjs";

const { values } = parseArgs({ options: { agent: { type: "string", default: "5" }, compiled: { type: "string", default: "20" }, task: { type: "string" } } });
const bin = new URL("../bin/byrote.js", import.meta.url).pathname;
const sum = (items, of) => items.reduce((total, item) => total + of(item), 0);
const summary = (runs) => {
  const times = runs.map((run) => run.ms);
  return {
    runs: runs.length, correct: runs.filter((run) => run.correct).length,
    medianMs: Math.round(median(times)), minMs: Math.round(Math.min(...times)), maxMs: Math.round(Math.max(...times)),
    medianTokens: Math.round(median(runs.map((run) => run.tokens))), medianCostUsd: median(runs.map((run) => run.costUsd)),
  };
};

const tasks = [];
let model = "";
for (const task of DEMO_TASKS.filter((item) => !values.task || item.name === values.task)) {
  const agentRuns = [];
  let recorded = null;
  for (let i = 0; i < Number(values.agent); i++) {
    const root = fresh(task);
    const project = await Byrote.open({ root });
    const trace = await project.record({ name: task.name, task: task.task, confirm: async () => true });
    const { usage } = trace;
    model = trace.model;
    const correct = isCorrect(task.name, trace.startedAt, root);
    agentRuns.push({
      ms: trace.durationMs, tokens: usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens + usage.outputTokens,
      costUsd: trace.costUsd, turns: trace.turns, toolCalls: trace.calls.length, correct,
    });
    console.log(`${task.name}  agent ${i + 1}: ${trace.durationMs} ms, $${trace.costUsd.toFixed(4)}, ${correct ? "correct" : "WRONG"}`);
    if (!recorded && correct) recorded = { project, trace };
    else await project.close();
  }
  if (!recorded) throw new Error(`no correct agent run of ${task.name} to compile`);

  const built = await recorded.project.compile(task.name);
  if (built.report.status !== "passed") throw new Error(`${task.name} did not compile: ${JSON.stringify(built.report.checks)}`);
  const compile = { ms: built.durationMs, costUsd: built.costUsd, tries: built.tries };
  console.log(`${task.name}  compile: ${compile.ms} ms, $${compile.costUsd.toFixed(4)}, ${compile.tries} tries`);
  await recorded.project.close();

  const compiledRuns = [];
  // Runs that use a model cost money and vary little: the same count as the agent's.
  const wanted = Number(built.version.source.includes("llm(") ? values.agent : values.compiled);
  for (let i = 0; i < wanted; i++) {
    const root = fresh(task);
    const project = await Byrote.open({ root });
    await project.store.saveTrace(recorded.trace);
    const { workflow, source, js, envelope, traceId, generatedBy } = built.version;
    const { version } = await project.store.createVersion({ workflow, source, js, envelope, traceId, parentVersion: null, generatedBy });
    const { approvalId } = await project.verify(workflow, { version });
    await project.decide(approvalId, { approved: true, by: "bench" });
    await project.close();

    // A cold process, exactly what cron would start.
    const started = performance.now();
    const { stdout, status } = spawnSync(process.execPath, [bin, "run", workflow, "--json"], { cwd: root, encoding: "utf8" });
    const processMs = performance.now() - started;
    const run = JSON.parse(stdout);
    const again = await Byrote.open({ root });
    const steps = await again.store.listSteps(run.id);
    await again.close();
    compiledRuns.push({
      ms: run.activeMs, processMs: Math.round(processMs), tokens: sum(steps, (s) => s.inputTokens + s.outputTokens), costUsd: sum(steps, (s) => s.costUsd),
      toolCalls: steps.filter((s) => s.kind === "tool").length, llmSteps: steps.filter((s) => s.kind === "llm").length,
      correct: status === 0 && isCorrect(task.name, run.now, root),
    });
  }

  const agent = summary(agentRuns);
  const compiled = { ...summary(compiledRuns), medianProcessMs: median(compiledRuns.map((run) => run.processMs)), llmSteps: compiledRuns[0].llmSteps };
  // Runs until the one-off compile has paid for itself.
  const breakEvenRuns = Math.ceil(compile.costUsd / (agent.medianCostUsd - compiled.medianCostUsd));
  tasks.push({ name: task.name, title: task.title, agent, compile, compiled, breakEvenRuns, agentRuns, compiledRuns });
  console.log(`${task.name}  compiled: ${compiled.medianMs} ms (${compiled.medianProcessMs} ms with process start), $${compiled.medianCostUsd.toFixed(4)}, ${compiled.correct}/${compiled.runs} correct`);
}

if (!values.task) {
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  writeFileSync(new URL("results.json", import.meta.url), `${JSON.stringify({
    date: new Date().toISOString().slice(0, 10), byrote: version, model, command: `npm run bench -- --agent ${values.agent} --compiled ${values.compiled}`,
    machine: `${cpus().length}-core ${process.arch}, ${process.platform}, Node ${process.versions.node}`,
    note: "Payments, spreadsheet, bank, ledger, helpdesk and chat are local stand-ins that speak MCP, so tool latency is near zero on both sides. Cost is the list price of the tokens used.",
    tasks,
  }, null, 2)}\n`);
}
