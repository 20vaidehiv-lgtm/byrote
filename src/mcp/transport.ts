import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode as RpcCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { toJson } from "../canonical.js";
import type { Config, McpServerConfig } from "../config.js";
import { ByroteError } from "../errors.js";
import { globMatch, redeem, type Permit } from "../policy.js";
import type { Effect, Json, JsonSchema, ToolDef } from "../types.js";
import { VERSION } from "../version.js";

/** The tool ran and said no. The outcome is known, so a script may handle it. */
export class ToolFailure extends Error {}

/**
 * The only object in the codebase that can reach a tool server. `invoke` demands a permit,
 * and only `authorize` mints permits: there is no second door.
 */
export interface ToolTransport {
  tools(): ToolDef[];
  invoke(permit: Permit, tool: string, args: Json, options?: { idempotencyKey?: string; timeoutMs?: number }): Promise<Json>;
  close(): Promise<void>;
}

/** Redeems the permit, then runs `send`. Every transport, in-process or remote, is built with this. */
export function guarded(tools: ToolDef[], send: (tool: ToolDef, args: Json, key?: string, timeoutMs?: number) => Promise<Json>, close: () => Promise<void> = async () => {}): ToolTransport {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  return {
    tools: () => tools,
    async invoke(permit, name, args, options = {}) {
      if (!redeem(permit, name, args)) {
        throw new ByroteError("POLICY_DENIED", `${name} was called without a valid permit`);
      }
      const tool = byName.get(name);
      if (!tool) throw new ByroteError("TOOL_UNAVAILABLE", `${name} is not offered by any connected server`);
      return send(tool, args, options.idempotencyKey, options.timeoutMs);
    },
    close,
  };
}

export async function connectServers(config: Pick<Config, "mcpServers" | "effects" | "idempotent" | "root">): Promise<ToolTransport> {
  const clients = new Map<string, Client>();
  const tools: ToolDef[] = [];
  const closeAll = async () => {
    await Promise.allSettled([...clients.values()].map((client) => client.close()));
  };
  try {
    await Promise.all(
      Object.entries(config.mcpServers).map(async ([server, spec]) => {
        const client = new Client({ name: "byrote", version: VERSION });
        await client.connect(openTransport(server, spec, config.root));
        clients.set(server, client);
        let cursor: string | undefined;
        do {
          const page = await client.listTools(cursor ? { cursor } : {});
          for (const tool of page.tools) {
            const name = `${server}.${tool.name}`;
            tools.push({
              name,
              server,
              tool: tool.name,
              ...(tool.description ? { description: tool.description } : {}),
              inputSchema: tool.inputSchema as JsonSchema,
              ...(tool.outputSchema ? { outputSchema: tool.outputSchema as JsonSchema } : {}),
              effect: effectOf(name, tool.annotations?.readOnlyHint, config.effects),
              idempotent: tool.annotations?.idempotentHint === true || config.idempotent.some((glob) => globMatch(glob, name)),
            });
          }
          cursor = page.nextCursor;
        } while (cursor);
      }),
    );
  } catch (error) {
    await closeAll();
    throw new ByroteError("TOOL_UNAVAILABLE", `could not connect to the MCP servers: ${(error as Error).message}`);
  }
  tools.sort((a, b) => (a.name < b.name ? -1 : 1));

  return guarded(
    tools,
    async (tool, args, key, timeoutMs = 60_000) => {
      const request = {
        name: tool.tool,
        arguments: (args ?? {}) as Record<string, unknown>,
        ...(key ? { _meta: { "byrote/idempotencyKey": key } } : {}),
      };
      try {
        return normalizeResult((await clients.get(tool.server)!.callTool(request, undefined, { timeout: timeoutMs })) as RawResult);
      } catch (error) {
        // The server rejected the request before running it, so the outcome is certain.
        // Any other protocol error (timeout, dropped connection) leaves it unknown.
        if (error instanceof McpError && (error.code === RpcCode.InvalidParams || error.code === RpcCode.MethodNotFound)) {
          throw new ToolFailure(error.message);
        }
        throw error;
      }
    },
    closeAll,
  );
}

/** An explicit override wins; a server's own read-only hint is next; silence means write. */
export function effectOf(name: string, readOnlyHint: boolean | undefined, overrides: Record<string, Effect>): Effect {
  const override = Object.entries(overrides).find(([glob]) => globMatch(glob, name));
  return override ? override[1] : readOnlyHint === true ? "read" : "write";
}

function openTransport(server: string, spec: McpServerConfig, root: string) {
  if (spec.url) {
    return new StreamableHTTPClientTransport(new URL(spec.url), { requestInit: { headers: spec.headers ?? {} } });
  }
  if (!spec.command) throw new ByroteError("CONFIG", `MCP server "${server}" needs a command or a url`);
  return new StdioClientTransport({
    command: spec.command,
    args: spec.args ?? [],
    cwd: spec.cwd ?? root,
    stderr: "ignore",
    ...(spec.env ? { env: spec.env } : {}),
  });
}

interface RawResult {
  content?: { type: string; text?: string }[];
  structuredContent?: unknown;
  isError?: boolean;
}

/** Structured content if the server sends it, else parsed JSON text, else plain text. */
export function normalizeResult(result: RawResult): Json {
  const text = (result.content ?? []).filter((part) => part.type === "text").map((part) => part.text ?? "").join("\n");
  if (result.isError) throw new ToolFailure(text || "tool reported an error");
  if (result.structuredContent !== undefined) return toJson(result.structuredContent);
  if (/^\s*[[{]/.test(text)) {
    try {
      return JSON.parse(text) as Json;
    } catch {
      return text;
    }
  }
  return text;
}
