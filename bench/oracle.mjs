// Decides whether a run left the world as it should be. Computed from the demo's data, never from a run.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setUpDemo } from "../dist/cli/demo.js";
import { bankDay, payoutsOn, readState, ticketsOn } from "../dist/demo/world.js";
import { median } from "../dist/report/report.js";

const dayBefore = (now) => new Date(now - 86_400_000).toISOString().slice(0, 10);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const euros = (cents) => (cents / 100).toFixed(2);

/** What the world must look like afterwards. Computed from the data, not from any run. */
const ORACLE = {
  "payouts-to-sheet"(day, world) {
    const payouts = payoutsOn(day);
    const limit = 3 * median(payouts.map((p) => p.amount));
    const flag = (p) => (p.status === "failed" ? "failed" : p.amount > limit ? "unusually large" : "");
    return same(world.sheets["Finance/Payouts"]?.slice(1), payouts.map((p) => [day, p.id, p.destination, p.amount / 100, p.status, flag(p)]));
  },
  "invoice-matching"(day, world) {
    const { invoices, transactions } = bankDay(day);
    const paid = [];
    const check = [];
    for (const invoice of invoices) {
      const transfer = transactions.find((t) => t.label.includes(invoice.number));
      if (!transfer) continue;
      if (transfer.amount === invoice.amount_due) paid.push([invoice.id, transfer.id, transfer.amount]);
      else check.push(`${invoice.number} (short by ${euros(invoice.amount_due - transfer.amount)} EUR)`);
    }
    const total = euros(paid.reduce((sum, [, , amount]) => sum + amount, 0));
    const text = `Reconciliation ${day}: ${paid.length} matched (${total} EUR), ${check.length} to check${check.length ? `: ${check.join(", ")}` : ""}`;
    return same(world.paid.map((p) => [p.invoice_id, p.transaction_id, p.amount]), paid) && same(world.messages.map((m) => [m.channel, m.text]), [["#finance", text]]);
  },
  "ticket-triage"(day, world) {
    const { tickets, truth } = ticketsOn(day);
    const count = (category) => tickets.filter((t) => truth[t.id] === category).length;
    const text = `Triage ${day}: ${tickets.length} tickets. ${["billing", "bug", "feature_request", "account"].map((c) => `${c} ${count(c)}`).join(", ")}`;
    return tickets.every((t) => world.tickets[t.id]?.category === truth[t.id]) && same(world.messages.map((m) => [m.channel, m.text]), [["#support", text]]);
  },
};

export const isCorrect = (task, now, root) => ORACLE[task](dayBefore(now), readState(join(root, "world")));

/** A new, empty world for one run. */
export const fresh = (task) => {
  const dir = mkdtempSync(join(tmpdir(), `byrote-bench-${task.name}-`));
  setUpDemo(dir, task);
  return dir;
};
