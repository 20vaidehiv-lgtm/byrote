import { parseLine, TOKEN_ENV, type AgentAdapter } from "./agent.js";

interface Line {
  type: string;
  item?: { id: string; type: string; text?: string; server?: string; command?: string; status?: string };
  usage?: { input_tokens?: number; cached_input_tokens?: number; cache_write_input_tokens?: number; output_tokens?: number };
  error?: { message?: string };
  message?: string;
}

// Anything that could act outside byrote's endpoint. `code_mode_host` stays on: some models reach MCP tools through it.
const OFF = [
  "shell_tool", "unified_exec", "apps", "plugins", "remote_plugin", "multi_agent", "browser_use", "browser_use_external", "computer_use",
  "in_app_browser", "image_generation", "hooks", "goals", "skill_search", "tool_suggest", "view_image",
];
const ITS_OWN = new Set(["command_execution", "file_change", "web_search"]);

export const codex: AgentAdapter = {
  id: "codex", name: "Codex", bin: "codex", install: "npm i -g @openai/codex, then codex login.",
  nativeSchema: false, defaultModel: null,

  launch(job) {
    const set = (key: string, value: string) => ["-c", `${key}=${JSON.stringify(value)}`];
    return {
      stdin: job.prompt,
      args: [
        "exec", "--json", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check", "--sandbox", "read-only",
        ...OFF.flatMap((feature) => ["--disable", feature]), ...set("web_search", "disabled"), ...set("developer_instructions", job.system),
        ...(job.endpoint
          ? [...set("mcp_servers.br.url", job.endpoint.url), ...set("mcp_servers.br.bearer_token_env_var", TOKEN_ENV), ...set("mcp_servers.br.default_tools_approval_mode", "approve")]
          : []),
        ...(job.model ? ["--model", job.model] : []), "-",
      ],
    };
  },

  read(line, reading) {
    const event = parseLine<Line>(line);
    if (!event) return;
    if (event.type === "turn.failed" || event.type === "error") reading.error = event.error?.message ?? event.message ?? "unknown error";
    if (event.type === "turn.completed") {
      // It counts cached tokens inside its input, and reports no cost.
      const { input_tokens = 0, cached_input_tokens = 0, cache_write_input_tokens = 0, output_tokens = 0 } = event.usage ?? {};
      reading.total({ inputTokens: input_tokens - cached_input_tokens - cache_write_input_tokens, outputTokens: output_tokens, cacheReadTokens: cached_input_tokens, cacheWriteTokens: cache_write_input_tokens });
    }
    const { item } = event;
    if (event.type !== "item.completed" || !item) return;
    if (item.type === "reasoning") reading.say("thinking", item.text);
    if (item.type === "agent_message") {
      reading.turns++;
      reading.say("text", item.text);
    }
    if (ITS_OWN.has(item.type) && item.status !== "declined" && item.status !== "failed") reading.foreign.push(item.type);
    if (item.type === "mcp_tool_call" && item.server !== "br") reading.foreign.push(String(item.server));
  },
};
