import { parseLine, TOKEN_ENV, type AgentAdapter } from "./agent.js";

interface Line {
  type: string;
  toolName?: string;
  isError?: boolean;
  message?: {
    role: string; provider?: string; model?: string; stopReason?: string; errorMessage?: string;
    content?: string | { type: string; text?: string; thinking?: string }[];
    usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; cost?: { total: number } };
  };
}

export const pi: AgentAdapter = {
  id: "pi", name: "Pi", bin: "pi", install: "npm i -g @earendil-works/pi-coding-agent, then pi auth login <provider>.",
  nativeSchema: false, defaultModel: null,

  launch(job) {
    const servers = { mcpServers: { br: { url: job.endpoint?.url, headers: { Authorization: `Bearer \${${TOKEN_ENV}}` }, exposure: "direct" } } };
    return {
      ...(job.endpoint ? { files: { ".pi/mcp.json": JSON.stringify(servers) } } : {}),
      args: [
        "--print", "--mode", "json", "--no-session", "--no-context-files", "--no-skills", "--no-prompt-templates", "--system-prompt", job.system,
        // The job's own directory holds nothing but the file above, so trusting it is safe.
        ...(job.endpoint ? ["--approve", "--no-builtin-tools", "--tools", "mcp__br__*"] : ["--no-approve", "--no-tools", "--no-mcp"]),
        ...(job.model ? ["--model", job.model] : []), "--", job.prompt,
      ],
    };
  },

  read(line, reading) {
    const event = parseLine<Line>(line);
    if (event?.type === "tool_execution_end" && !event.isError && !event.toolName?.startsWith("mcp__br__")) reading.foreign.push(String(event.toolName));
    if (event?.type !== "message_end" || event.message?.role !== "assistant") return;
    const { message } = event;
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block.type === "thinking") reading.say("thinking", block.thinking);
      if (block.type === "text") reading.say("text", block.text);
    }
    reading.turns++;
    reading.model = message.model ? `${message.provider}/${message.model}` : null;
    reading.error = message.stopReason === "error" || message.stopReason === "aborted" ? (message.errorMessage ?? message.stopReason) : null;
    if (!message.usage) return;
    const { input, output, cacheRead, cacheWrite, cost } = message.usage;
    // It writes 0 for models it has no price for, so a zero is "unknown", not "free".
    if (cost?.total) reading.costUsd = (reading.costUsd ?? 0) + cost.total;
    reading.count(String(reading.turns), { inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite });
  },
};
