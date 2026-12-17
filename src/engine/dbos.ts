import { randomUUID } from "node:crypto";
import { DBOS } from "@dbos-inc/dbos-sdk";
import type { Attempt, DurableEngine } from "./engine.js";

// DBOS registers workflows once per process, so the handler is looked up at call time.
let attempt: Attempt | null = null;

const attemptWorkflow = DBOS.registerWorkflow(
  (runId: string) => attempt!(runId, (name, fn) => DBOS.runStep(fn, { name })),
  { name: "byrote.attempt" },
);

const silent = { info() {}, debug() {}, warn() {}, error() {} };

/** DBOS Transact on Postgres: each attempt is a DBOS workflow, each call a DBOS step. */
export function dbosEngine(options: { databaseUrl: string; tenant: string }): DurableEngine {
  const running = new Set<Promise<unknown>>();
  return {
    name: "dbos",
    async launch(handler) {
      attempt = handler;
      DBOS.setConfig({
        name: "byrote",
        systemDatabaseUrl: options.databaseUrl,
        logger: silent,
        applicationVersion: "byrote-1",
        // Unique per process. DBOS re-runs whatever a same-named executor left pending, and with a shared
        // name every new process would grab the attempts of its live neighbours. byrote finds orphans
        // by their expired lease instead, which works across processes and hosts.
        executorID: `byrote-${randomUUID()}`,
      });
      await DBOS.launch();
    },
    async dispatch(runId, key) {
      const handle = await DBOS.startWorkflow(attemptWorkflow, { workflowID: `${options.tenant}:${runId}:${key}` })(runId);
      const result = handle.getResult().catch(() => undefined);
      running.add(result);
      void result.then(() => running.delete(result));
    },
    async prune(before) {
      for (;;) {
        const old = await DBOS.listWorkflows({ workflow_id_prefix: `${options.tenant}:`, endTime: new Date(before).toISOString(), limit: 500 });
        if (old.length === 0) return;
        await DBOS.deleteWorkflows(old.map((item) => item.workflowID));
      }
    },
    async close() {
      await Promise.all(running);
      await DBOS.shutdown();
    },
  };
}
