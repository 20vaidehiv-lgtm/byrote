export const inputSchema = {
  type: "object",
  properties: {
    spreadsheet: { type: "string", default: "Finance", description: "Spreadsheet name to append to" },
    tab: { type: "string", default: "Payouts", description: "Tab name within the spreadsheet" },
    anomalyMultiplier: { type: "number", default: 3, description: "Multiplier of the day's median amount above which a payout is flagged as unusually large" }
  },
  additionalProperties: false
} as const;

type Payout = {
  id: string;
  amount: number;
  currency: string;
  status: string;
  created: number;
  destination: string;
  failure_code: null | string;
};

export default async function run(
  input: InputOf<typeof inputSchema>,
  { tools }: WorkflowContext
) {
  const { spreadsheet, tab, anomalyMultiplier } = input;

  // Yesterday's UTC day boundaries, derived from the run clock
  const now = new Date();
  const todayStartMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const yesterdayStartMs = todayStartMs - 86_400_000;
  const created_gte = Math.floor(yesterdayStartMs / 1000);
  const created_lt = Math.floor(todayStartMs / 1000);

  // Paginate through all of yesterday's payouts (returned oldest-first)
  const payouts: Payout[] = [];
  let startingAfter: string | undefined;
  for (;;) {
    const page = await tools.payments.list_payouts({ created_gte, created_lt, starting_after: startingAfter });
    payouts.push(...page.data);
    if (!page.has_more) break;
    startingAfter = page.data[page.data.length - 1].id;
  }

  if (payouts.length === 0) return;

  const dateStr = formatUTCDate(new Date(yesterdayStartMs));

  // Median amount in cents; threshold = multiplier × median
  const sorted = payouts.map(p => p.amount).sort((a, b) => a - b);
  const threshold = anomalyMultiplier * medianOf(sorted);

  // Column order matches the tab header: date, payout_id, seller, amount_eur, status, flag
  const rows: (string | number)[][] = payouts.map(p => [
    dateStr,
    p.id,
    p.destination,
    Math.round(p.amount) / 100,
    p.status,
    flagFor(p.status, p.amount, threshold)
  ]);

  await tools.sheets.append_rows({ spreadsheet, tab, rows });
}

function formatUTCDate(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function medianOf(sorted: number[]): number {
  const n = sorted.length;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function flagFor(status: string, amountCents: number, threshold: number): string {
  if (status === "failed") return "failed";
  if (amountCents > threshold) return "unusually large";
  return "";
}
