import { claude } from "./claude.js";
import { codex } from "./codex.js";
import { opencode } from "./opencode.js";
import { pi } from "./pi.js";
import { onPath, type AgentAdapter } from "./agent.js";

/** In the order they are looked for when nothing is configured. */
export const AGENTS = { claude, codex, opencode, pi } satisfies Record<string, AgentAdapter>;
export type AgentId = keyof typeof AGENTS;

export const isAgent = (id: string): id is AgentId => Object.hasOwn(AGENTS, id);
export const installedAgents = (path = process.env.PATH): AgentId[] => (Object.keys(AGENTS) as AgentId[]).filter((id) => onPath(AGENTS[id].bin, path ?? ""));
