export const inputSchema = {
  type: "object",
  properties: {
    spreadsheet: {
      type: "string",
      default: "Finance",
      description: "Spreadsheet that holds the payouts tab.",
    },
    tab: {
      type: "string",
      default: "Payouts",
      description: "Tab yesterday's payouts are appended to.",
    },
    unusuallyLargeMultiplier: {
      type: "number",
      default: 3,
      description: "A payout above this multiple of the day's median amount is flagged 'unusually large'.",
    },
  },
  additionalProperties: false,
} as const;

type Input = InputOf<typeof inputSchema>;
type Payout = Awaited<ReturnType<Tools["payments"]["list_payouts"]>>["data"][number];

const DAY_SECONDS = 86400;

/** Unix seconds of the UTC midnight that starts the day containing `at`. */
function utcDayStart(at: Date): number {
  const ms = at.getTime();
  return Math.floor(ms / (DAY_SECONDS * 1000)) * DAY_SECONDS;
}

/** Whole pages of payouts created in [createdGte, createdLt), oldest first. */
async function listPayoutsDay(
  tools: Tools,
  createdGte: number,
  createdLt: number,
): Promise<Payout[]> {
  const all: Payout[] = [];
  let startingAfter: string | undefined;
  for (;;) {
    const page = await tools.payments.list_payouts(
      startingAfter === undefined
        ? { created_gte: createdGte, created_lt: createdLt }
        : { created_gte: createdGte, created_lt: createdLt, starting_after: startingAfter },
    );
    all.push(...page.data);
    if (!page.has_more) return all;
    const last = page.data[page.data.length - 1];
    if (!last) throw new Error("payments.list_payouts returned has_more with an empty page");
    startingAfter = last.id;
  }
}

/** Median of amounts in cents: middle value, or mean of the two middle values. */
function medianAmounts(amounts: number[]): number | null {
  if (amounts.length === 0) return null;
  const sorted = [...amounts].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Integer cents -> euros as a number with at most two decimals. */
function centsToEuros(cents: number): number {
  return Math.round(cents) / 100;
}

function flagFor(payout: Payout, thresholdCents: number | null): "failed" | "unusually large" | "" {
  if (payout.status === "failed") return "failed";
  // Only amounts strictly above the threshold are anomalies.
  if (thresholdCents !== null && payout.amount > thresholdCents) return "unusually large";
  return "";
}

function cellFor(
  header: string,
  payout: Payout,
  dayLabel: string,
  thresholdCents: number | null,
): string | number {
  switch (header) {
    case "date":
      return dayLabel;
    case "payout_id":
      return payout.id;
    case "seller":
      return payout.destination;
    case "amount_eur":
      return centsToEuros(payout.amount);
    case "status":
      return payout.status;
    case "flag":
      return flagFor(payout, thresholdCents);
    default:
      throw new Error(
        `Unexpected column "${header}" on tab; the workflow only knows date, payout_id, seller, amount_eur, status, flag.`,
      );
  }
}

export default async function run(input: Input, { tools, log }: WorkflowContext) {
  // The day is always the UTC day before the run start, so it comes from the clock.
  const dayEnd = utcDayStart(new Date());
  const dayStart = dayEnd - DAY_SECONDS;
  const dayLabel = new Date(dayStart * 1000).toISOString().slice(0, 10);

  const payouts = await listPayoutsDay(tools, dayStart, dayEnd);
  // One row per payout, in creation order (ties broken by id for determinism).
  const ordered = [...payouts].sort(
    (a, b) => a.created - b.created || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  const tab = await tools.sheets.get_rows({ spreadsheet: input.spreadsheet, tab: input.tab });
  const header = tab.rows[0];
  if (!header || header.length === 0) {
    throw new Error(`Tab ${input.spreadsheet}/${input.tab} has no header row.`);
  }
  const columns = header.map((cell) => String(cell));

  // The day's median payout sets the "unusually large" threshold.
  const medianCents = medianAmounts(ordered.map((p) => p.amount));
  const thresholdCents = medianCents === null ? null : input.unusuallyLargeMultiplier * medianCents;

  if (ordered.length === 0) {
    log(`No payouts created on ${dayLabel} UTC; nothing to append.`);
    return { day: dayLabel, appended: 0 };
  }

  const rows = ordered.map((payout) =>
    columns.map((column) => cellFor(column, payout, dayLabel, thresholdCents)),
  );

  // One append call writes the whole day.
  const result = await tools.sheets.append_rows({
    spreadsheet: input.spreadsheet,
    tab: input.tab,
    rows,
  });

  return { day: dayLabel, appended: result.appended };
}
