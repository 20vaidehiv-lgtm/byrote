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

/** The previous UTC calendar day as [start, end) in Unix seconds, plus its YYYY-MM-DD label. */
function yesterdayUtc(now: Date) {
  const todayStartMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const start = todayStartMs / 1000 - DAY_SECONDS;
  const label = new Date(start * 1000).toISOString().slice(0, 10);
  return { start, end: start + DAY_SECONDS, label };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function centsToEuros(cents: number): number {
  return Math.round(cents) / 100;
}

export default async function run(input: InputOf<typeof inputSchema>, { tools }: WorkflowContext) {
  const { spreadsheet, tab, largeMultiplier, pageSize } = input;
  const day = yesterdayUtc(new Date());

  const sheet = await tools.sheets.get_rows({ spreadsheet, tab });
  const header = sheet.rows[0];
  if (!header || header.length === 0) throw new Error(`Tab "${tab}" in "${spreadsheet}" has no header row`);

  // Fetch every payout of the day, following the cursor.
  const payouts: Payout[] = [];
  let startingAfter: string | undefined;
  for (;;) {
    const args: { created_gte: number; created_lt: number; limit: number; starting_after?: string } = {
      created_gte: day.start,
      created_lt: day.end,
      limit: pageSize,
    };
    if (startingAfter !== undefined) args.starting_after = startingAfter;
    const page = await tools.payments.list_payouts(args);
    payouts.push(...page.data);
    if (!page.has_more || page.data.length === 0) break;
    startingAfter = page.data[page.data.length - 1].id;
  }

  if (payouts.length === 0) return { date: day.label, appended: 0 };

  for (const p of payouts) {
    if (p.currency.toLowerCase() !== "eur") {
      throw new Error(`Payout ${p.id} is in ${p.currency}, expected eur; amount_eur would be wrong`);
    }
  }

  // Creation order; the API returns oldest first, but sort stably to be sure.
  const ordered = payouts
    .map((p, i) => ({ p, i }))
    .sort((a, b) => a.p.created - b.p.created || a.i - b.i)
    .map((x) => x.p);

  // Median over all of the day's payouts, failed ones included.
  const threshold = largeMultiplier * median(ordered.map((p) => p.amount));

  const flagFor = (p: Payout): string => {
    if (p.status === "failed") return "failed";
    if (p.amount > threshold) return "unusually large";
    return "";
  };

  const valueFor = (column: string, p: Payout): string | number => {
    switch (column) {
      case "date": return day.label;
      case "payout_id": return p.id;
      case "seller": return p.destination;
      case "amount_eur": return centsToEuros(p.amount);
      case "status": return p.status;
      case "flag": return flagFor(p);
      default: throw new Error(`Unknown column "${column}" in tab "${tab}"`);
    }
  };

  const columns = header.map((h) => String(h ?? "").trim());
  const rows = ordered.map((p) => columns.map((c) => valueFor(c, p)));

  const result = await tools.sheets.append_rows({ spreadsheet, tab, rows });
  return { date: day.label, appended: result.appended };
}
