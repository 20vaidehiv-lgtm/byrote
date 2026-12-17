export const inputSchema = {
  type: "object",
  properties: {
    channel: {
      type: "string",
      default: "#support",
      description: "Chat channel that receives the daily triage summary",
    },
  },
  additionalProperties: false,
} as const;

const CATEGORIES = ["billing", "bug", "feature_request", "account"] as const;
type Category = (typeof CATEGORIES)[number];

/** The UTC calendar day before `now`, as YYYY-MM-DD. */
function yesterdayUtc(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
  return d.toISOString().slice(0, 10);
}

/** "billing 1, bug 2, feature_request 2, account 1": every category, fixed order, zeros included. */
function formatCounts(categories: Category[]): string {
  return CATEGORIES.map((c) => `${c} ${categories.filter((x) => x === c).length}`).join(", ");
}

export default async function run(
  input: InputOf<typeof inputSchema>,
  { tools, llm }: WorkflowContext,
) {
  const date = yesterdayUtc(new Date());
  const { tickets } = await tools.helpdesk.list_tickets({ date });

  // Classify all tickets in parallel before any write.
  const categories: Category[] = await Promise.all(
    tickets.map(async (t) => {
      const res = await llm({
        name: "classify_ticket",
        task:
          "Classify this support ticket into exactly one category: " +
          "billing (charges, invoices, prices), bug (something is broken), " +
          "feature_request (asks for something that does not exist), " +
          "or account (login, access, ownership, deletion).",
        input: { subject: t.subject, body: t.body },
        schema: {
          type: "object",
          properties: { category: { type: "string", enum: CATEGORIES } },
          required: ["category"],
          additionalProperties: false,
        } as const,
      });
      if (!CATEGORIES.includes(res.category as Category)) {
        throw new Error(`Unexpected category "${res.category}" for ticket ${t.id}`);
      }
      return res.category as Category;
    }),
  );

  // Writes in the order the tickets were listed.
  for (let i = 0; i < tickets.length; i++) {
    await tools.helpdesk.set_category({ ticket_id: tickets[i].id, category: categories[i] });
  }

  const text = `Triage ${date}: ${tickets.length} tickets. ${formatCounts(categories)}`;
  await tools.chat.post_message({ channel: input.channel, text });

  return { date, tickets: tickets.length, text };
}
