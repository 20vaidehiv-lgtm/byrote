import { DEFAULT_MODEL, type LlmConfig } from "../config.js";
import type { CallHandler } from "../mcp/serve.js";
import type { Json, JsonSchema, ToolDef, Usage } from "../types.js";

export interface Completion {
  text: string;
  json: Json | null;
  usage: Usage;
  /** Null when the provider reports none and the model has no known list price. Never an estimate. */
  costUsd: number | null;
  durationMs: number;
  model: string;
}

export interface CompletionRequest {
  system: string;
  prompt: string;
  schema?: JsonSchema;
  signal?: AbortSignal;
}

export type AgentEvent =
  | { type: "thinking" | "text"; text: string }
  | { type: "usage"; usage: Usage; costUsd: number | null };

export interface AgentRequest {
  system: string;
  task: string;
  tools: ToolDef[];
  /** Every tool the agent uses goes through this. It has no other way to act. */
  call: CallHandler;
  schema?: JsonSchema;
  maxTurns?: number;
  signal?: AbortSignal;
  onEvent?(event: AgentEvent): void;
}

export interface AgentResult extends Completion {
  turns: number;
}

export interface LlmProvider {
  readonly id: string;
  readonly model: string;
  complete(request: CompletionRequest): Promise<Completion>;
  runAgent(request: AgentRequest): Promise<AgentResult>;
}

export const ZERO_USAGE: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

export const addUsage = (a: Usage, b: Usage): Usage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
  cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
});

/** All the tokens a model had to read, cached or not. */
export const totalInput = (usage: Usage): number => usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;

// USD per million tokens: input, output, cache read. Cache writes bill at 1.25x input.
// First-party list prices, checked 2026-12. An unknown model has no cost, rather than a guess.
const PRICES: Record<string, [number, number, number]> = {
  "claude-opus-5-5": [4, 20, 0.2],
  "claude-sonnet-5-5": [2, 10, 0.1],
  "claude-haiku-5-5": [0.1, 0.5, 0.01],
  "claude-fable-5-2": [8, 40, 0.2],
};

export function listPrice(model: string, usage: Usage): number | null {
  const price = PRICES[model];
  if (!price) return null;
  const [input, output, read] = price;
  return (usage.inputTokens * input + usage.outputTokens * output + usage.cacheReadTokens * read + usage.cacheWriteTokens * input * 1.25) / 1_000_000;
}

/** One unknown part makes the total unknown. */
export const addCost = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a + b);

export async function openProvider(config: LlmConfig): Promise<LlmProvider> {
  if (config.provider === "anthropic") return (await import("./anthropic.js")).anthropicProvider(config.model ?? DEFAULT_MODEL);
  const { adapterProvider } = await import("../agents/agent.js");
  const { AGENTS } = await import("../agents/index.js");
  return adapterProvider(AGENTS[config.provider], config.model);
}
