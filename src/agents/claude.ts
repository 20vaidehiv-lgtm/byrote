import { listPrice } from "../llm/provider.js";
import type { Json, Usage } from "../types.js";
import { parseLine, TOKEN_ENV, type AgentAdapter } from "./agent.js";

interface Line {
  type: string;
  subtype?: string;
  message?: { id?: string; model?: string; content?: { type: string; text?: string; thinking?: string; name?: string }[]; usage?: RawUsage };
  result?: string;
  structured_output?: Json;
  is_error?: boolean;
  num_turns?: number;
  total_cost_usd?: number;
  usage?: RawUsage;
}
interface RawUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

const toUsage = (raw: RawUsage = {}): Usage => ({
  inputTokens: raw.input_tokens ?? 0,
  outputTokens: raw.output_tokens ?? 0,
  cacheReadTokens: raw.cache_read_input_tokens ?? 0,
  cacheWriteTokens: raw.cache_creation_input_tokens ?? 0,
});

export const claude: AgentAdapter = {
  id: "claude", name: "Claude Code", bin: "claude", install: "See https://code.claude.com, or set ANTHROPIC_API_KEY.",
  nativeSchema: true, defaultModel: "claude-opus-5-5",

  launch(job) {
    const servers = { mcpServers: { br: { type: "http", url: job.endpoint?.url, headers: { Authorization: `Bearer \${${TOKEN_ENV}}` } } } };
    return {
      stdin: job.prompt,
      args: [
        "-p", "--verbose", "--output-format", "stream-json", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence",
        "--tools", "", "--system-prompt", job.system, ...(job.model ? ["--model", job.model] : []),
        ...(job.endpoint ? ["--mcp-config", JSON.stringify(servers), "--allowedTools", job.endpoint.tools.map((tool) => `mcp__br__${tool}`).join(",")] : []),
        ...(job.maxTurns ? ["--max-turns", String(job.maxTurns)] : []),
        ...(job.schema ? ["--json-schema", JSON.stringify(job.schema)] : []),
      ],
    };
  },

  read(line, reading) {
    const event = parseLine<Line>(line);
    if (!event) return;
    if (event.type === "result") {
      if (event.is_error || event.subtype !== "success") reading.error = `${event.subtype}: ${event.result ?? ""}`;
      reading.text = event.result ?? "";
      reading.json = event.structured_output ?? null;
      reading.turns = event.num_turns ?? 1;
      reading.total(toUsage(event.usage));
      reading.costUsd = event.total_cost_usd ?? null;
      return;
    }
    if (event.type !== "assistant" || !event.message) return;
    const { message } = event;
    for (const block of message.content ?? []) {
      if (block.type === "thinking") reading.say("thinking", block.thinking);
      if (block.type === "text") reading.say("text", block.text);
    }
    // A running figure at list price. The final event replaces it with the agent's own.
    reading.count(message.id ?? "", toUsage(message.usage));
    reading.costUsd = message.model ? listPrice(message.model, reading.usage) : null;
    reading.tick();
  },
};
