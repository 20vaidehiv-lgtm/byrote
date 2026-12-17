// Real, end-to-end attempts with a given agent: record, compile, verify, activate, run cold.
// Usage: node bench/agent.mjs --agent codex [--model m] [--runs 3] [--task payouts-to-sheet] [--save]
//
// Every attempt counts, also the failed ones, and both sides are checked against the oracle.
// --endpoint http://host/v1 is for a model on your own hardware: it is loaded before the clock starts,
// and Codex is pointed at it (Pi and OpenCode take it from their own configuration).
// --save writes the score to bench/agents.json, and the first full success to test/fixtures/agents,
// where CI replays it without a key.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { parseArgs } from "node:util";
import { AGENTS, Byrote } from "../dist/index.js";
import { llmConfig } from "../dist/config.js";
import { DEMO_TASKS } from "../dist/demo/tasks.js";
import { keep as onlyWhatIsRead } from "./keep.mjs";
import { fresh, isCorrect } from "./oracle.mjs";

const { values } = parseArgs({ options: { agent: { type: "string" }, model: { type: "string" }, runs: { type: "string", default: "3" }, endpoint: { type: "string" }, task: { type: "string", default: "payouts-to-sheet" }, save: { type: "boolean" } } });
const adapter = AGENTS[values.agent];
const task = DEMO_TASKS.find((item) => item.name === values.task);
const version = spawnSync(adapter.bin, ["--version"], { encoding: "utf8" }).stdout.trim().split("\n")[0];

// A stand-in on PATH that runs the real CLI and keeps a copy of what it prints.
const shims = mkdtempSync(join(tmpdir(), "byrote-capture-"));
const real = spawnSync("sh", ["-c", `command -v ${adapter.bin}`], { encoding: "utf8" }).stdout.trim();
const local = values.endpoint && values.agent === "codex"
  ? `-c 'model_provider="local"' -c 'model_providers.local={name="local",base_url="${values.endpoint}",wire_api="responses"}'` : "";
writeFileSync(join(shims, adapter.bin), `#!/bin/bash
set -o pipefail
if [ "$1" = serve ] || [ "$1" = --version ]; then exec "${real}" "$@"; fi
"${real}" "$1" ${local} "\${@:2}" | tee "${shims}/$(date +%s%N).jsonl"
`);
chmodSync(join(shims, adapter.bin), 0o755);
process.env.PATH = `${shims}${delimiter}${process.env.PATH}`;

const agent = llmConfig(values.agent, values.model ?? null);

let loadMs = null;
if (values.endpoint) {
  const began = Date.now();
  const answer = await fetch(`${values.endpoint}/chat/completions`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: values.model.replace(/^[\w-]+\//, ""), max_tokens: 8, messages: [{ role: "user", content: "Say ok." }] }),
  });
  if (!answer.ok) throw new Error(`the model did not load: ${answer.status}`);
  loadMs = Date.now() - began;
}

async function attempt() {
  const seen = new Set(readdirSync(shims));
  const result = { recorded: false, calls: 0, ms: null, tokens: null, costUsd: null, compileTries: null, compileMs: null, verified: false, replayed: false, replayMs: null, problem: null };
  const root = fresh(task);
  const project = await Byrote.open({ root, agent });
  const keep = {};
  try {
    const trace = await project.record({ name: task.name, task: task.task, confirm: async () => true });
    const tokens = trace.usage.inputTokens + trace.usage.cacheReadTokens + trace.usage.cacheWriteTokens + trace.usage.outputTokens;
    Object.assign(result, { calls: trace.calls.length, ms: trace.durationMs, tokens: tokens || null, costUsd: trace.costUsd, recorded: isCorrect(task.name, trace.startedAt, root) });
    Object.assign(keep, { trace, raw: readFileSync(join(shims, readdirSync(shims).filter((name) => name.endsWith(".jsonl") && !seen.has(name)).sort()[0]), "utf8") });
    if (!result.recorded) throw new Error(`the recording is wrong: ${JSON.stringify(trace.calls.map((call) => [call.tool, call.args])).slice(0, 400)}`);

    const problems = [];
    const built = await project.compile(task.name, { onProgress: (step) => step.problems && problems.push(...step.problems) });
    Object.assign(result, { compileTries: built.tries, compileMs: built.durationMs, verified: built.report.status === "passed" });
    if (!result.verified) throw new Error(`not verified: ${problems.join(" | ").slice(0, 400)}`);

    const clean = fresh(task);
    const second = await Byrote.open({ root: clean });
    try {
      await second.store.saveTrace(trace);
      const { workflow, source, js, envelope, traceId, generatedBy } = built.version;
      const saved = await second.store.createVersion({ workflow, source, js, envelope, traceId, parentVersion: null, generatedBy });
      const { approvalId } = await second.verify(workflow, { version: saved.version, live: true });
      await second.decide(approvalId, { approved: true, by: "bench" });
      const runtime = await second.runtime();
      const run = await runtime.wait((await runtime.start(workflow, {})).id);
      Object.assign(result, { replayed: run.status === "completed" && isCorrect(task.name, run.now, clean), replayMs: run.activeMs });
      keep.source = source;
      if (!result.replayed) throw new Error(`the compiled run is wrong: ${run.error?.message ?? "unexpected result"}`);
    } finally {
      await second.close();
    }
  } catch (error) {
    result.problem = error.message.replaceAll(root, "<project>").slice(0, 600);
  } finally {
    await project.close();
  }
  return { result, keep };
}

const attempts = [];
const startedAt = new Date();
const dir = join(import.meta.dirname, "../test/fixtures/agents", values.agent);
let saved = false;
for (let n = 1; n <= Number(values.runs); n++) {
  const { result, keep } = await attempt();
  attempts.push(result);
  console.log(`${values.agent} ${n}/${values.runs}: ${JSON.stringify(result)}`);
  if (values.save && result.replayed && !saved) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "trace.json"), `${JSON.stringify(keep.trace, null, 2)}\n`);
    writeFileSync(join(dir, "workflow.ts"), keep.source);
    writeFileSync(join(dir, "output.jsonl"), onlyWhatIsRead(values.agent, keep.raw));
    saved = true;
  }
}

const entry = {
  agent: values.agent, version, model: attempts.length && (values.model ?? "the agent's default"), local: Boolean(values.endpoint), date: startedAt.toISOString().slice(0, 10), task: task.name,
  command: `node bench/agent.mjs --agent ${values.agent}${values.model ? ` --model ${values.model}` : ""}${values.endpoint ? " --endpoint <your endpoint>" : ""} --runs ${values.runs}`,
  modelLoadMs: loadMs, passed: attempts.filter((item) => item.replayed).length, attempted: attempts.length, attempts,
};
if (values.save) {
  const file = join(import.meta.dirname, "agents.json");
  const others = (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []).filter((item) => item.agent !== entry.agent || item.model !== entry.model);
  writeFileSync(file, `${JSON.stringify([...others, entry], null, 2)}\n`);
}
console.log(`${values.agent}: ${entry.passed} of ${entry.attempted} went all the way`);
