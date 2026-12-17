/**
 * Runs inside the isolate, before the workflow. It turns one string-only channel into
 * `tools`, `llm`, `approval`, `agent` and `log`, and removes every source of
 * nondeterminism: the clock is the run's clock and Math.random is seeded by the run.
 */
export const BOOTSTRAP = String.raw`
(() => {
  "use strict";
  const send = globalThis.__send;
  delete globalThis.__send;
  const { parse, stringify } = JSON;
  const { now, seed } = globalThis.__env;
  delete globalThis.__env;

  const RealDate = Date;
  class RunDate extends RealDate {
    constructor(...args) { if (args.length === 0) super(now); else super(...args); }
    static now() { return now; }
  }
  globalThis.Date = new Proxy(RunDate, { apply: () => new RealDate(now).toString() });
  RealDate.prototype.constructor = globalThis.Date;

  let state = seed >>> 0;
  Math.random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // Locale data differs between isolates and between machines.
  delete globalThis.Intl;

  const pending = new Map();
  let nextId = 0;
  globalThis.__deliver = (id, ok, json) => {
    const waiter = pending.get(id);
    if (!waiter) return;
    pending.delete(id);
    const value = parse(json);
    if (ok) return waiter.resolve(value);
    const error = new Error(value.message);
    error.name = "StepError";
    error.code = value.code;
    waiter.reject(error);
  };
  const call = (kind, name, args) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    send(stringify({ t: "call", id, kind, name, json: stringify(args === undefined ? null : args) }));
  });

  const hidden = (key) => typeof key === "symbol" || key === "then" || key === "toJSON";
  const tools = new Proxy(Object.create(null), {
    get: (_, server) => hidden(server) ? undefined : new Proxy(Object.create(null), {
      get: (_, tool) => hidden(tool) ? undefined : (args) => call("tool", server + "." + tool, args === undefined ? {} : args),
    }),
  });
  const log = (...parts) => send(stringify({ t: "log", json: stringify(parts) }));
  globalThis.console = Object.freeze({ log, info: log, warn: log, error: log, debug: log });

  globalThis.__run = (run, input) => {
    const context = Object.freeze({
      tools,
      llm: (request) => call("llm", String(request && request.name || "llm"), request),
      approval: (request) => call("approval", String(request && request.title || "approval"), request),
      agent: (request) => call("agent", String(request && request.name || "agent"), request),
      log,
    });
    const fail = (error) => send(stringify({ t: "fail", error: {
      code: error && typeof error.code === "string" ? error.code : "SCRIPT_ERROR",
      message: String(error && error.message !== undefined ? error.message : error),
      details: { stack: String(error && error.stack || "").slice(0, 2000) },
    } }));
    Promise.resolve().then(() => run(input, context)).then(
      (output) => send(stringify({ t: "done", json: stringify(output === undefined ? null : output) })),
      fail,
    ).catch(fail);
  };
})();
`;

/** Bootstrap + CommonJS-compiled bundle + start, as one script. */
export function assemble(js: string, input: string, now: number, seed: number): string {
  return `globalThis.__env = { now: ${now}, seed: ${seed >>> 0} };
${BOOTSTRAP}
(() => {
  const start = globalThis.__run;
  delete globalThis.__run;
  const exports = {};
  ((exports) => {
${js}
  })(exports);
  if (typeof exports.default !== "function") throw new Error("the workflow has no default export");
  start(exports.default, JSON.parse(${JSON.stringify(input)}));
})();`;
}
