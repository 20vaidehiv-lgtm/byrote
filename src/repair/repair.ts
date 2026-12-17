import { canonical } from "../canonical.js";
import { buildModule, toolTypes } from "../compile/bundle.js";
import { compilePrompt, SYSTEM } from "../compile/compile.js";
import { schemaHash } from "../engine/runtime.js";
import { ByroteError } from "../errors.js";
import { addCost, type LlmProvider } from "../llm/provider.js";
import type { ToolTransport } from "../mcp/transport.js";
import { inferSchema, validate } from "../schema.js";
import type { Store } from "../store.js";
import type { Envelope, Investigation, Json, PinnedTool, Run, Step, Trace, VerificationReport, WorkflowVersion, JsonSchema } from "../types.js";

export interface Repair {
  investigation: Investigation;
  before: WorkflowVersion;
  version: WorkflowVersion;
  report: VerificationReport;
  explanation: string;
  costUsd: number | null;
}

/**
 * One investigation in, one proposed version out. The proposal goes through the same
 * verifier as any version, plus the failed run itself, and still needs a person.
 */
export async function repair(options: {
  store: Store;
  investigationId: string;
  provider: LlmProvider;
  transport: ToolTransport;
  verify(version: WorkflowVersion, trace: Trace, regression: { run: Run; steps: Step[]; trace: Trace }): Promise<VerificationReport>;
  maxTries?: number;
  onProgress?(message: string): void;
}): Promise<Repair> {
  const { store, provider } = options;
  const investigation = await store.getInvestigation(options.investigationId);
  if (!investigation) throw new ByroteError("NOT_FOUND", `investigation ${options.investigationId} does not exist`);
  if (investigation.status === "resolved" || investigation.status === "dismissed") throw new ByroteError("STATE", `investigation ${investigation.id} is already ${investigation.status}`);
  const run = await store.getRun(investigation.lastRunId);
  if (!run) throw new ByroteError("NOT_FOUND", `run ${investigation.lastRunId} was pruned; trigger the failure again first`);
  const before = await store.getVersion(run.workflow, run.version);
  const trace = before.traceId ? await store.getTrace(before.traceId) : null;
  if (!trace) throw new ByroteError("NOT_FOUND", `v${before.version} has no recording to verify against`);
  const steps = await store.listSteps(run.id);

  const permissions = repinTools(before.envelope.permissions, options.transport, steps);
  const declarations = toolTypes(permissions);
  const evidence = `# What is wrong
Version ${before.version} of this workflow fails: ${investigation.errorCode} at ${investigation.step}, ${investigation.count} time(s).
${investigation.message}

# The run that failed
clock: ${new Date(run.now).toISOString()}
input: ${canonical(run.input)}
${steps.map((step) => `${step.seq}. ${step.kind} ${step.name} ${canonical(step.input)} → ${step.status === "done" ? canonical(step.output).slice(0, 20_000) : `${step.status} ${canonical(step.error).slice(0, 20_000)}`}`).join("\n")}

# The current module
\`\`\`ts
${before.source}\`\`\`

Make the smallest change that fixes the cause. The module must still reproduce the original recording and must also get through the failed run, so accept both the old and the new shape of the data. If the failure is the outside world's fault and the module is right, return it unchanged and say so.`;

  let feedback = "";
  let costUsd: number | null = 0;
  for (let tries = 1; tries <= (options.maxTries ?? 3); tries++) {
    options.onProgress?.(`proposal ${tries}`);
    const completion = await provider.complete({
      system: SYSTEM,
      prompt: `${compilePrompt(trace, declarations)}\n\n${evidence}${feedback}`,
      schema: PROPOSAL,
    });
    costUsd = addCost(costUsd, completion.costUsd);
    const invalid = validate(PROPOSAL, completion.json);
    if (invalid) {
      feedback = `\n\n# Your last answer was not the JSON that was asked for\n${invalid}`;
      continue;
    }
    const { source: raw, explanation } = completion.json as { source: string; explanation: string };
    const source = `${raw.trim()}\n`;
    if (source === before.source && canonical(permissions) === canonical(before.envelope.permissions)) {
      throw new ByroteError("STATE", `no code change proposed: ${explanation}`);
    }
    const built = buildModule(source, declarations);
    if (!built.module) {
      feedback = `\n\n# Your last proposal does not compile\n${built.problems.join("\n")}`;
      continue;
    }
    const envelope: Envelope = { ...before.envelope, permissions, inputSchema: built.module.inputSchema };
    const version = await store.createVersion({
      workflow: run.workflow, source, js: built.module.js, envelope, traceId: trace.id, parentVersion: before.version, generatedBy: `${provider.id}/${provider.model}`,
    });
    const report = await options.verify(version, trace, { run, steps, trace });
    if (report.status === "passed") {
      await store.updateInvestigation(investigation.id, { status: "proposed", proposedVersion: version.version });
      return { investigation: { ...investigation, status: "proposed", proposedVersion: version.version }, before, version, report, explanation, costUsd };
    }
    feedback = `\n\n# Your last proposal failed verification\n${report.checks.filter((check) => check.status === "fail").map((check) => `- ${check.title}: ${check.detail}`).join("\n")}\n\`\`\`ts\n${source}\`\`\``;
  }
  throw new ByroteError("STATE", `no proposal passed verification; ${investigation.id} stays open${feedback}`);
}

const PROPOSAL: JsonSchema = {
  type: "object", additionalProperties: false, required: ["explanation", "source"],
  properties: { explanation: { type: "string", description: "One or two sentences: the cause and the fix" }, source: { type: "string" } },
};

/**
 * Same tools, today's schemas. A repair can follow a tool that changed shape, but it can
 * never add a tool the approved version did not have.
 */
function repinTools(pinned: PinnedTool[], transport: ToolTransport, steps: Step[]): PinnedTool[] {
  const live = new Map(transport.tools().map((tool) => [tool.name, tool]));
  return pinned.map((tool) => {
    const now = live.get(tool.name);
    const drifted = steps
      .filter((step) => step.name === tool.name && step.error?.code === "OUTPUT_DRIFT")
      .map((step) => (step.error!.details as { output: Json }).output);
    return {
      ...tool,
      ...(now ? { inputSchema: now.inputSchema, schemaHash: schemaHash(now) } : {}),
      // The new shape joins the old one: both are legitimate until someone says otherwise.
      ...(drifted.length ? { outputSchema: { anyOf: [tool.outputSchema, inferSchema(drifted)] } } : {}),
    };
  });
}

/** A unified diff, small enough to read in a terminal. */
export function unifiedDiff(before: string, after: string, context = 3): string {
  const a = before.split("\n");
  const b = after.split("\n");
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const lines: { mark: " " | "-" | "+"; text: string; a: number; b: number }[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) lines.push({ mark: " ", text: a[i]!, a: ++i, b: ++j });
    else if (i < a.length && (j >= b.length || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) lines.push({ mark: "-", text: a[i]!, a: ++i, b: j });
    else lines.push({ mark: "+", text: b[j]!, a: i, b: ++j });
  }
  const keep = lines.map((_, n) => lines.slice(Math.max(0, n - context), n + context + 1).some((line) => line.mark !== " "));
  const out: string[] = [];
  lines.forEach((line, n) => {
    if (!keep[n]) return;
    if (!keep[n - 1]) out.push(`@@ -${line.a} +${line.b} @@`);
    out.push(`${line.mark}${line.text}`);
  });
  return out.join("\n");
}
