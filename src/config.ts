import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { AGENTS, installedAgents, isAgent, type AgentId } from "./agents/index.js";
import { ByroteError } from "./errors.js";
import type { Effect, Limits, Policy } from "./types.js";

export interface McpServerConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
}

export interface LlmConfig {
  /** A signed-in agent CLI, or `anthropic` for the API. */
  provider: AgentId | "anthropic";
  /** Null leaves the choice to the agent. */
  model: string | null;
}

export interface Config {
  root: string;
  tenant: string;
  /** `postgres://…` runs on DBOS Transact. Anything else is a SQLite path. */
  database: string;
  mcpServers: Record<string, McpServerConfig>;
  policy: Policy;
  /** Override a tool's effect when the server's annotations are missing or wrong. Globs allowed. */
  effects: Record<string, Effect>;
  /** Writes that are safe to retry because the server honours the idempotency key. Globs allowed. */
  idempotent: string[];
  llm: { compile: LlmConfig; step: LlmConfig; agent: LlmConfig };
  limits: Limits;
  sandbox: { driver: "auto" | "isolated-vm" | "quickjs" };
  retentionDays: number;
  /** `byrote mcp`: one tool per workflow up to `maxTools`, then a search and a run tool. A call answers within `waitSeconds`. */
  mcp: { maxTools: number; waitSeconds: number };
}

export const CONFIG_FILE = "byrote.config.json";
export const DEFAULT_MODEL = "claude-opus-5-5";

export const DEFAULT_LIMITS: Limits = { wallMs: 300_000, memoryMb: 128, maxToolCalls: 200 };

type ConfigFile = Partial<Omit<Config, "root" | "llm" | "limits" | "policy" | "mcp">> & {
  mcp?: Partial<Config["mcp"]>;
  llm?: { provider?: LlmConfig["provider"]; model?: string | null; compile?: Partial<LlmConfig>; step?: Partial<LlmConfig>; agent?: Partial<LlmConfig> };
  limits?: Partial<Limits>;
  policy?: Partial<Policy>;
};

export function loadConfig(root = process.cwd(), env: NodeJS.ProcessEnv = process.env): Config {
  const file = readJson<ConfigFile>(join(root, CONFIG_FILE)) ?? {};
  const mcpServers = file.mcpServers ?? readJson<{ mcpServers?: Config["mcpServers"] }>(join(root, ".mcp.json"))?.mcpServers ?? {};
  const role = (name?: "compile" | "step" | "agent"): LlmConfig => {
    const own = name && file.llm?.[name];
    const provider = own?.provider ?? file.llm?.provider ?? (env.ANTHROPIC_API_KEY ? "anthropic" : (installedAgents(env.PATH)[0] ?? "claude"));
    // A model named for one provider means nothing to another.
    const model = own?.model ?? (own?.provider && own.provider !== file.llm?.provider ? undefined : file.llm?.model);
    return llmConfig(provider, model ?? null);
  };
  const database = env.BYROTE_DATABASE_URL ?? file.database ?? join(".byrote", "byrote.db");
  return {
    root,
    tenant: env.BYROTE_TENANT ?? file.tenant ?? "default",
    database: /^postgres(ql)?:/.test(database) ? database : resolve(root, database),
    // An agent's .mcp.json may list byrote itself. Connecting to that would start byrote inside byrote.
    mcpServers: expandEnv(Object.fromEntries(Object.entries(mcpServers).filter(([, server]) => !isByrote(server))), env),
    policy: { rules: file.policy?.rules ?? [], ...(file.policy?.defaults ? { defaults: file.policy.defaults } : {}) },
    effects: file.effects ?? {},
    idempotent: file.idempotent ?? [],
    llm: {
      compile: role("compile"),
      step: role("step"),
      agent: role("agent"),
    },
    limits: { ...DEFAULT_LIMITS, ...file.limits },
    sandbox: { driver: file.sandbox?.driver ?? "auto" },
    retentionDays: file.retentionDays ?? 30,
    mcp: { maxTools: 10, waitSeconds: 45, ...file.mcp },
  };
}

const isByrote = (server: McpServerConfig): boolean => {
  const words = [server.command ?? "", ...(server.args ?? [])];
  return words.some((word) => /(^|[\\/])byrote(\.js|\.cmd)?(@[^\\/]*)?$/.test(word)) && words.some((word) => word === "mcp" || word === "proxy");
};

export function llmConfig(provider: string, model: string | null): LlmConfig {
  if (provider === "anthropic") return { provider, model: model ?? DEFAULT_MODEL };
  if (isAgent(provider)) return { provider, model: model ?? AGENTS[provider].defaultModel };
  throw new ByroteError("CONFIG", `byrote has no adapter for "${provider}". Use one of: ${Object.keys(AGENTS).join(", ")}, anthropic. Any other MCP client can be recorded with \`byrote proxy\`.`);
}

function readJson<T>(path: string): T | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch (error) {
    throw new ByroteError("CONFIG", `${path} is not valid JSON: ${(error as Error).message}`);
  }
}

function expandEnv<T>(value: T, env: NodeJS.ProcessEnv): T {
  if (typeof value === "string") {
    return value.replace(/\$\{(\w+)(?::-([^}]*))?\}/g, (_, name: string, fallback?: string) => {
      const found = env[name] ?? fallback;
      if (found === undefined) throw new ByroteError("CONFIG", `environment variable ${name} is not set`);
      return found;
    }) as T;
  }
  if (Array.isArray(value)) return value.map((item) => expandEnv(item, env)) as T;
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expandEnv(v, env)])) as T;
  }
  return value;
}
