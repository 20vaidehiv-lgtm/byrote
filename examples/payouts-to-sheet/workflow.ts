export const inputSchema = {
  type: "object",
  properties: {
    spreadsheet: { type: "string", default: "Finance", description: "Spreadsheet to append payouts to" },
    tab: { type: "string", default: "Payouts", description: "Tab within the spreadsheet" },
    largeMultiplier: {
      type: "number",
      default: 3,
      description: "A payout is 'unusually large' when its amount is above this multiple of the day's median amount",
    },
    pageSize: { type: "integer", default: 100, description: "Page size when listing payouts" },
  },
  additionalProperties: false,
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

const DAY_SECONDS = 86400;

/** Yesterday in UTC, as [start, end) Unix seconds and an ISO date string. */
function yesterdayRange(now: Date) {
  const todayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / 1000;
  const start = todayStart - DAY_SECONDS;
  const date = new Date(start * 1000).toISOString().slice(0, 10);
  return { start, end: todayStart, date };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function flagFor(p: Payout, threshold: number): string {
  if (p.status === "failed") return "failed";
  if (p.amount > threshold) return "unusually large";
  return "";
}

export default async function run(input: InputOf<typeof inputSchema>, { tools }: WorkflowContext) {
  const { spreadsheet, tab, largeMultiplier, pageSize } = input;
  const { start, end, date } = yesterdayRange(new Date());

  const sheet = await tools.sheets.get_rows({ spreadsheet, tab });
  const header = sheet.rows[0];
  if (!header || header.length === 0) throw new Error(`Tab "${tab}" in "${spreadsheet}" has no header row`);

  // Fetch every page of yesterday's payouts (API returns oldest first).
  const payouts: Payout[] = [];
  let startingAfter: string | undefined;
  for (;;) {
    const page = await tools.payments.list_payouts({
      created_gte: start,
      created_lt: end,
      limit: pageSize,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    payouts.push(...page.data);
    if (!page.has_more || page.data.length === 0) break;
    startingAfter = page.data[page.data.length - 1].id;
  }
  if (payouts.length === 0) return { date, appended: 0 };

  payouts.sort((a, b) => a.created - b.created);
  for (const p of payouts) {
    if (p.currency.toLowerCase() !== "eur") {
      throw new Error(`Payout ${p.id} is in ${p.currency}, expected eur`);
    }
  }

  // Median is taken over all of the day's payouts, failed ones included.
  const threshold = largeMultiplier * median(payouts.map((p) => p.amount));

  const cell = (column: string, p: Payout): string | number => {
    switch (column) {
      case "date": return date;
      case "payout_id": return p.id;
      case "seller": return p.destination;
      case "amount_eur": return Math.round(p.amount) / 100;
      case "status": return p.status;
      case "flag": return flagFor(p, threshold);
      default: throw new Error(`Unknown column "${column}" in tab "${tab}"`);
    }
  };

  const columns = header.map((h) => String(h ?? "").trim());
  const rows = payouts.map((p) => columns.map((c) => cell(c, p)));

  const result = await tools.sheets.append_rows({ spreadsheet, tab, rows });
  return { date, appended: result.appended };
}
