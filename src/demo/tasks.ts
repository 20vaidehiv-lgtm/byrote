export interface DemoTask {
  name: string;
  title: string;
  servers: string[];
  /** Its compiled version keeps an llm() step, so even the stored demo calls a model. */
  needsModel?: true;
  task: string;
}

export const DEMO_TASKS: DemoTask[] = [
  {
    name: "payouts-to-sheet",
    title: "Payouts to a spreadsheet",
    servers: ["payments", "sheets"],
    task: `Every morning, pull yesterday's payouts into the spreadsheet "Finance", tab "Payouts", and flag anomalies.
One row per payout, in the order they were created, with the columns the tab already has. The date is yesterday's date, and the amount is in euros with two decimals, as a number.
The flag is "failed" for a payout that failed, "unusually large" for one above three times the median amount of the day, and empty otherwise. Append all rows in a single call. Days are UTC.`,
  },
  {
    name: "invoice-matching",
    title: "Bank transfers to invoices",
    servers: ["bank", "ledger", "chat"],
    task: `Every morning, match yesterday's incoming bank transfers to the invoices that were open yesterday.
A transfer pays an invoice when its label contains the invoice number and the amount is exactly right: mark that invoice as paid. If the number is there but the amount differs, do not mark it.
Go through the invoices in the order the ledger lists them. Then post one message to #finance in exactly this form:
Reconciliation 2026-01-31: 4 matched (1234.50 EUR), 2 to check: F-260131-002 (short by 12.00 EUR), F-260131-005 (short by 3.00 EUR)
End after "0 to check" if there is nothing to check. Days are UTC.`,
  },
  {
    name: "ticket-triage",
    title: "Support ticket triage",
    servers: ["helpdesk", "chat"],
    needsModel: true,
    task: `Every morning, triage yesterday's support tickets. Read each one and set its category: billing (charges, invoices, prices), bug (something is broken), feature_request (asks for something that does not exist) or account (login, access, ownership, deletion).
Go through them in the order they are listed. Then post one message to #support in exactly this form, with all four categories in this order even when the count is 0. Days are UTC.
Triage 2026-01-31: 6 tickets. billing 2, bug 1, feature_request 2, account 1`,
  },
];

export const demoTask = (name: string): DemoTask | undefined => DEMO_TASKS.find((task) => task.name === name);
