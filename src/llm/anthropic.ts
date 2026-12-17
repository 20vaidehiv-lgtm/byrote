import Anthropic from "@anthropic-ai/sdk";
import { ByroteError } from "../errors.js";
import { exposedName } from "../mcp/serve.js";
import type { Json, JsonSchema, Usage } from "../types.js";
import { addUsage, listPrice, ZERO_USAGE, type AgentRequest, type AgentResult, type Completion, type CompletionRequest, type LlmProvider } from "./provider.js";

export function anthropicProvider(model: string): LlmProvider {
  const client = new Anthropic();

  const send = async (params: { system: string; messages: Anthropic.MessageParam[]; schema?: JsonSchema; tools?: Anthropic.Tool[]; signal?: AbortSignal }) => {
    try {
      const response = await client.messages
        .stream(
          {
            model,
            max_tokens: 32_000,
            system: params.system,
            messages: params.messages,
            cache_control: { type: "ephemeral" },
            ...(params.tools ? { tools: params.tools } : {}),
            ...(params.schema ? { output_config: { format: { type: "json_schema", schema: params.schema } } } : {}),
          },
          params.signal ? { signal: params.signal } : {},
        )
        .finalMessage();
      if (response.stop_reason === "refusal") throw new ByroteError("LLM_ERROR", `${model} declined the request`);
      if (response.stop_reason === "max_tokens") throw new ByroteError("LLM_ERROR", `${model} ran out of output tokens`);
      return response;
    } catch (error) {
      if (error instanceof Anthropic.APIError) throw new ByroteError("LLM_ERROR", `${model}: ${error.message}`);
      throw error;
    }
  };

  return {
    id: "anthropic",
    model,
    async complete(request: CompletionRequest): Promise<Completion> {
      const started = Date.now();
      const response = await send({
        system: request.system,
        messages: [{ role: "user", content: request.prompt }],
        ...(request.schema ? { schema: request.schema } : {}),
        ...(request.signal ? { signal: request.signal } : {}),
      });
      const text = textOf(response);
      const usage = usageOf(response);
      return { text, json: request.schema ? (JSON.parse(text) as Json) : null, usage, costUsd: listPrice(model, usage), durationMs: Date.now() - started, model };
    },

    async runAgent(request: AgentRequest): Promise<AgentResult> {
      const started = Date.now();
      const names = new Map(request.tools.map((tool) => [exposedName(tool), tool.name]));
      const tools = request.tools.map((tool): Anthropic.Tool => ({
        name: exposedName(tool),
        description: tool.description ?? "",
        input_schema: { type: "object", ...tool.inputSchema } as Anthropic.Tool.InputSchema,
      }));
      const messages: Anthropic.MessageParam[] = [{ role: "user", content: request.task }];
      let usage: Usage = ZERO_USAGE;
      for (let turn = 1; turn <= (request.maxTurns ?? 50); turn++) {
        const response = await send({
          system: request.system, messages, tools,
          ...(request.schema ? { schema: request.schema } : {}),
          ...(request.signal ? { signal: request.signal } : {}),
        });
        usage = addUsage(usage, usageOf(response));
        request.onEvent?.({ type: "usage", usage, costUsd: listPrice(model, usage) });
        for (const block of response.content) {
          if (block.type === "thinking" && block.thinking) request.onEvent?.({ type: "thinking", text: block.thinking });
          if (block.type === "text" && block.text) request.onEvent?.({ type: "text", text: block.text });
        }
        const calls = response.content.filter((block) => block.type === "tool_use");
        if (calls.length === 0) {
          const text = textOf(response);
          return {
            text, json: request.schema ? (JSON.parse(text) as Json) : null, usage, turns: turn,
            costUsd: listPrice(model, usage), durationMs: Date.now() - started, model,
          };
        }
        messages.push({ role: "assistant", content: response.content });
        const results: Anthropic.ToolResultBlockParam[] = [];
        for (const call of calls) {
          try {
            const output = await request.call(names.get(call.name) ?? call.name, call.input as Json);
            results.push({ type: "tool_result", tool_use_id: call.id, content: typeof output === "string" ? output : JSON.stringify(output) });
          } catch (error) {
            results.push({ type: "tool_result", tool_use_id: call.id, is_error: true, content: (error as Error).message });
          }
        }
        messages.push({ role: "user", content: results });
      }
      throw new ByroteError("AGENT_ERROR", `the agent did not finish within ${request.maxTurns ?? 50} turns`);
    },
  };
}

const textOf = (response: Anthropic.Message): string =>
  response.content.filter((block) => block.type === "text").map((block) => block.text).join("");

const usageOf = (response: Anthropic.Message): Usage => ({
  inputTokens: response.usage.input_tokens,
  outputTokens: response.usage.output_tokens,
  cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
  cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
});
