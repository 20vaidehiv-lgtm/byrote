import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Json, JsonSchema, ToolDef } from "../types.js";
import { VERSION } from "../version.js";

export type CallHandler = (tool: string, args: Json) => Promise<Json>;

/** Tool names cannot contain dots in every client, so `stripe.list` is exposed as `stripe__list`. */
export const exposedName = (tool: ToolDef): string => `${tool.server}__${tool.tool}`;

export interface McpTool {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  readOnly: boolean;
}

/** What an MCP client sees. The list is asked for each time, because it can change. */
export interface Toolset {
  list(): Promise<McpTool[]>;
  call(name: string, args: Json): Promise<Json>;
}

const relay = (tools: ToolDef[], handler: CallHandler): Toolset => {
  const byName = new Map(tools.map((tool) => [exposedName(tool), tool]));
  return {
    list: async () => tools.map((tool) => ({ name: exposedName(tool), description: tool.description ?? "", inputSchema: tool.inputSchema, readOnly: tool.effect === "read" })),
    async call(name, args) {
      const tool = byName.get(name);
      if (!tool) throw new Error(`unknown tool ${name}`);
      return handler(tool.name, args);
    },
  };
};

function buildServer(toolset: Toolset, instructions?: string): Server {
  const server = new Server({ name: "byrote", version: VERSION }, { capabilities: { tools: {} }, ...(instructions ? { instructions } : {}) });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: (await toolset.list()).map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: { type: "object" as const, ...tool.inputSchema },
      annotations: { readOnlyHint: tool.readOnly },
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      const output = await toolset.call(request.params.name, (request.params.arguments ?? {}) as Json);
      return { content: [{ type: "text", text: typeof output === "string" ? output : JSON.stringify(output) }] };
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: (error as Error).message }] };
    }
  });
  return server;
}

export const serveStdio = (tools: ToolDef[], handler: CallHandler): Promise<void> => serveToolset(relay(tools, handler));

export async function serveToolset(toolset: Toolset, instructions?: string): Promise<void> {
  const server = buildServer(toolset, instructions);
  const closed = new Promise<void>((resolve) => {
    server.onclose = resolve;
    process.stdin.once("end", resolve);
  });
  await server.connect(new StdioServerTransport());
  await closed;
}

/** A loopback MCP endpoint with a one-off bearer token, for agents we spawn ourselves. */
export async function serveHttp(tools: ToolDef[], handler: CallHandler): Promise<{ url: string; token: string; close(): Promise<void> }> {
  const token = randomBytes(24).toString("base64url");
  const expected = Buffer.from(`Bearer ${token}`);
  const http = createServer((req, res) => {
    void (async () => {
      const given = Buffer.from(req.headers.authorization ?? "");
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
        res.writeHead(401).end();
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(405).end();
        return;
      }
      const server = buildServer(relay(tools, handler));
      const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
      res.on("close", () => void server.close());
      await server.connect(transport as Parameters<Server["connect"]>[0]);
      await transport.handleRequest(req, res);
    })().catch(() => {
      if (!res.headersSent) res.writeHead(500).end();
    });
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`,
    token,
    close: () =>
      new Promise((resolve) => {
        http.closeAllConnections();
        http.close(() => resolve());
      }),
  };
}
