export const inputSchema = {
  type: "object",
  properties: {
    channel: { type: "string", default: "#finance", description: "Chat channel that receives the reconciliation summary" },
    currency: { type: "string", default: "EUR", description: "Currency label used in the summary message" },
  },
  additionalProperties: false,
} as const;

/** The UTC calendar day before `now`, as YYYY-MM-DD. */
function yesterdayUtc(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
  return d.toISOString().slice(0, 10);
}

/** Cents to "1234.50" without locale formatting. */
function formatCents(cents: number): string {
  const abs = Math.abs(Math.round(cents));
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  return `${cents < 0 ? "-" : ""}${whole}.${frac}`;
}

/** True when the label contains the invoice number, not as a prefix of a longer number. */
function labelMentions(label: string, invoiceNumber: string): boolean {
  let from = 0;
  while (true) {
    const i = label.indexOf(invoiceNumber, from);
    if (i < 0) return false;
    const next = label.charAt(i + invoiceNumber.length);
    if (!(next >= "0" && next <= "9")) return true;
    from = i + 1;
  }
}

export default async function run(input: InputOf<typeof inputSchema>, { tools }: WorkflowContext) {
  const day = yesterdayUtc(new Date());

  const { transactions } = await tools.bank.list_transactions({ date: day });
  const { invoices } = await tools.ledger.list_open_invoices({ as_of: day });

  // Only money coming in can pay an invoice; each transfer pays at most one invoice.
  const incoming = transactions.filter((t) => t.amount > 0);
  const used = new Set<string>();

  const matched: { invoiceId: string; transactionId: string; amount: number }[] = [];
  const toCheck: { number: string; diff: number }[] = [];

  for (const inv of invoices) {
    const candidates = incoming.filter((t) => !used.has(t.id) && labelMentions(t.label, inv.number));
    if (candidates.length === 0) continue;
    const exact = candidates.find((t) => t.amount === inv.amount_due);
    if (exact) {
      used.add(exact.id);
      matched.push({ invoiceId: inv.id, transactionId: exact.id, amount: exact.amount });
    } else {
      const paid = candidates[0];
      used.add(paid.id);
      toCheck.push({ number: inv.number, diff: inv.amount_due - paid.amount });
    }
  }

  for (const m of matched) {
    await tools.ledger.mark_paid({ invoice_id: m.invoiceId, transaction_id: m.transactionId, amount: m.amount });
  }

  const cur = input.currency;
  const total = matched.reduce((s, m) => s + m.amount, 0);
  let text = `Reconciliation ${day}: ${matched.length} matched (${formatCents(total)} ${cur}), ${toCheck.length} to check`;
  if (toCheck.length > 0) {
    const items = toCheck.map((c) =>
      c.diff > 0
        ? `${c.number} (short by ${formatCents(c.diff)} ${cur})`
        : `${c.number} (over by ${formatCents(-c.diff)} ${cur})`,
    );
    text += `: ${items.join(", ")}`;
  }

  const res = await tools.chat.post_message({ channel: input.channel, text });
  if (!res.ok) throw new Error(`Posting the reconciliation summary to ${input.channel} failed`);
}
