import { spawn } from "node:child_process";
import { accessSync, constants, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { ByroteError } from "../errors.js";
import { addUsage, ZERO_USAGE, type AgentEvent, type AgentRequest, type AgentResult, type Completion, type CompletionRequest, type LlmProvider } from "../llm/provider.js";
import { exposedName, serveHttp } from "../mcp/serve.js";
import type { Json, JsonSchema, Usage } from "../types.js";

/** The environment variable that carries the one-off token of the local endpoint. */
export const TOKEN_ENV = "BYROTE_BRIDGE_TOKEN";

/** What an adapter is asked to run. Without an endpoint the agent must have no tools at all. */
export interface Job {
  system: string;
  prompt: string;
  model: string | null;
  schema?: JsonSchema;
  maxTurns?: number;
  /** The only tools the agent may use: byrote's own MCP endpoint. Every call on it meets the policy. */
  endpoint?: { url: string; token: string; tools: string[] };
  /** An empty directory of this job's own, removed afterwards. */
  dir: string;
}

export interface Launch {
  args: string[];
  stdin?: string;
  env?: Record<string, string>;
  /** Files to write into the job's directory first, by relative path. */
  files?: Record<string, string>;
  /** Called once the process has exited, for figures that are not in its output. */
  finish?(reading: Reading): Promise<void>;
  stop?(): void;
}

/** What has been read from an agent's output so far. */
export class Reading {
  text = "";
  json: Json | null = null;
  /** Null until the agent names it. */
  model: string | null = null;
  /** Null when the agent does not report one. Never an estimate. */
  costUsd: number | null = null;
  turns = 0;
  error: string | null = null;
  /** Tools of its own the agent managed to use. byrote cannot record those. */
  readonly foreign: string[] = [];
  private readonly perTurn = new Map<string, Usage>();

  constructor(private readonly onEvent?: (event: AgentEvent) => void) {}

  get usage(): Usage {
    return [...this.perTurn.values()].reduce(addUsage, ZERO_USAGE);
  }
  /** The same key twice replaces: some agents repeat a turn's usage on each of its events. */
  count(key: string, usage: Usage): void {
    this.perTurn.set(key, usage);
    this.tick();
  }
  total(usage: Usage): void {
    this.perTurn.clear();
    this.perTurn.set("total", usage);
  }
  tick(): void {
    this.onEvent?.({ type: "usage", usage: this.usage, costUsd: this.costUsd });
  }
  say(type: "thinking" | "text", text: string | undefined): void {
    if (!text) return;
    if (type === "text") this.text = text;
    this.onEvent?.({ type, text });
  }
}

/** One coding agent byrote can drive headless. Everything specific to it lives behind this. */
export interface AgentAdapter {
  readonly id: string;
  readonly name: string;
  readonly bin: string;
  readonly install: string;
  /** True when it can hold its answer to a JSON Schema by itself. */
  readonly nativeSchema: boolean;
  readonly defaultModel: string | null;
  launch(job: Job): Launch | Promise<Launch>;
  /** Reads one line of its output. */
  read(line: string, reading: Reading): void;
}

export function adapterProvider(adapter: AgentAdapter, model: string | null): LlmProvider {
  const chosen = model ?? adapter.defaultModel;
  const label = chosen ?? `${adapter.id} default`;
  return {
    id: adapter.id,
    model: label,
    async complete(request: CompletionRequest): Promise<Completion> {
      const { turns: _turns, ...completion } = await runAgentCli(adapter, label, {
        system: request.system, prompt: request.prompt, model: chosen, ...(request.schema ? { schema: request.schema } : {}),
      }, undefined, request.signal);
      return completion;
    },
    async runAgent(request: AgentRequest): Promise<AgentResult> {
      const endpoint = await serveHttp(request.tools, request.call);
      try {
        return await runAgentCli(adapter, label, {
          system: request.system, prompt: request.task, model: chosen,
          endpoint: { url: endpoint.url, token: endpoint.token, tools: request.tools.map(exposedName) },
          ...(request.schema ? { schema: request.schema } : {}), ...(request.maxTurns ? { maxTurns: request.maxTurns } : {}),
        }, request.onEvent, request.signal);
      } finally {
        await endpoint.close();
      }
    },
  };
}

async function runAgentCli(adapter: AgentAdapter, label: string, request: Omit<Job, "dir">, onEvent?: (event: AgentEvent) => void, signal?: AbortSignal): Promise<AgentResult> {
  const started = Date.now();
  if (!onPath(adapter.bin)) throw new ByroteError("LLM_ERROR", `the \`${adapter.bin}\` CLI is not installed. ${adapter.install}`);
  // A directory of its own keeps the caller's project files and instructions out of the context.
  const dir = mkdtempSync(join(tmpdir(), "byrote-agent-"));
  const job: Job = { ...request, dir, prompt: request.schema && !adapter.nativeSchema ? `${request.prompt}\n\n${askForJson(request.schema)}` : request.prompt };
  const reading = new Reading(onEvent);
  let launch: Launch | null = null;
  try {
    launch = await adapter.launch(job);
    for (const [path, content] of Object.entries(launch.files ?? {})) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content, { mode: 0o600 });
    }
    const child = spawn(adapter.bin, launch.args, {
      cwd: dir, stdio: ["pipe", "pipe", "pipe"], ...(signal ? { signal } : {}),
      // Workflows run in UTC, so the agent being recorded works out its days in UTC too.
      env: { ...agentEnv(), TZ: "UTC", ...launch.env, ...(job.endpoint ? { [TOKEN_ENV]: job.endpoint.token } : {}) },
    });
    const exited = new Promise<number | null>((resolve, reject) => {
      child.on("error", (error) => reject(new ByroteError("LLM_ERROR", `${adapter.bin}: ${error.message}`)));
      child.on("close", resolve);
    });
    exited.catch(() => undefined);
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-2000)));
    child.stdin.on("error", () => undefined);
    child.stdin.end(launch.stdin ?? "");
    for await (const line of createInterface({ input: child.stdout })) adapter.read(line, reading);
    const code = await exited;
    await launch.finish?.(reading);
    if (code !== 0 || reading.error) {
      throw new ByroteError("LLM_ERROR", `${adapter.bin} ${code === 0 ? "failed" : `exited with ${code}`}: ${reading.error ?? stderr.trim()}`.slice(0, 1000));
    }
  } finally {
    launch?.stop?.();
    rmSync(dir, { recursive: true, force: true });
  }
  if (reading.foreign.length > 0) {
    throw new ByroteError("LLM_ERROR", `${adapter.name} used tools of its own (${[...new Set(reading.foreign)].join(", ")}), which byrote cannot record`);
  }
  if (request.schema && !adapter.nativeSchema) reading.json = findJson(reading.text);
  reading.tick();
  return {
    text: reading.text, json: reading.json, usage: reading.usage, costUsd: reading.costUsd,
    durationMs: Date.now() - started, model: reading.model ?? label, turns: Math.max(1, reading.turns),
  };
}

