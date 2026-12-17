import type { Store } from "../store.js";
import type { Run, Step, Trace } from "../types.js";
import { addCost, totalInput } from "../llm/provider.js";

export interface Receipt {
  workflow: string;
  version: number;
  /** `tokens` and `costUsd` are null when the agent did not report them. */
  agent: { model: string; durationMs: number; tokens: number | null; costUsd: number | null; turns: number; toolCalls: number } | null;
  compiled: { runs: number; medianMs: number; /** Median over the runs a command launched and waited for; null if none was. */ processMs: number | null; timedFromLaunch: number; tokens: number; costUsd: number | null; llmSteps: number; toolCalls: number };
  /** What the compiled runs have saved so far, against repeating the recorded agent run. */
  saved: { costUsd: number | null; tokens: number | null; durationMs: number } | null;
}

/** Agent vs compiled, from stored measurements only: the trace on one side, the journal on the other. */
export async function receipt(store: Store, workflow: string, limit = 500): Promise<Receipt | null> {
  const runs = (await store.listRuns({ workflow, status: "completed", limit })).filter((run) => run.endedAt !== null);
  if (runs.length === 0) return null;
  const version = runs[0]!.version;
  const { traceId } = await store.getVersion(workflow, version);
  const trace = traceId ? await store.getTrace(traceId) : null;
  const steps = (await Promise.all(runs.map((run) => store.listSteps(run.id)))).flat();
  const total = steps.reduce<number | null>((cost, step) => addCost(cost, step.costUsd), 0);
  const per = (total: number) => total / runs.length;
  const launched = runs.flatMap((run) => (run.processMs === null ? [] : [run.processMs]));
  const compiled = {
    runs: runs.length,
    medianMs: median(runs.map((run) => run.activeMs)),
    processMs: launched.length ? median(launched) : null,
    timedFromLaunch: launched.length,
    tokens: Math.round(per(sum(steps, (step) => step.inputTokens + step.outputTokens))),
    costUsd: total === null ? null : per(total),
    llmSteps: Math.round(per(steps.filter((step) => step.kind === "llm").length)),
    toolCalls: Math.round(per(steps.filter((step) => step.kind === "tool").length)),
  };
  const agent = trace && agentSide(trace);
  return {
    workflow, version, agent, compiled,
    saved: agent && {
      costUsd: agent.costUsd === null || compiled.costUsd === null ? null : (agent.costUsd - compiled.costUsd) * runs.length,
      tokens: agent.tokens === null ? null : (agent.tokens - compiled.tokens) * runs.length,
      durationMs: (agent.durationMs - compiled.medianMs) * runs.length,
    },
  };
}

const agentSide = (trace: Trace): NonNullable<Receipt["agent"]> => ({
  model: trace.model, durationMs: trace.durationMs, // An agent cannot work on zero tokens: zero means it did not say.
  tokens: totalInput(trace.usage) + trace.usage.outputTokens || null, costUsd: trace.costUsd,
  turns: trace.turns, toolCalls: trace.calls.length,
});

const sum = <T>(items: T[], of: (item: T) => number): number => items.reduce((total, item) => total + of(item), 0);

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

export interface TimelineEntry {
  seq: number;
  kind: Step["kind"];
  name: string;
  status: Step["status"];
  effect: Step["effect"];
  offsetMs: number;
  durationMs: number | null;
  tokens: number;
  costUsd: number | null;
  error?: string;
}

export async function timeline(store: Store, run: Run): Promise<TimelineEntry[]> {
  const origin = run.startedAt ?? run.createdAt;
  return (await store.listSteps(run.id)).map((step) => ({
    seq: step.seq, kind: step.kind, name: step.name, status: step.status, effect: step.effect,
    offsetMs: step.startedAt - origin,
    durationMs: step.endedAt === null ? null : step.endedAt - step.startedAt,
    tokens: step.inputTokens + step.outputTokens,
    costUsd: step.costUsd,
    ...(step.error ? { error: step.error.message } : {}),
  }));
}
