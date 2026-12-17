import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { activate, open, PG, tenant } from "./helpers.js";

const bin = join(import.meta.dirname, "../bin/byrote.js");

it.skipIf(!PG)("a second process starting up leaves the runs of the first one alone", async () => {
  const bench = await open({ database: "postgres" });
  await activate(bench);
  bench.world.before = (tool) => (tool === "sheet.append" ? new Promise((resolve) => setTimeout(resolve, 1500)) : undefined);
  const runtime = await bench.project.runtime();
  const { id } = await runtime.start("sync", {});

  const dir = mkdtempSync(join(tmpdir(), "byrote-neighbour-"));
  writeFileSync(join(dir, "byrote.config.json"), JSON.stringify({ database: PG, tenant: tenant(), mcpServers: {} }));
  const neighbour = spawn(process.execPath, [bin, "mcp"], { cwd: dir, stdio: ["pipe", "pipe", "ignore"] });
  neighbour.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } })}\n`);
  await once(neighbour.stdout, "data");

  expect(await runtime.wait(id)).toMatchObject({ status: "completed", attempts: 1 });
  expect(bench.world.writes).toHaveLength(2);
  neighbour.kill();
  await bench.project.close();
});

it.skipIf(!PG)("retention also clears what DBOS keeps about old runs", async () => {
  const bench = await open({ database: "postgres" });
  await activate(bench);
  const runtime = await bench.project.runtime();
  await runtime.wait((await runtime.start("sync", {})).id);
  const kept = async () => Number((await bench.project.store.db.query(`SELECT COUNT(*) AS n FROM dbos.workflow_status WHERE workflow_uuid LIKE $1`, [`${bench.project.config.tenant}:%`]))[0]!.n);
  expect(await kept()).toBe(1);
  await runtime.prune(1);
  expect(await kept()).toBe(1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect((await runtime.prune(0)).runs).toBe(1);
  expect(await kept()).toBe(0);
  await bench.project.close();
});
