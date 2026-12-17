import { canonical, getPath, signature } from "./canonical.js";
import type { Approval, ArgMatcher, Effect, Json, Policy, PolicyEffect, PolicyRule } from "./types.js";

export interface ToolCall {
  tool: string;
  args: Json;
  effect: Effect;
}

export interface PolicyContext {
  policy: Policy;
  /** Tools the workflow version was granted. Anything else is denied. Null outside a workflow (recording). */
  granted: ReadonlySet<string> | null;
  /** Rules pinned into the version. They can only tighten the host policy. */
  pinned?: PolicyRule[];
}

export type Decision =
  | { effect: "allow"; reason: string; permit: Permit }
  | { effect: "ask"; reason: string }
  | { effect: "deny"; reason: string };

/**
 * Proof that `authorize` said yes to one exact call. The transport refuses to talk to a
 * server without one. Permits are single-use and only this module can mint them.
 */
export class Permit {
  constructor(readonly sig: string) {}
}
const minted = new WeakSet<Permit>();

/** Consumes a permit. False if it was forged, reused, or issued for a different call. */
export function redeem(permit: Permit, tool: string, args: Json): boolean {
  return minted.delete(permit) && permit.sig === signature(tool, args);
}

const RANK: Record<PolicyEffect, number> = { allow: 0, ask: 1, deny: 2 };

/** The single policy function. Every tool call, read or write, in every mode, comes through here. */
export function authorize(call: ToolCall, ctx: PolicyContext, approval?: Pick<Approval, "status" | "sig">): Decision {
  const verdict = evaluate(call, ctx);
  if (verdict.effect === "deny") return { effect: "deny", reason: verdict.reason };
  const sig = signature(call.tool, call.args);
  if (verdict.effect === "ask") {
    // A person approved one exact call; a different argument is a different call.
    const approved = approval?.status === "approved" && approval.sig === sig;
    if (!approved) return { effect: "ask", reason: verdict.reason };
  }
  const permit = new Permit(sig);
  minted.add(permit);
  return { effect: "allow", reason: verdict.reason, permit };
}

/** The decision without a permit: used to show an approver what each write will do. */
export function evaluate(call: ToolCall, ctx: PolicyContext): { effect: PolicyEffect; reason: string } {
  if (ctx.granted && !ctx.granted.has(call.tool)) {
    return { effect: "deny", reason: `${call.tool} is not in this version's permissions` };
  }
  const host = strictest(call, ctx.policy.rules) ?? {
    effect: call.effect === "read" ? (ctx.policy.defaults?.read ?? "allow") : (ctx.policy.defaults?.write ?? "ask"),
    reason: `default for a ${call.effect}`,
  };
  const pinned = strictest(call, ctx.pinned ?? []);
  return pinned && RANK[pinned.effect] > RANK[host.effect] ? pinned : host;
}

function strictest(call: ToolCall, rules: PolicyRule[]): { effect: PolicyEffect; reason: string } | null {
  let found: PolicyRule | null = null;
  for (const rule of rules) {
    if (!globMatch(rule.tool, call.tool) || !argsMatch(rule, call.args)) continue;
    if (!found || RANK[rule.effect] > RANK[found.effect]) found = rule;
  }
  return found && { effect: found.effect, reason: found.reason ?? `rule ${found.effect} ${found.tool}` };
}

export function globMatch(pattern: string, name: string): boolean {
  const source = pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${source}$`).test(name);
}

function argsMatch(rule: PolicyRule, args: Json): boolean {
  return Object.entries(rule.args ?? {}).every(([path, expected]) => {
    const actual = getPath(args, path);
    if (isMatcher(expected)) return matches(expected, actual);
    return canonical(actual) === canonical(expected) && actual !== undefined;
  });
}

const MATCHER_KEYS = new Set(["equals", "in", "matches", "lt", "lte", "gt", "gte", "not"]);

function isMatcher(value: unknown): value is ArgMatcher {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  if (entries.length === 0 || !entries.every(([key]) => MATCHER_KEYS.has(key))) return false;
  if ("not" in value && !isMatcher(value.not)) return false;
  return true;
}

function matches(m: ArgMatcher, actual: unknown): boolean {
  if (m.equals !== undefined && (actual === undefined || canonical(actual) !== canonical(m.equals))) return false;
  if (m.in && !m.in.some((item) => actual !== undefined && canonical(item) === canonical(actual))) return false;
  if (m.matches !== undefined && (typeof actual !== "string" || !new RegExp(m.matches).test(actual))) return false;
  if (m.not !== undefined && (actual === undefined || !isMatcher(m.not) || matches(m.not, actual))) return false;
  const bounds = [m.lt, m.lte, m.gt, m.gte];
  if (bounds.some((b) => b !== undefined)) {
    if (typeof actual !== "number") return false;
    if (m.lt !== undefined && !(actual < m.lt)) return false;
    if (m.lte !== undefined && !(actual <= m.lte)) return false;
    if (m.gt !== undefined && !(actual > m.gt)) return false;
    if (m.gte !== undefined && !(actual >= m.gte)) return false;
  }
  return true;
}
