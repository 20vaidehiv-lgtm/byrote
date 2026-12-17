// The workflow as one MCP tool, measured. Usage: npm run bench:mcp -- [--runs 5] [--task payouts-to-sheet]
//
// Session 1: Claude Code records the task, compiles it and verifies it, all through `byrote mcp`.
// Then the script approves and exposes it, standing in for the person (no MCP tool can).
// Sessions 2 to N+1: a new session each, in a fresh world, is asked for the task and finds one tool.
// Same model, flags and system prompt as the agent runs in bench/results.json. Writes bench/mcp.json.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { RECORD_SYSTEM } from "../dist/record/recorder.js";
import { DEMO_TASKS } from "../dist/demo/tasks.js";
import { Byrote } from "../dist/index.js";
import { median } from "../dist/report/report.js";
import { fresh, isCorrect } from "./oracle.mjs";

const { values } = parseArgs({ options: { runs: { type: "string", default: "5" }, task: { type: "string", default: "payouts-to-sheet" }, model: { type: "string", default: "claude-opus-5-5" } } });
const task = DEMO_TASKS.find((item) => item.name === values.task);
const bin = join(import.meta.dirname, "../bin/byrote.js");
// Sessions started from inside Claude Code would otherwise carry its marks.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CLAUDE")));

function session(root, prompt, allowed) {
  const started = performance.now();
  const servers = { mcpServers: { byrote: { command: process.execPath, args: [bin, "mcp"] } } };
  const child = spawn("claude", [
    "-p", "--verbose", "--output-format", "stream-json", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence", "--tools", "",
    "--system-prompt", RECORD_SYSTEM(new Date()), "--model", values.model, "--mcp-config", JSON.stringify(servers), "--allowedTools", allowed,
  ], { cwd: root, env, stdio: ["pipe", "pipe", "inherit"] });
  child.stdin.end(prompt);
  let raw = "";
  child.stdout.on("data", (chunk) => (raw += chunk));
  return new Promise((resolve) => child.on("close", () => {
    const events = raw.trim().split("\n").map((line) => JSON.parse(line));
    const result = events.findLast((event) => event.type === "result");
    const { usage } = result;
    resolve({
      ms: Math.round(performance.now() - started), text: result.result, turns: result.num_turns, costUsd: result.total_cost_usd,
      tokens: usage.input_tokens + usage.output_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens,
      calls: events.filter((event) => event.type === "assistant").flatMap((event) => event.message.content.filter((block) => block.type === "tool_use").map((block) => block.name.replace("mcp__byrote__", ""))),
    });
  }));
}

const first = fresh(task);
const made = await session(first, `Use byrote to record this recurring task while you do it, then compile it and verify it. Name it ${task.name}.\n\n${task.task}`, "mcp__byrote");
console.log(`session 1: ${made.ms} ms, ${made.tokens} tokens, $${made.costUsd.toFixed(4)}: ${made.calls.join(", ")}\n${made.text}\n`);
const project = await Byrote.open({ root: first });
const trace = await project.store.getTrace(task.name);
const recordedRight = isCorrect(task.name, trace.startedAt, first);
const version = await project.version(task.name);
const [pending] = await project.store.listApprovals({ kind: "version", workflow: task.name, status: "pending" });
if (!recordedRight || !pending) throw new Error(`session 1 did not get there: recording ${recordedRight ? "correct" : "WRONG"}, ${pending ? "" : "nothing "}waiting for approval`);
await project.close();

const calls = [];
for (let i = 0; i < Number(values.runs); i++) {
  const root = fresh(task);
  const clean = await Byrote.open({ root });
  await clean.store.saveTrace(trace);
  const { workflow, source, js, envelope, traceId, generatedBy } = version;
  const saved = await clean.store.createVersion({ workflow, source, js, envelope, traceId, parentVersion: null, generatedBy });
  const { approvalId } = await clean.verify(workflow, { version: saved.version });
  await clean.decide(approvalId, { approved: true, by: "bench" });
  await clean.store.setExposed(workflow, true);
  await clean.close();
  const result = await session(root, task.task, "mcp__byrote");
  const after = await Byrote.open({ root });
  const [run] = await after.store.listRuns({ workflow });
  await after.close();
  const correct = run?.status === "completed" && isCorrect(task.name, run.now, root);
  calls.push({ ms: result.ms, tokens: result.tokens, costUsd: result.costUsd, turns: result.turns, calls: result.calls, correct });
  console.log(`call ${i + 1}: ${result.ms} ms, ${result.tokens} tokens, $${result.costUsd.toFixed(4)}, ${correct ? "correct" : "WRONG"}: ${result.calls.join(", ")}`);
}

const { text: _text, ...setup } = made;
const { version: byrote } = JSON.parse(readFileSync(join(import.meta.dirname, "../package.json"), "utf8"));
writeFileSync(join(import.meta.dirname, "mcp.json"), `${JSON.stringify({
  date: new Date().toISOString().slice(0, 10), byrote, model: values.model, task: task.name, command: `npm run bench:mcp -- --runs ${values.runs} --task ${values.task}`,
  machine: `${cpus().length}-core ${process.arch}, ${process.platform}, Node ${process.versions.node}`,
  note: "A whole Claude Code session per call: process start, MCP start, the model's turns and the run itself.",
  recordCompileVerify: setup,
  oneToolCall: {
    runs: calls.length, correct: calls.filter((call) => call.correct).length,
    medianMs: median(calls.map((call) => call.ms)), medianTokens: median(calls.map((call) => call.tokens)), medianCostUsd: median(calls.map((call) => call.costUsd)),
  },
  calls,
}, null, 2)}\n`);
const dir = join(import.meta.dirname, "../examples/recorded-from-chat");
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "trace.json"), `${JSON.stringify(trace, null, 2)}\n`);
writeFileSync(join(dir, "workflow.ts"), version.source);
