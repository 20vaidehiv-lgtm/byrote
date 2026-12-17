import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { Store } from "../src/store.js";

it("a database made before process_ms existed gets the column, and keeps its runs", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "byrote-schema-")), "old.db");
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE br_runs (
    tenant_id TEXT NOT NULL, id TEXT NOT NULL, workflow TEXT NOT NULL, version INTEGER NOT NULL, status TEXT NOT NULL,
    trigger_kind TEXT NOT NULL, dedupe_key TEXT, input TEXT NOT NULL, output TEXT, error TEXT, script_now BIGINT NOT NULL,
    created_at BIGINT NOT NULL, started_at BIGINT, ended_at BIGINT, active_ms BIGINT NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0, lease_owner TEXT, lease_until BIGINT,
    PRIMARY KEY (tenant_id, id))`);
  old.exec(`INSERT INTO br_runs VALUES ('t', 'run_1', 'w', 1, 'completed', 'manual', NULL, '{}', 'null', NULL, 1, 1, 1, 2, 61, 1, NULL, NULL)`);
  old.close();

  const store = await Store.open(file, "t");
  expect((await store.getRun("run_1"))?.processMs).toBeNull();
  await store.noteProcessTime("run_1", 1041.5);
  await store.close();

  // Opening again must not try to add the column twice.
  const again = await Store.open(file, "t");
  expect((await again.getRun("run_1"))?.processMs).toBe(1042);
  await again.close();
});
