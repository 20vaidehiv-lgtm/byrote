import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { ByroteError } from "../errors.js";
import { parseLine, type AgentAdapter, type Job } from "./agent.js";

interface Line {
  type: string;
  sessionID?: string;
  part?: {
    text?: string; tool?: string; state?: { status?: string }; cost?: number;
    tokens?: { input: number; output: number; reasoning: number; cache: { read: number; write: number } };
  };
  error?: { message?: string; data?: { message?: string } };
}

const config = (job: Job) => ({
  // The last matching rule wins: nothing is allowed except our endpoint.
  permissions: [{ action: "*", resource: "*", effect: "deny" }, ...(job.endpoint ? [{ action: "br_*", resource: "*", effect: "allow" }] : [])],
  ...(job.endpoint
    ? { mcp: { servers: { br: { type: "remote", url: job.endpoint.url, oauth: false, codemode: false, headers: { Authorization: `Bearer ${job.endpoint.token}` } } } } }
    : {}),
});

export const opencode: AgentAdapter = {
  id: "opencode", name: "OpenCode", bin: "opencode", install: "npm i -g @opencode/cli, then opencode auth login.",
  nativeSchema: false, defaultModel: null,

  async launch(job) {
    // `opencode run` sends the prompt before its MCP servers have connected, and the model then
    // sees no tools. A private server lets us wait for the connection first.
    const password = randomBytes(18).toString("base64url");
    const env = { OPENCODE_CONFIG_CONTENT: JSON.stringify(config(job)), OPENCODE_SERVER_PASSWORD: password };
    const server = spawn("opencode", ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: job.dir, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "ignore"] });
    const stop = () => void server.kill();
    try {
      const url = await address(server.stdout);
      const get = async <T>(path: string): Promise<T> => {
        const response = await fetch(`${url}${path}`, { headers: { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` } });
        if (!response.ok) throw new ByroteError("LLM_ERROR", `opencode answered ${response.status} on ${path}`);
        return (await response.json()) as T;
      };
      if (job.endpoint) await connected(() => get("/api/mcp"));
      return {
        env, stop,
        args: ["run", "--server", url, "--format", "json", "--thinking", ...(job.model ? ["--model", job.model] : []), `${job.system}\n\n${job.prompt}`],
        async finish(reading) {
          const session = reading.model;
          reading.model = null;
          if (!session) return;
          const { data } = await get<{ data: { id: string; model?: { providerID: string; id: string } }[] }>("/api/session?limit=20");
          const used = data.find((item) => item.id === session)?.model;
          if (used) reading.model = `${used.providerID}/${used.id}`;
        },
      };
    } catch (error) {
      stop();
      throw error;
    }
  },

  read(line, reading) {
    const event = parseLine<Line>(line);
    if (!event) return;
    // The output names the session, not the model; `finish` looks the model up.
    reading.model = event.sessionID ?? reading.model;
    if (event.type === "error") reading.error = event.error?.message ?? event.error?.data?.message ?? "unknown error";
    if (event.type === "reasoning") reading.say("thinking", event.part?.text);
    if (event.type === "text") reading.say("text", event.part?.text);
    if (event.type === "tool_use" && event.part?.state?.status === "completed" && !event.part.tool?.startsWith("br_")) reading.foreign.push(String(event.part.tool));
    if (event.type !== "step_finish" || !event.part?.tokens) return;
    const { tokens, cost } = event.part;
    reading.turns++;
    // It writes 0 for models it has no price for, so a zero is "unknown", not "free".
    if (cost) reading.costUsd = (reading.costUsd ?? 0) + cost;
    reading.count(String(reading.turns), { inputTokens: tokens.input, outputTokens: tokens.output + tokens.reasoning, cacheReadTokens: tokens.cache.read, cacheWriteTokens: tokens.cache.write });
  },
};

async function address(stdout: NodeJS.ReadableStream): Promise<string> {
  const timer = AbortSignal.timeout(20_000);
  for await (const line of createInterface({ input: stdout, signal: timer })) {
    const found = line.match(/http:\/\/127\.0\.0\.1:\d+/);
    if (found) {
      stdout.resume();
      return found[0];
    }
  }
  throw new ByroteError("LLM_ERROR", "opencode did not start its server");
}

async function connected(list: () => Promise<{ data: { name?: string; status?: string | { status?: string } }[] }>): Promise<void> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const br = (await list()).data.find((server) => server.name === "br");
    const status = typeof br?.status === "string" ? br.status : br?.status?.status;
    if (status === "connected") return;
    if (status === "failed" || Date.now() > deadline) throw new ByroteError("LLM_ERROR", `opencode could not reach byrote's tools (${status ?? "not listed"})`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