/** Nested Claude Code sessions refuse to start, or inherit the parent's identity, if these leak through. */
const agentEnv = (): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(process.env).filter(([key]) => !["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ID"].includes(key)));

export function onPath(bin: string, path = process.env.PATH ?? ""): boolean {
  const names = process.platform === "win32" ? [`${bin}.exe`, `${bin}.cmd`] : [bin];
  return path.split(delimiter).some((dir) => names.some((name) => {
    try {
      accessSync(join(dir, name), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }));
}

const askForJson = (schema: JsonSchema): string =>
  `# Your answer\nEnd with one JSON value and nothing after it. It must match this JSON Schema:\n${JSON.stringify(schema)}`;

/** The JSON value in a reply that may wrap it in prose or a fence. Null if there is none: callers validate. */
export function findJson(text: string): Json | null {
  const fenced = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n```/g)].map((match) => match[1]!);
  const starts = [...text.matchAll(/[{[]/g)].map((match) => match.index).slice(0, 50);
  const tails = starts.map((start) => text.slice(start, Math.max(text.lastIndexOf("}"), text.lastIndexOf("]")) + 1));
  for (const candidate of [text, ...fenced.reverse(), ...tails]) {
    try {
      return JSON.parse(candidate) as Json;
    } catch {
      // Not this one.
    }
  }
  return null;
}

export const parseLine = <T>(line: string): T | null => {
  if (!line.startsWith("{")) return null;
  try {
    return JSON.parse(line) as T;
  } catch {
    return null;
  }
};
