import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The demo's outside world: a payments API, a spreadsheet, a bank, a ledger, a helpdesk and
 * a chat, all local. Data is generated from the calendar date, so every day exists, differs
 * from the others, and is the same on every machine.
 */

export function random(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 3432918353), (h = (h << 13) | (h >>> 19));
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(next: () => number, items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
const token = (next: () => number, length: number): string => Array.from({ length }, () => "abcdefghijkmnpqrstuvwxyz0123456789"[Math.floor(next() * 34)]).join("");

// ── payments ─────────────────────────────────────────────────────────────────

export interface Payout {
  id: string;
  amount: number;
  currency: string;
  status: "paid" | "failed" | "in_transit";
  created: number;
  destination: string;
  failure_code: string | null;
}

const SELLERS = ["Atelier Nord", "Maison Vasseur", "Kiln & Co", "Papeterie Lune", "Forge 12", "Studio Halle", "Verre Bleu", "Cordier Frères"];

export function payoutsOn(day: string): Payout[] {
  const next = random(`payouts:${day}`);
  const start = Date.parse(`${day}T00:00:00Z`) / 1000;
  const count = 9 + Math.floor(next() * 6);
  return Array.from({ length: count }, (_, i) => {
    const spike = next() < 0.09;
    const failed = next() < 0.09;
    return {
      id: `po_${token(next, 14)}`,
      amount: Math.round((18_000 + next() * 62_000) * (spike ? 6 : 1)),
      currency: "eur",
      status: failed ? ("failed" as const) : next() < 0.12 ? ("in_transit" as const) : ("paid" as const),
      created: start + Math.floor(((i + next()) / count) * 86_400),
      destination: pick(next, SELLERS),
      failure_code: failed ? pick(next, ["account_closed", "no_account", "debit_not_authorized"]) : null,
    };
  });
}

// ── bank & ledger ────────────────────────────────────────────────────────────

export interface Invoice {
  id: string;
  number: string;
  customer: string;
  amount_due: number;
}
export interface Transaction {
  id: string;
  date: string;
  amount: number;
  label: string;
}

export function bankDay(day: string): { invoices: Invoice[]; transactions: Transaction[] } {
  const next = random(`bank:${day}`);
  const invoices = Array.from({ length: 8 + Math.floor(next() * 4) }, (_, i): Invoice => ({
    id: `inv_${token(next, 10)}`,
    number: `F-${day.slice(2, 4)}${day.slice(5, 7)}${day.slice(8, 10)}-${String(i + 1).padStart(3, "0")}`,
    customer: pick(next, SELLERS),
    amount_due: 9_000 + Math.floor(next() * 240_000),
  }));
  const transactions: Transaction[] = [];
  for (const invoice of invoices) {
    const roll = next();
    if (roll > 0.75) continue; // not paid today
    const short = roll > 0.6; // paid, but the wrong amount
    transactions.push({
      id: `btx_${token(next, 12)}`, date: day,
      amount: short ? invoice.amount_due - 100 * (1 + Math.floor(next() * 40)) : invoice.amount_due,
      label: `VIR SEPA ${invoice.customer.toUpperCase()} REF ${invoice.number}`,
    });
  }
  for (const label of ["PRLV URSSAF", "CB HETZNER ONLINE"]) {
    if (next() < 0.6) transactions.push({ id: `btx_${token(next, 12)}`, date: day, amount: -(2_000 + Math.floor(next() * 30_000)), label });
  }
  transactions.sort((a, b) => (a.id < b.id ? -1 : 1));
  return { invoices, transactions };
}

// ── helpdesk ─────────────────────────────────────────────────────────────────

export type Category = "billing" | "bug" | "feature_request" | "account";
export interface Ticket {
  id: string;
  created_at: string;
  from: string;
  subject: string;
  body: string;
}

const TICKETS: Record<Category, [subject: string, body: string][]> = {
  billing: [
    ["Charged twice in one month", "Hello, my card statement shows two identical payments for the same subscription period. Could you refund one of them?"],
    ["Need a VAT invoice", "Our accountant needs last month's invoice with our VAT number on it. Where do I get it?"],
    ["Wrong amount on renewal", "We renewed at the yearly price but the amount taken is the monthly price times twelve, without the discount."],
  ],
  bug: [
    ["Export button does nothing", "Since this morning clicking Export to CSV shows a spinner and then nothing downloads. Tried Chrome and Firefox."],
    ["Error 500 when saving a report", "Saving any report with more than ten columns returns an error 500 page. It worked last week."],
    ["Dates are off by one day", "Every date in the calendar view is displayed one day early for me. The list view shows them correctly."],
  ],
  feature_request: [
    ["Dark mode?", "I work at night and would love a dark theme. Is it on the roadmap?"],
    ["Schedule reports by email", "It would be great to have a report sent automatically to my team every Monday. Today I export it by hand."],
    ["Let us rename columns", "Could you add a way to give columns our own names? Our team uses different terms."],
  ],
  account: [
    ["Cannot log in after changing phone", "I changed my phone and lost my two-factor codes, so I'm locked out of my own account."],
    ["Transfer ownership of the workspace", "Our founder is leaving. How do we make someone else the owner of the workspace?"],
    ["Please delete my account", "I no longer need the account. Please close it and remove my personal data."],
  ],
};

export function ticketsOn(day: string): { tickets: Ticket[]; truth: Record<string, Category> } {
  const next = random(`tickets:${day}`);
  const pool = (Object.keys(TICKETS) as Category[]).flatMap((category) => TICKETS[category].map((text) => ({ category, text })));
  const truth: Record<string, Category> = {};
  const tickets = Array.from({ length: 6 }, (_, i): Ticket => {
    const { category, text } = pool.splice(Math.floor(next() * pool.length), 1)[0]!;
    const id = `tck_${token(next, 8)}`;
    truth[id] = category;
    return {
      id, created_at: new Date(Date.parse(`${day}T06:00:00Z`) + i * 5_400_000).toISOString(), from: `${token(next, 6)}@example.com`, subject: text[0], body: text[1],
    };
  });
  return { tickets, truth };
}

// ── state the writes leave behind ────────────────────────────────────────────

export interface DemoState {
  sheets: Record<string, (string | number)[][]>;
  paid: { invoice_id: string; transaction_id: string; amount: number }[];
  tickets: Record<string, { category: string }>;
  messages: { channel: string; text: string }[];
  /** Every write, in order, with the key it carried: lets a test count duplicates. */
  log: { tool: string; args: unknown; key: string | null }[];
}

const EMPTY: DemoState = { sheets: {}, paid: [], tickets: {}, messages: [], log: [] };

/** One file per server, so servers in separate processes never overwrite each other. */
export function readServerState(dir: string, server: string): DemoState {
  const path = join(dir, `${server}.json`);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as DemoState) : structuredClone(EMPTY);
}

export function writeServerState(dir: string, server: string, state: DemoState): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${server}.json`), `${JSON.stringify(state, null, 2)}\n`);
}

export function readState(dir: string): DemoState {
  return ["sheets", "ledger", "helpdesk", "chat"].map((server) => readServerState(dir, server)).reduce<DemoState>((all, one) => ({
    sheets: { ...all.sheets, ...one.sheets },
    paid: [...all.paid, ...one.paid],
    tickets: { ...all.tickets, ...one.tickets },
    messages: [...all.messages, ...one.messages],
    log: [...all.log, ...one.log],
  }), structuredClone(EMPTY));
}
