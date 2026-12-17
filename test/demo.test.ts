import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { bankDay, payoutsOn, readState } from "../src/demo/world.js";
import type { Trace } from "../src/types.js";

const bin = join(import.meta.dirname, "../bin/byrote.js");

/** The demo as a stranger runs it: no key, no Postgres, an empty folder. */
function demo(name: string) {
  const cwd = mkdtempSync(join(tmpdir(), "byrote-demo-"));
  const { ANTHROPIC_API_KEY: _key, BYROTE_DATABASE_URL: _url, ...env } = process.env;
  const result = spawnSync(process.execPath, [bin, "demo", name, "--yes"], { cwd, env: { ...env, PATH: "/nonexistent", NO_COLOR: "1" }, encoding: "utf8" });
  return { ...result, world: readState(join(cwd, "byrote-demo", name, "world")) };
}
const yesterday = () => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

it("payouts-to-sheet writes yesterday's payouts, flagged, and prints a measured receipt", () => {
  const day = yesterday();
  const { status, stdout, stderr, world } = demo("payouts-to-sheet");
  expect(stderr).toBe("");
  expect(status).toBe(0);
  const payouts = payoutsOn(day);
  const sorted = payouts.map((p) => p.amount).sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  expect(world.sheets["Finance/Payouts"]!.slice(1)).toEqual(payouts.map((p) =>
    [day, p.id, p.destination, p.amount / 100, p.status, p.status === "failed" ? "failed" : p.amount > 3 * median ? "unusually large" : ""]));
  const trace = JSON.parse(readFileSync(join(import.meta.dirname, "../examples/payouts-to-sheet/trace.json"), "utf8")) as Trace;
  expect(stdout).toContain(`$${trace.costUsd!.toFixed(4)}`);
  expect(stdout).toMatch(/compiled run: \d+ ms, \$0\.00/);
});

it("invoice-matching marks exactly the invoices that were paid in full", () => {
  const day = yesterday();
  const { status, world } = demo("invoice-matching");
  expect(status).toBe(0);
  const { invoices, transactions } = bankDay(day);
  const paid = invoices.filter((invoice) => transactions.some((t) => t.label.includes(invoice.number) && t.amount === invoice.amount_due));
  expect(world.paid.map((entry) => entry.invoice_id)).toEqual(paid.map((invoice) => invoice.id));
  expect(world.messages).toHaveLength(1);
  expect(world.messages[0]!.text).toContain(`Reconciliation ${day}: ${paid.length} matched`);
});
