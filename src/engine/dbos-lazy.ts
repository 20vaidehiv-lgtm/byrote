import type { DurableEngine } from "./engine.js";

/** SQLite users never load the Postgres engine. */
export async function dbosEngine(options: { databaseUrl: string; tenant: string }): Promise<DurableEngine> {
  return (await import("./dbos.js")).dbosEngine(options);
}
