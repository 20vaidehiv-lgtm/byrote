import { fork } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ByroteError, serializeError, type ErrorCode, type SerializedError } from "../errors.js";
import type { Json, Limits, StepKind } from "../types.js";
import type { ChildMessage, DriverName, HostMessage } from "./protocol.js";

export interface BridgeCall {
  kind: StepKind;
  name: string;
  args: Json;
}

/** Thrown by the bridge to stop the script here. It resumes later by replaying the journal. */
export class Suspend extends Error {
  constructor(readonly approvalId: string) {
    super("suspended");
  }
}

export interface SandboxRequest {
  js: string;
  input: Json;
  now: number;
  seed: number;
  limits: Limits;
  driver?: DriverName | "auto";
  onCall(call: BridgeCall): Promise<Json>;
  onLog?(parts: Json): void;
  signal?: AbortSignal;
}

export interface SandboxResult {
  output: Json;
  driver: DriverName;
  toolCalls: number;
}

const KINDS = new Set<StepKind>(["tool", "llm", "approval", "agent"]);
const MAX_MESSAGE = 16 * 1024 * 1024;

/**
 * Runs one bundle in a fresh child process and answers its calls. Everything the child
 * sends is treated as hostile: limits are enforced here, not there.
 */
export async function runSandboxed(request: SandboxRequest): Promise<SandboxResult> {
  const { limits } = request;
  const child = fork(childEntry(), [], {
    env: childEnv(),
    execArgv: permissionFlags(limits.memoryMb, request.driver ?? "auto"),
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    serialization: "json",
  });
  const post = (message: HostMessage) => {
    if (child.connected) child.send(message, () => undefined);
  };

  let driver: DriverName = "isolated-vm";
  let toolCalls = 0;
  let wall: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;

  try {
    const output = await new Promise<Json>((resolve, refuse) => {
      // Once the run is over, parked or lost, a call still waiting in line must not go out.
      let over = false;
      const reject = (reason: unknown) => {
        over = true;
        refuse(reason);
      };
      const limit = (code: "LIMIT_WALL_CLOCK" | "LIMIT_TOOL_CALLS" | "LIMIT_MEMORY", message: string) => reject(new ByroteError(code, message));
      wall = setTimeout(() => limit("LIMIT_WALL_CLOCK", `the run exceeded ${limits.wallMs} ms`), limits.wallMs);
      onAbort = () => reject(request.signal!.reason);
      if (request.signal?.aborted) return onAbort();
      request.signal?.addEventListener("abort", onAbort, { once: true });

      // Calls start, and are answered, in the order they were issued. That makes the order of
      // every later call, and so the journal, identical on replay. Neighbouring llm() calls
      // overlap, because they touch nothing; everything else waits for what came before it.
      let queue: Promise<void> = Promise.resolve();
      let barrier: Promise<void> = Promise.resolve();
      const answer = async (id: number, call: BridgeCall, before: Promise<void>, start: Promise<void>) => {
        let send: () => void;
        try {
          await start;
          if (over) return;
          const value = await request.onCall(call);
          send = () => post({ t: "result", id, ok: true, json: JSON.stringify(value ?? null) });
        } catch (error) {
          send = error instanceof StepFailure ? () => post({ t: "result", id, ok: false, json: JSON.stringify(error.error) }) : () => reject(error);
        }
        await before;
        send();
      };

      child.on("message", (message: ChildMessage) => {
        switch (message.t) {
          case "ready":
            driver = message.driver;
            return;
          case "unavailable":
            return reject(new ByroteError("SANDBOX_UNAVAILABLE", `no isolate could be loaded, refusing to run (${message.message})`));
          case "call": {
            if (!KINDS.has(message.kind) || typeof message.json !== "string" || message.json.length > MAX_MESSAGE) {
              return reject(new ByroteError("SCRIPT_ERROR", "malformed call from the sandbox"));
            }
            if (++toolCalls > limits.maxToolCalls) return limit("LIMIT_TOOL_CALLS", `the run made more than ${limits.maxToolCalls} calls`);
            const call: BridgeCall = { kind: message.kind, name: String(message.name), args: JSON.parse(message.json) as Json };
            const overlaps = call.kind === "llm";
            queue = answer(message.id, call, queue, overlaps ? barrier : queue);
            if (!overlaps) barrier = queue;
            return;
          }
          case "log":
            request.onLog?.(JSON.parse(message.json) as Json);
            return;
          case "done":
            // Settle only after calls the script forgot to await have been journaled.
            void queue.then(() => resolve(JSON.parse(message.json) as Json));
            return;
          case "fail":
            void queue.then(() => reject(scriptError(message.error)));
        }
      });
      child.on("error", (error) => reject(new ByroteError("SANDBOX_UNAVAILABLE", error.message)));
      child.on("exit", (code, sig) => {
        void queue.then(() => limit("LIMIT_MEMORY", `the sandbox process died (${sig ?? `exit ${code}`}); the usual cause is the ${limits.memoryMb} MB limit`));
      });

      post({
        t: "start", driver: request.driver ?? "auto", js: request.js, input: JSON.stringify(request.input ?? null),
        now: request.now, seed: request.seed, memoryMb: limits.memoryMb, wallMs: limits.wallMs,
      });
    });
    return { output, driver, toolCalls };
  } finally {
    clearTimeout(wall);
    if (onAbort) request.signal?.removeEventListener("abort", onAbort);
    child.removeAllListeners();
    child.on("error", () => undefined);
    child.kill("SIGKILL");
  }
}

