export const inputSchema = {
  type: "object",
  properties: {
    spreadsheet: { type: "string", default: "Finance", description: "Spreadsheet that receives the payouts" },
    tab: { type: "string", default: "Payouts", description: "Tab that receives the payouts" },
    largeMultiple: {
      type: "number",
      default: 3,
      description: "A payout is 'unusually large' when its amount is above this multiple of the day's median amount",
    },
  },
  additionalProperties: false,
} as const;

const DAY_SECONDS = 86400;

type Payout = Awaited<ReturnType<Tools["payments"]["list_payouts"]>>["data"][number];

/** Start and end (Unix seconds) of yesterday in UTC, plus its YYYY-MM-DD label. */
function yesterdayUtc(now: Date) {
  const todayStart = Math.floor(now.getTime() / 1000 / DAY_SECONDS) * DAY_SECONDS;
  const start = todayStart - DAY_SECONDS;
  const label = new Date(start * 1000).toISOString().slice(0, 10);
  return { start, end: todayStart, label };
}

/** Median of the amounts; the mean of the two middle values for an even count. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** A failed payout takes priority over the size check. */
function flagFor(payout: Payout, threshold: number): string {
  if (payout.status === "failed") return "failed";
  if (payout.amount > threshold) return "unusually large";
  return "";
}

export default async function run(input: InputOf<typeof inputSchema>, { tools }: WorkflowContext) {
  const { spreadsheet, tab, largeMultiple } = input;

  const sheet = await tools.sheets.get_rows({ spreadsheet, tab });
  const header = sheet.rows[0];
  if (!header || header.length === 0) throw new Error(`Tab "${tab}" in "${spreadsheet}" has no header row`);

  const day = yesterdayUtc(new Date());

  const payouts: Payout[] = [];
  let startingAfter: string | undefined;
  for (;;) {
    const page = await tools.payments.list_payouts({
      created_gte: day.start,
      created_lt: day.end,
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    payouts.push(...page.data);
    if (!page.has_more || page.data.length === 0) break;
    startingAfter = page.data[page.data.length - 1].id;
  }

  if (payouts.length === 0) return { date: day.label, appended: 0 };

  for (const p of payouts) {
    if (p.currency.toLowerCase() !== "eur") {
      throw new Error(`Payout ${p.id} is in ${p.currency}, expected eur`);
    }
  }

  // Oldest first, as created.
  payouts.sort((a, b) => a.created - b.created);

  const threshold = largeMultiple * median(payouts.map((p) => p.amount));

  const cell = (column: string, p: Payout): string | number => {
    switch (column) {
      case "date": return day.label;
      case "payout_id": return p.id;
      case "seller": return p.destination;
      case "amount_eur": return Math.round(p.amount) / 100;
      case "status": return p.status;
      case "flag": return flagFor(p, threshold);
      default: throw new Error(`Unknown column "${column}" in tab "${tab}"`);
    }
  };

  const rows = payouts.map((p) => header.map((column) => cell(String(column), p)));

  const result = await tools.sheets.append_rows({ spreadsheet, tab, rows });
  return { date: day.label, appended: result.appended, medianCents: threshold / largeMultiple };
}
