export const inputSchema = { type: "object", properties: { spreadsheet: { type: "string", default: "Finance", description: "Spreadsheet containing the payouts tab." }, tab: { type: "string", default: "Payouts", description: "Tab to append payout rows to." }, largeMultiplier: { type: "number", default: 3, description: "Multiplier above the daily median that marks a payout as unusually large." } }, additionalProperties: false } as const;

type Payout = {
  id: string;
  amount: number;
  currency: string;
  status: string;
  created: number;
  destination: string;
  failure_code: null | string;
};

function utcYesterday(now: Date): { date: string; start: number; end: number } {
  const startDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
  const endDate = new Date(startDate.getTime() + 86400000);
  return {
    date: startDate.toISOString().slice(0, 10),
    start: Math.floor(startDate.getTime() / 1000),
    end: Math.floor(endDate.getTime() / 1000)
  };
}

function median(values: number[]): number {
  if (values.length === 0) throw new Error("Cannot compute a median with no payouts");
  const sorted = values.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

export default async function run(input: InputOf<typeof inputSchema>, { tools, llm, approval, agent }: WorkflowContext) {
  const period = utcYesterday(new Date());
  const payouts: Payout[] = [];
  let startingAfter: string | undefined;

  do {
    const page = await tools.payments.list_payouts({
      created_gte: period.start,
      created_lt: period.end,
      limit: 100,
      ...(startingAfter === undefined ? {} : { starting_after: startingAfter })
    });
    payouts.push(...page.data);
    if (!page.has_more) break;
    if (page.data.length === 0) throw new Error("Payout pagination reported more data but returned an empty page");
    startingAfter = page.data[page.data.length - 1].id;
  } while (true);

  const amounts = payouts.map((payout) => payout.amount);
  const unusuallyLargeThreshold = median(amounts) * input.largeMultiplier;
  const rows = payouts.map((payout) => {
    if (payout.currency !== "eur") throw new Error(`Unexpected payout currency: ${payout.currency}`);
    const flag = payout.status === "failed"
      ? "failed"
      : payout.amount > unusuallyLargeThreshold
        ? "unusually large"
        : "";
    return [
      period.date,
      payout.id,
      payout.destination,
      Math.round(payout.amount) / 100,
      payout.status,
      flag
    ];
  });

  if (rows.length > 0) {
    await tools.sheets.append_rows({
      spreadsheet: input.spreadsheet,
      tab: input.tab,
      rows
    });
  }
}