/** The script controls this message, so it may only claim codes a step could have given it. */
function scriptError(raw: SerializedError): ByroteError {
  const message = String(raw.message).slice(0, 4000);
  if (/out of memory/i.test(message)) return new ByroteError("LIMIT_MEMORY", message);
  return new ByroteError(VISIBLE_CODES.has(raw.code) ? raw.code : "SCRIPT_ERROR", message, raw.details);
}
const VISIBLE_CODES = new Set<ErrorCode>([
  "POLICY_DENIED", "APPROVAL_REJECTED", "TOOL_ERROR", "TOOL_UNAVAILABLE", "TOOL_INPUT_INVALID", "LLM_OUTPUT_INVALID", "LLM_ERROR",
  "AGENT_ERROR", "OUTPUT_DRIFT", "UNRECORDED_CALL", "LIMIT_MEMORY", "LIMIT_WALL_CLOCK",
]);

/** A step failed in a way the script is allowed to see and catch. */
export class StepFailure extends Error {
  readonly error: SerializedError;
  constructor(error: unknown) {
    const serialized = serializeError(error);
    super(serialized.message);
    this.error = serialized;
  }
}

/** Throws if no isolate loads. Called at boot so production refuses to start, not just to run. */
export async function assertSandbox(driver: DriverName | "auto" = "auto"): Promise<DriverName> {
  const result = await runSandboxed({
    js: "exports.default = async () => 1 + 1;", input: null, now: 0, seed: 0, driver,
    limits: { wallMs: 10_000, memoryMb: 64, maxToolCalls: 0 },
    onCall: async () => null,
  });
  return result.driver;
}

/** Windows names the child may see. Without SystemRoot, Node on Windows cannot load system DLLs, seed crypto or open sockets. */
const WINDOWS_ALLOWED = ["SystemRoot", "WINDIR"] as const;

/**
 * The child's whole environment: nothing on POSIX; on Windows, only the system folder, which is
 * the same on every machine and holds no secret.
 */
export function childEnv(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  if (platform !== "win32") return {};
  const found: Record<string, string> = {};
  for (const name of WINDOWS_ALLOWED) {
    // Windows names are case-insensitive: "windir" is the usual spelling of WINDIR.
    const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
    const value = key === undefined ? undefined : env[key];
    if (value) found[name] = value;
  }
  return found;
}

const here = dirname(fileURLToPath(import.meta.url));

function childEntry(): string {
  const built = join(here, "child.js");
  // Under vitest this file is TypeScript; the child always runs the compiled build.
  return existsSync(built) ? built : join(here, "../../dist/sandbox/child.js");
}

let readable: string[] | undefined;

/** The child may read installed packages and nothing else: not the project, not the home directory. */
export function permissionFlags(memoryMb: number, driver: DriverName | "auto"): string[] {
  if (!readable) {
    const entry = realpathSync(childEntry());
    const dist = dirname(dirname(entry));
    const modules = createRequire(entry).resolve.paths("isolated-vm") ?? [];
    readable = [
      dist,
      join(dirname(dist), "package.json"),
      // Both spellings: a symlinked node_modules is read through its real path.
      ...new Set(modules.filter((path) => path.endsWith("node_modules") && existsSync(path)).flatMap((path) => [path, realpathSync(path)])),
      // node-gyp-build checks this to pick a musl binary.
      "/etc/alpine-release",
    ];
  }
  return [
    "--permission",
    ...(driver === "quickjs" ? [] : ["--allow-addons"]),
    ...readable.map((path) => `--allow-fs-read=${path}`),
    // Room for the isolate on top of Node itself.
    `--max-old-space-size=${memoryMb + 64}`,
  ];
}
