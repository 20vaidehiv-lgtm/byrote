import type { Attempt, DurableEngine } from "./engine.js";

/**
 * Local engine. The run row and the journal are already on disk, so a dispatch that dies
 * with the process is found again by the worker's sweep or by `byrote resume`.
 */
export function localEngine(): DurableEngine {
  let attempt: Attempt;
  const tails = new Map<string, Promise<unknown>>();
  return {
    name: "sqlite",
    launch: async (handler) => void (attempt = handler),
    async dispatch(runId) {
      const run = () => attempt(runId, (_name, fn) => fn());
      const tail = (tails.get(runId) ?? Promise.resolve()).then(run, run).catch(() => undefined);
      tails.set(runId, tail);
      void tail.then(() => tails.get(runId) === tail && tails.delete(runId));
    },
    close: async () => void (await Promise.all(tails.values())),
  };
}
